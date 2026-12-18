import test from "node:test";
import assert from "node:assert/strict";
import { runLive, validateLiveAnswer } from "../lib/live.mjs";
import { CITATION_FORMAT, citationReference, searchDocuments } from "../shared/rag.mjs";
import { sampleDocuments } from "../shared/sample-documents.mjs";
import { referenceDocument, referenceQuestion, sourceSentences } from "./fixtures/citation-source.mjs";

const env = { ENABLE_LIVE_MODE: "true", AI_GATEWAY_API_KEY: "test-only-not-a-real-key", AI_GATEWAY_MODEL: "test/model", EVE_SERVER_URL: "http://127.0.0.1:4184" };

test("live adapter uses the documented Eve client contract with a stub, not a paid model", async () => {
  const question = "What is the release rollback policy?";
  const evidence = searchDocuments(question, sampleDocuments, { limit: 6 }).map((item, index) => ({ ...item, index: index + 1 }));
  let sent;
  const delivery = {
    async *stream() { yield { type: "task.started", data: { name: "researcher" } }; yield { type: "call.settled", data: { toolName: "read_source", outcome: "completed" } }; },
    async result() { return { status: "completed", data: { answer: "The release playbook defines rollback triggers. [atlas:1]", citationIds: [evidence[0].id] } }; },
  };
  const result = await runLive(question, sampleDocuments, { createLiveScope: async () => ({ id: "00000000-0000-4000-8000-000000000001" }) }, {
    env,
    clientFactory: () => ({ sessions: { create: async () => ({ session: { send: async (prompt, options) => { sent = { prompt, options }; return delivery; } } }) } }),
  });
  assert.equal(result.mode, "live");
  assert.equal(result.citationFormat, CITATION_FORMAT);
  assert.equal(result.citations[0].id, evidence[0].id);
  assert.ok(sent.options.outputSchema);
  assert.match(sent.prompt, /Delegate evidence selection/);
  assert.ok(sent.prompt.includes(citationReference(1)), "The live prompt must give the model an unambiguous application citation marker.");
  assert.ok(result.trace.some(step => step.label === "researcher"));
});

test("citation gate rejects invented IDs and invalid reserved references", () => {
  const evidence = [{ id: "real:c1", index: 1, text: "A real passage." }];
  assert.throws(() => validateLiveAnswer({ answer: "Invented [atlas:1]", citationIds: ["fake:c1"] }, evidence), /outside/);
  assert.throws(() => validateLiveAnswer({ answer: "Wrong number [atlas:99]", citationIds: ["real:c1"] }, evidence), /invalid/);
  assert.throws(() => validateLiveAnswer({ answer: "Bare source number [1]", citationIds: ["real:c1"] }, evidence), /invalid|missing/);
  assert.throws(() => validateLiveAnswer({ answer: "No citation", citationIds: [] }, evidence));
});

test("live citation validation distinguishes original source numbers from reserved references", () => {
  const evidence = [{ id: "real:c1", index: 1, text: referenceDocument.text }];
  const literalSource = sourceSentences.join(" ");
  const content = literalSource + " [atlas:1]";
  const accepted = validateLiveAnswer({ answer: content, citationIds: [evidence[0].id] }, evidence);
  assert.equal(accepted.content, content);
  assert.equal(accepted.citationFormat, CITATION_FORMAT);
  assert.deepEqual(accepted.citations, evidence);
  assert.throws(() => validateLiveAnswer({ answer: literalSource, citationIds: [evidence[0].id] }, evidence), /invalid|missing/);
  assert.throws(() => validateLiveAnswer({ answer: content + " [atlas:99]", citationIds: [evidence[0].id] }, evidence), /invalid/);
  assert.throws(() => validateLiveAnswer({ answer: content, citationIds: ["invented:c1"] }, evidence), /outside/);
});

test("live adapter preserves literal source references and returns the reserved format metadata", async () => {
  const evidence = searchDocuments(referenceQuestion, [referenceDocument], { limit: 6 });
  assert.equal(evidence.length, 1);
  let prompt;
  const content = sourceSentences.join(" ") + " [atlas:1]";
  const delivery = {
    async *stream() {},
    async result() { return { status: "completed", data: { answer: content, citationIds: [evidence[0].id] } }; },
  };
  const result = await runLive(referenceQuestion, [referenceDocument], { createLiveScope: async () => ({ id: "00000000-0000-4000-8000-000000000001" }) }, {
    env,
    clientFactory: () => ({ sessions: { create: async () => ({ session: { send: async value => { prompt = value; return delivery; } } }) } }),
  });
  assert.equal(result.content, content);
  assert.equal(result.citationFormat, CITATION_FORMAT);
  assert.equal(result.citations[0].documentId, referenceDocument.id);
  assert.ok(prompt.includes(citationReference(1)));
});

test("live failure never substitutes a deterministic answer", async () => {
  let cancelled = false;
  await assert.rejects(runLive("release process", sampleDocuments, { createLiveScope: async () => ({ id: "scope" }) }, {
    env,
    clientFactory: () => ({ sessions: { create: async () => ({ session: { send: async () => { throw new Error("offline stub"); }, cancel: async () => { cancelled = true; } } }) } }),
  }), /No demo answer was substituted/);
  assert.equal(cancelled, true);
});
