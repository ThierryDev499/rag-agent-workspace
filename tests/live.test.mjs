import test from "node:test";
import assert from "node:assert/strict";
import { runLive, validateLiveAnswer } from "../lib/live.mjs";
import { searchDocuments } from "../shared/rag.mjs";
import { sampleDocuments } from "../shared/sample-documents.mjs";

const env = { ENABLE_LIVE_MODE: "true", AI_GATEWAY_API_KEY: "test-only-not-a-real-key", AI_GATEWAY_MODEL: "test/model", EVE_SERVER_URL: "http://127.0.0.1:4184" };

test("live adapter uses the documented Eve client contract with a stub, not a paid model", async () => {
  const question = "What is the release rollback policy?";
  const evidence = searchDocuments(question, sampleDocuments, { limit: 6 }).map((item, index) => ({ ...item, index: index + 1 }));
  let sent;
  const delivery = {
    async *stream() { yield { type: "task.started", data: { name: "researcher" } }; yield { type: "call.settled", data: { toolName: "read_source", outcome: "completed" } }; },
    async result() { return { status: "completed", data: { answer: "The release playbook defines rollback triggers. [1]", citationIds: [evidence[0].id] } }; },
  };
  const result = await runLive(question, sampleDocuments, { createLiveScope: async () => ({ id: "00000000-0000-4000-8000-000000000001" }) }, {
    env,
    clientFactory: () => ({ sessions: { create: async () => ({ session: { send: async (prompt, options) => { sent = { prompt, options }; return delivery; } } }) } }),
  });
  assert.equal(result.mode, "live");
  assert.equal(result.citations[0].id, evidence[0].id);
  assert.ok(sent.options.outputSchema);
  assert.match(sent.prompt, /Delegate evidence selection/);
  assert.ok(result.trace.some(step => step.label === "researcher"));
});

test("citation gate rejects invented IDs and invalid numbered references", () => {
  const evidence = [{ id: "real:c1", index: 1, text: "A real passage." }];
  assert.throws(() => validateLiveAnswer({ answer: "Invented [1]", citationIds: ["fake:c1"] }, evidence), /outside/);
  assert.throws(() => validateLiveAnswer({ answer: "Wrong number [7]", citationIds: ["real:c1"] }, evidence), /invalid/);
  assert.throws(() => validateLiveAnswer({ answer: "No citation", citationIds: [] }, evidence));
});

test("live failure never substitutes a deterministic answer", async () => {
  let cancelled = false;
  await assert.rejects(runLive("release process", sampleDocuments, { createLiveScope: async () => ({ id: "scope" }) }, {
    env,
    clientFactory: () => ({ sessions: { create: async () => ({ session: { send: async () => { throw new Error("offline stub"); }, cancel: async () => { cancelled = true; } } }) } }),
  }), /No demo answer was substituted/);
  assert.equal(cancelled, true);
});
