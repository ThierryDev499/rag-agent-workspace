import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Pages build uses the same real retrieval, persists browser history, and forbids live mode", async t => {
  const originalFetch = globalThis.fetch;
  const previousStorage = globalThis.localStorage;
  const storage = new Map();
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  globalThis.fetch = async () => new Response(JSON.stringify({ staticDemo: true }), { headers: { "content-type": "application/json" } });
  t.after(() => { globalThis.fetch = originalFetch; if (previousStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = previousStorage; });
  const { createWorkspaceClient } = await import("../docs/api-client.mjs");
  const client = await createWorkspaceClient();
  assert.equal((await client.bootstrap()).health.storage, "browser");
  const session = await client.createSession();
  const answer = await client.chat({ sessionId: session.id, message: "What is the release rollback policy?" });
  assert.equal(answer.mode, "demo");
  assert.ok(answer.citations.length);
  const reopened = await createWorkspaceClient();
  assert.equal((await reopened.getSession(session.id)).messages.length, 2);
  await assert.rejects(client.chat({ sessionId: session.id, message: "release", mode: "live" }), /cannot run on a static site/);
  const config = JSON.parse(await readFile(new URL("../docs/site-config.json", import.meta.url)));
  assert.equal(config.staticDemo, true);
});
