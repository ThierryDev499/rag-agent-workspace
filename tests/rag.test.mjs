import test from "node:test";
import assert from "node:assert/strict";
import { sampleDocuments } from "../shared/sample-documents.mjs";
import { CITATION_FORMAT, citationReference, chunkDocument, runDemo, searchDocuments, validateDocument, verifyCitations } from "../shared/rag.mjs";
import { referenceDocument, referenceQuestion, sourceSentences } from "./fixtures/citation-source.mjs";

test("chunk IDs and line ranges map to actual original text", () => {
  const document = sampleDocuments[0];
  const chunks = chunkDocument(document, { size: 40, overlap: 10 });
  assert.ok(chunks.length > 2);
  assert.equal(new Set(chunks.map(chunk => chunk.id)).size, chunks.length);
  for (const chunk of chunks) {
    assert.equal(chunk.documentId, document.id);
    assert.ok(document.text.split("\n").slice(chunk.lineStart - 1, chunk.lineEnd).join("\n").includes(chunk.text));
  }
  assert.throws(() => chunkDocument(document, { size: 40, overlap: 40 }));
});

test("BM25 release query avoids weak unrelated policy matches", () => {
  const hits = searchDocuments("What are the steps to release a change, and when should we roll back?", sampleDocuments);
  assert.ok(hits.length > 0);
  assert.ok(hits.every(hit => hit.documentId === "northstar-release"));
  assert.match(hits[0].text, /Roll back/);
});

test("release answer excludes incomplete leading and trailing chunk sentences", () => {
  const answer = runDemo("What are the steps to release a change, and when should we roll back?", sampleDocuments);
  assert.equal(answer.refused, false);
  assert.ok(answer.citations.every(citation => citation.documentId === "northstar-release"));
  for (const paragraph of answer.content.split("\n\n").slice(1)) {
    assert.match(paragraph, /[.!?]\s+\[atlas:\d+\]$/);
  }
  assert.doesNotMatch(answer.content, /Roll back if the error rate\s+\[/);
  assert.doesNotMatch(answer.content, /Source excerpt \(incomplete\)/);
  assert.match(answer.content, /2 percent for five consecutive minutes/);
});

test("when only partial source text exists, it is explicitly labeled as an incomplete excerpt", () => {
  const source = { id: "fragment", title: "Release source", text: "Release policy " + "release evidence ".repeat(140) };
  const chunks = chunkDocument(source);
  assert.ok(chunks.slice(1).every(chunk => chunk.startsMidSentence));
  const answer = runDemo("release policy", [source]);
  assert.equal(answer.refused, false);
  assert.match(answer.content, /Source excerpt \(incomplete\): “….+…” \[atlas:1\]/);
  assert.equal(verifyCitations(answer.content, answer.citations).valid, true);
});

test("deterministic demo extracts retention evidence and validates every citation", () => {
  const answer = runDemo("Compare retention periods for chat history, uploaded documents, logs, and backups.", sampleDocuments);
  assert.equal(answer.mode, "demo");
  assert.equal(answer.citationFormat, CITATION_FORMAT);
  assert.match(answer.content, /90 days/);
  assert.match(answer.content, /30 days/);
  assert.match(answer.content, /14 days/);
  assert.equal(verifyCitations(answer.content, answer.citations).valid, true);
  assert.deepEqual(answer.trace.map(step => step.id), ["plan", "retrieve", "answer", "verify"]);
  assert.ok(answer.trace.every(step => step.durationMs >= 0));
});

test("no evidence produces a refusal rather than a generic generated answer", () => {
  assert.deepEqual(searchDocuments("Who won the Mars football championship?", sampleDocuments), []);
  const answer = runDemo("Who won the Mars football championship?", sampleDocuments);
  assert.equal(answer.refused, true);
  assert.equal(answer.citationFormat, CITATION_FORMAT);
  assert.equal(answer.citations.length, 0);
  assert.equal(verifyCitations("Invented policy [atlas:99]", [{ index: 1 }]).valid, false);
  assert.equal(verifyCitations("An unsupported answer", [{ index: 1 }]).valid, false);
});

test("source numeric references remain literal while demo citations use the reserved namespace", () => {
  assert.equal(CITATION_FORMAT, "atlas-v1");
  assert.equal(citationReference(1), "[atlas:1]");
  const answer = runDemo(referenceQuestion, [referenceDocument]);
  assert.equal(answer.refused, false);
  assert.equal(answer.citationFormat, CITATION_FORMAT);
  for (const sentence of sourceSentences) assert.ok(answer.content.includes(sentence), "Source wording and its original numeric reference must be preserved.");
  assert.ok(answer.content.includes(citationReference(1)));
  assert.equal(answer.citations.length, 1);
  assert.equal(answer.citations[0].documentId, referenceDocument.id);
  const check = verifyCitations(answer.content, answer.citations);
  assert.deepEqual(check, { valid: true, invalid: [], referenced: [1] });
});

test("literal source numbers cannot satisfy or invalidate application citation requirements", () => {
  const evidence = [{ index: 1 }];
  const literalOnly = sourceSentences.join(" ");
  assert.deepEqual(verifyCitations(literalOnly, evidence), { valid: false, invalid: [], referenced: [] });
  assert.equal(verifyCitations(literalOnly, evidence, { requireCitation: false }).valid, true);
  assert.deepEqual(verifyCitations(literalOnly + " [atlas:1]", evidence), { valid: true, invalid: [], referenced: [1] });
  assert.deepEqual(verifyCitations(literalOnly + " [atlas:1] [atlas:99]", evidence), { valid: false, invalid: [99], referenced: [1, 99] });
});

test("ingestion accepts bounded text and markdown without executing markup", () => {
  const document = validateDocument({ filename: "notes.md", text: "<script>doNotExecute()</script>\nAn untrusted source passage." });
  assert.match(document.text, /<script>/);
  assert.throws(() => validateDocument({ filename: "notes.pdf", text: "not a PDF" }), /\.txt or \.md/);
  assert.throws(() => validateDocument({ filename: "notes.txt", text: "x".repeat(50001) }), /50,000/);
  assert.throws(() => validateDocument({ filename: "notes.txt", text: "binary\u0000data" }), /Binary/);
});
