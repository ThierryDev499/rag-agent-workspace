import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CITATION_FORMAT, runDemo, verifyCitations } from "../shared/rag.mjs";
import { referenceQuestion, referenceUpload, sourceSentences } from "./fixtures/citation-source.mjs";

async function browserFixture(t) {
  const originalFetch = globalThis.fetch;
  const previousStorage = globalThis.localStorage;
  const storage = new Map();
  const requests = [];
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  globalThis.fetch = async url => {
    requests.push(String(url));
    assert.ok(new URL(url).pathname.endsWith("/docs/site-config.json"), "Static mode may read its config, never a model or server API.");
    return new Response(JSON.stringify({ staticDemo: true }), { headers: { "content-type": "application/json" } });
  };
  t.after(() => { globalThis.fetch = originalFetch; if (previousStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = previousStorage; });
  const { createWorkspaceClient } = await import("../docs/api-client.mjs");
  return { createWorkspaceClient, storage, requests };
}

test("Pages build uses the same real retrieval, persists browser history, and forbids live mode", async t => {
  const { createWorkspaceClient } = await browserFixture(t);
  const client = await createWorkspaceClient();
  assert.equal((await client.bootstrap()).health.storage, "browser");
  const session = await client.createSession();
  const answer = await client.chat({ sessionId: session.id, message: "What is the release rollback policy?" });
  assert.equal(answer.mode, "demo");
  assert.equal(answer.citationFormat, CITATION_FORMAT);
  assert.ok(answer.citations.length);
  const reopened = await createWorkspaceClient();
  assert.equal((await reopened.getSession(session.id)).messages.length, 2);
  await assert.rejects(client.chat({ sessionId: session.id, message: "release", mode: "live" }), /cannot run on a static site/);
  const config = JSON.parse(await readFile(new URL("../docs/site-config.json", import.meta.url)));
  assert.equal(config.staticDemo, true);
});

test("Pages upload/query matches reserved citation behavior and preserves legacy numeric history", async t => {
  const { createWorkspaceClient, storage, requests } = await browserFixture(t);
  const initial = await createWorkspaceClient();
  const session = await initial.createSession();
  const saved = JSON.parse(storage.get("atlas.workspace.v1"));
  const storedSession = saved.sessions.find(item => item.id === session.id);
  const legacy = {
    id: "legacy-answer", role: "assistant", mode: "demo", createdAt: "2026-01-01T12:00:00.000Z",
    content: "Earlier release advice used numeric citations [1].",
    citations: [{ id: "legacy-source:c1", index: 1, title: "Earlier source", text: "Earlier release evidence." }],
    trace: [], metrics: { sourcesUsed: 1 },
  };
  storedSession.messages.push({ id: "legacy-question", role: "user", content: "Earlier release question", createdAt: legacy.createdAt }, legacy);
  storage.set("atlas.workspace.v1", JSON.stringify(saved));
  const client = await createWorkspaceClient();
  assert.deepEqual((await client.getSession(session.id)).messages[1], legacy);

  const uploaded = await client.addDocument(referenceUpload);
  const source = await client.getDocument(uploaded.id);
  assert.equal(source.text, referenceUpload.text);
  const answer = await client.chat({ sessionId: session.id, message: referenceQuestion, documentIds: [uploaded.id] });
  const canonical = runDemo(referenceQuestion, [source]);
  assert.equal(answer.content, canonical.content);
  assert.deepEqual(answer.citations, canonical.citations);
  assert.equal(answer.citationFormat, CITATION_FORMAT);
  for (const sentence of sourceSentences) assert.ok(answer.content.includes(sentence));
  assert.match(answer.content, /\[atlas:1\]/);
  assert.deepEqual(verifyCitations(answer.content, answer.citations), { valid: true, invalid: [], referenced: [1] });

  const reopened = await createWorkspaceClient();
  const history = (await reopened.getSession(session.id)).messages;
  assert.deepEqual(history.filter(item => item.role === "assistant"), [legacy, answer]);
  assert.equal(Object.hasOwn(history[1], "citationFormat"), false);
  assert.equal(history[3].citationFormat, "atlas-v1");
  assert.equal(requests.length, 3, "Each client reads only its local site configuration; generation stays in the browser.");
});
