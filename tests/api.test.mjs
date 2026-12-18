import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { get } from "node:http";
import { createApp } from "../server.mjs";
import { openStore } from "../lib/store.mjs";
import { CITATION_FORMAT, verifyCitations } from "../shared/rag.mjs";
import { referenceQuestion, referenceUpload, sourceSentences } from "./fixtures/citation-source.mjs";

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "atlas-api-"));
  const file = path.join(directory, "workspace.json");
  const { server, store } = await createApp({ storeFile: file, env: {} });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); assert.ok(path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep)); await rm(directory, { recursive: true, force: true }); });
  const request = async (route, data) => {
    const response = await fetch(base + route, data === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    return { response, value: await response.json() };
  };
  return { base, request, store, file };
}

test("API starts without keys, serves seven synthetic documents, and stores a cited answer", async t => {
  const { request, file } = await fixture(t);
  const health = await request("/api/health");
  assert.equal(health.value.defaultMode, "demo");
  assert.equal(health.value.live.enabled, false);
  const documents = await request("/api/documents");
  assert.equal(documents.value.length, 7);
  assert.ok(documents.value.every(document => document.source === "sample" && document.chunkCount > 0));
  const { value: session } = await request("/api/sessions", {});
  const answer = await request("/api/chat", { sessionId: session.id, message: "What is the release rollback policy?", mode: "demo" });
  assert.equal(answer.response.status, 200);
  assert.equal(answer.value.message.mode, "demo");
  assert.equal(answer.value.message.citationFormat, CITATION_FORMAT);
  assert.ok(answer.value.message.citations.length);
  const reopened = await openStore(file);
  assert.equal(reopened.getSession(session.id).messages.length, 2);
  const full = await request(`/api/documents/${documents.value[0].id}`);
  assert.equal(typeof full.value.text, "string");
  assert.equal((await request("/api/sessions")).value[0].messageCount, 2);
});

test("uploaded numeric source references survive API querying and restart alongside legacy answers", async t => {
  const { request, store, file } = await fixture(t);
  const { value: uploaded, response } = await request("/api/documents", referenceUpload);
  assert.equal(response.status, 201);
  assert.equal((await request(`/api/documents/${uploaded.id}`)).value.text, referenceUpload.text);
  const { value: session } = await request("/api/sessions", {});
  const legacy = await store.addTurn(session.id, "Earlier release question", {
    content: "An earlier release answer used numeric citations [1].",
    citations: [{ id: "legacy-source:c1", index: 1, title: "Earlier source", text: "Earlier release evidence." }],
    mode: "demo", trace: [], metrics: { sourcesUsed: 1 },
  });
  assert.equal(Object.hasOwn(legacy, "citationFormat"), false);
  const answer = await request("/api/chat", { sessionId: session.id, message: referenceQuestion, mode: "demo", documentIds: [uploaded.id] });
  assert.equal(answer.response.status, 200);
  const message = answer.value.message;
  assert.equal(message.citationFormat, CITATION_FORMAT);
  for (const sentence of sourceSentences) assert.ok(message.content.includes(sentence));
  assert.match(message.content, /\[atlas:1\]/);
  assert.equal(message.citations.length, 1);
  assert.equal(message.citations[0].documentId, uploaded.id);
  assert.deepEqual(verifyCitations(message.content, message.citations), { valid: true, invalid: [], referenced: [1] });

  const history = (await request(`/api/sessions/${session.id}`)).value.messages;
  assert.deepEqual(history.filter(item => item.role === "assistant"), [legacy, message]);
  const reopened = await openStore(file);
  assert.deepEqual(reopened.getSession(session.id).messages, history);
  const saved = JSON.parse(await readFile(file, "utf8")).sessions.find(item => item.id === session.id);
  assert.equal(Object.hasOwn(saved.messages[1], "citationFormat"), false);
  assert.equal(saved.messages[3].citationFormat, "atlas-v1");
});

test("uploads are retrieved, scope filtering is respected, and bad formats fail", async t => {
  const { request } = await fixture(t);
  const upload = await request("/api/documents", { filename: "coffee.md", text: "# Coffee policy\nThe fictional team orders purple coffee every Wednesday at 11 UTC." });
  assert.equal(upload.response.status, 201);
  const search = await request("/api/search", { query: "purple coffee", documentIds: [upload.value.id] });
  assert.ok(search.value.length);
  assert.ok(search.value.every(chunk => chunk.documentId === upload.value.id));
  assert.equal((await request("/api/documents", { filename: "file.pdf", text: "invalid" })).response.status, 400);
  assert.equal((await request("/api/search", { query: "coffee", documentIds: ["unknown"] })).response.status, 400);
  assert.equal((await request("/api/search", { query: "coffee", documentIds: [] })).response.status, 400);
});

test("unconfigured live mode fails clearly and never writes a fake demo turn", async t => {
  const { request, store } = await fixture(t);
  const { value: session } = await request("/api/sessions", {});
  const answer = await request("/api/chat", { sessionId: session.id, message: "What is the release process?", mode: "live" });
  assert.equal(answer.response.status, 503);
  assert.equal(answer.value.code, "LIVE_NOT_CONFIGURED");
  assert.equal(store.getSession(session.id).messages.length, 0);
});

test("API rejects malformed writes, cross-origin writes and unknown conversations", async t => {
  const { request, base } = await fixture(t);
  assert.equal((await request("/api/chat", { sessionId: "missing", message: "release" })).response.status, 404);
  const response = await fetch(base + "/api/sessions", { method: "POST", headers: { "content-type": "application/json", origin: "https://other.example" }, body: "{}" });
  assert.equal(response.status, 403);
  const malformed = await fetch(base + "/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.equal(malformed.status, 400);
  assert.equal((await fetch(base + "/.env.local")).status, 404);
  assert.equal((await fetch(base + "/shared/rag.mjs")).headers.get("content-type"), "text/javascript; charset=utf-8");
  const reboundStatus = await new Promise((resolve, reject) => get(base + "/api/documents", { headers: { host: "evil.example" } }, response => { response.resume(); resolve(response.statusCode); }).on("error", reject));
  assert.equal(reboundStatus, 403);
  assert.equal((await fetch(base + "/api/documents", { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
});

test("durable store serializes concurrent writes and does not reset corrupt data", async t => {
  const { store, file } = await fixture(t);
  await Promise.all(Array.from({ length: 8 }, () => store.createSession()));
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.sessions.length, 8);
  assert.equal((await openStore(file)).listSessions().length, 8);
  await writeFile(file, "{corrupt");
  await assert.rejects(openStore(file), /Workspace data could not be read/);
  assert.equal(await readFile(file, "utf8"), "{corrupt");
});
