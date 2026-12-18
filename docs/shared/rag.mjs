const STOP = new Set("a an and are as at be by can do does for from how i in is it me my of on or our that the their this to us was we what when where which who why will with would you your".split(" "));
export const LIMITS = Object.freeze({ maxDocuments: 30, maxTextLength: 50_000, maxQuestionLength: 1500, maxTitleLength: 120 });
export const CITATION_FORMAT = "atlas-v1";

export function citationReference(index) {
  if (!Number.isSafeInteger(index) || index < 1) throw new Error("Invalid citation index.");
  return `[atlas:${index}]`;
}

export function tokenize(text) {
  return String(text).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .match(/[a-z0-9]+/g)?.filter(token => token.length > 1 && !STOP.has(token)) || [];
}

export function chunkDocument(document, { size = 110, overlap = 22 } = {}) {
  if (!Number.isInteger(size) || size < 20 || !Number.isInteger(overlap) || overlap < 0 || overlap >= size) throw new Error("Invalid chunk settings");
  const words = [...document.text.matchAll(/\S+/g)];
  const chunks = [];
  for (let offset = 0; offset < words.length; offset += size - overlap) {
    const endWord = words[Math.min(offset + size, words.length) - 1];
    const start = words[offset].index;
    const end = endWord.index + endWord[0].length;
    const prefix = document.text.slice(0, start);
    const headings = [...prefix.matchAll(/^#{1,4}\s+(.+)$/gm)];
    chunks.push({
      id: `${document.id}:c${chunks.length + 1}`, documentId: document.id,
      title: document.title, section: headings.at(-1)?.[1] || "Overview",
      lineStart: prefix.split("\n").length,
      lineEnd: document.text.slice(0, end).split("\n").length,
      startsMidSentence: start > 0 && !/(?:[.!?]["')\]]?|\n)\s*$/.test(prefix),
      text: document.text.slice(start, end),
    });
    if (offset + size >= words.length) break;
  }
  return chunks;
}

export function documentMetadata(document) {
  const { text, ...metadata } = document;
  return { ...metadata, wordCount: text.trim().split(/\s+/).length, chunkCount: chunkDocument(document).length };
}

export function validateDocument(input) {
  if (!input || typeof input.text !== "string" || !input.text.trim()) throw new Error("Document text is required.");
  if (input.text.length > LIMITS.maxTextLength) throw new Error("Documents are limited to 50,000 characters.");
  if (/\u0000/.test(input.text)) throw new Error("Binary documents are not supported.");
  if (typeof input.filename !== "string" || !/\.(txt|md)$/i.test(input.filename)) throw new Error("Choose a .txt or .md file.");
  const title = String(input.title || input.filename.replace(/\.(txt|md)$/i, "")).trim();
  if (!title || title.length > LIMITS.maxTitleLength) throw new Error("Document titles must contain 1 to 120 characters.");
  return { title, filename: input.filename.split(/[\\/]/).at(-1).slice(0, 160), text: input.text.trim(), tag: "Your documents", source: "upload" };
}

export function searchDocuments(question, documents, { limit = 5 } = {}) {
  const terms = [...new Set(tokenize(question))].slice(0, 32);
  const chunks = documents.flatMap(document => chunkDocument(document));
  if (!terms.length || !chunks.length) return [];
  const indexed = chunks.map(chunk => ({ chunk, tokens: tokenize(`${chunk.title} ${chunk.section} ${chunk.text}`) }));
  const average = indexed.reduce((sum, item) => sum + item.tokens.length, 0) / indexed.length;
  const frequency = new Map(terms.map(term => [term, indexed.filter(item => item.tokens.includes(term)).length]));
  const ranked = indexed.map(({ chunk, tokens }) => {
    const counts = new Map();
    for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
    let score = 0;
    for (const term of terms) {
      const tf = counts.get(term) || 0;
      if (!tf) continue;
      const df = frequency.get(term);
      const idf = Math.log(1 + (indexed.length - df + 0.5) / (df + 0.5));
      score += idf * (tf * 2.3) / (tf + 1.3 * (0.25 + 0.75 * tokens.length / average));
    }
    return { ...chunk, score: Number(score.toFixed(4)) };
  }).filter(chunk => chunk.score > 0.15).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const perDocument = new Map();
  return ranked.filter(chunk => chunk.score >= ranked[0].score * 0.3).filter(chunk => {
    const count = perDocument.get(chunk.documentId) || 0;
    perDocument.set(chunk.documentId, count + 1);
    return count < 2;
  }).slice(0, Math.max(1, Math.min(8, limit)));
}

export function verifyCitations(content, evidence, { requireCitation = true } = {}) {
  // Ordinary numeric brackets belong to source text, not Atlas's reference map.
  const references = [...content.matchAll(/\[atlas:(\d+)\]/g)].map(match => Number(match[1]));
  const invalid = references.filter(index => !evidence.some(item => item.index === index));
  return { valid: !invalid.length && (!requireCitation || references.length > 0), invalid, referenced: [...new Set(references)] };
}

function excerpts(question, hit) {
  const terms = new Set(tokenize(question));
  const paragraphs = hit.text.replace(/^#{1,4}[^\n]*(?:\n|$)/gm, "").trim().split(/\n\s*\n/);
  const candidates = [];
  for (const paragraph of paragraphs) {
    // A wrapped physical line is not a sentence boundary. Paragraph breaks and
    // punctuation remain boundaries; incomplete leading/trailing units do not.
    const sentences = paragraph.replace(/\n+/g, " ").split(/(?<=[.!?])\s+/);
    for (const sentence of sentences) {
      const text = sentence.trim();
      const order = candidates.length;
      candidates.push({ text, order,
        complete: /[.!?]["')\]]?$/.test(text) && !(order === 0 && hit.startsMidSentence),
        relevance: tokenize(text).filter(term => terms.has(term)).length });
    }
  }
  const relevant = candidates.filter(item => item.text.length > 18 && !/^Fictional demonstration/.test(item.text) && item.relevance > 0);
  const select = items => items.sort((a, b) => b.relevance - a.relevance || a.order - b.order)
    .slice(0, /compare|periods/i.test(question) ? 4 : 3).sort((a, b) => a.order - b.order).map(item => item.text);
  return { complete: select(relevant.filter(item => item.complete)), fragments: select(relevant.filter(item => !item.complete)).slice(0, 1) };
}

export function assembleExtractiveAnswer(question, hits) {
  const citations = [];
  const paragraphs = [];
  const seen = new Set();
  const extracted = hits.map(hit => ({ hit, excerpts: excerpts(question, hit) }));
  const hasCompleteEvidence = extracted.some(item => item.excerpts.complete.length > 0);
  for (const { hit, excerpts: selected } of extracted) {
    const matches = (hasCompleteEvidence ? selected.complete : selected.fragments).filter(sentence => !seen.has(sentence));
    if (!matches.length) continue;
    matches.forEach(sentence => seen.add(sentence));
    const citation = { ...hit, index: citations.length + 1 };
    citations.push(citation);
    const passage = hasCompleteEvidence ? matches.join(" ") : `Source excerpt (incomplete): “…${matches.join(" ")}…”`;
    paragraphs.push(`${passage} ${citationReference(citation.index)}`);
    if (citations.length === 3) break;
  }
  if (!citations.length) return { content: "I couldn't find enough evidence in this workspace to answer that. Try a question about releases, retention, access, incident response, or AI grounding, or add a relevant document.", citations: [], citationFormat: CITATION_FORMAT, refused: true };
  return { content: `Here is the evidence I found in your workspace:\n\n${paragraphs.join("\n\n")}`, citations, citationFormat: CITATION_FORMAT, refused: false };
}

export function runDemo(question, documents) {
  const start = performance.now();
  const trace = [];
  let step = performance.now();
  const terms = [...new Set(tokenize(question))];
  const intent = /compare|difference|versus|both/i.test(question) ? "Compare evidence across documents" : "Find relevant policy passages";
  trace.push({ id: "plan", label: "Query plan", status: "complete", detail: `${intent}; ${terms.length} search terms. Deterministic, no LLM.`, durationMs: performance.now() - step });
  step = performance.now();
  const hits = searchDocuments(question, documents);
  const chunksSearched = documents.reduce((sum, document) => sum + chunkDocument(document).length, 0);
  trace.push({ id: "retrieve", label: "BM25 search", status: "complete", detail: `Ranked ${chunksSearched} chunks; selected ${hits.length} passages.`, durationMs: performance.now() - step });
  step = performance.now();
  const answer = assembleExtractiveAnswer(question, hits);
  trace.push({ id: "answer", label: "Extractive response", status: "complete", detail: answer.refused ? "Insufficient evidence; no answer invented." : "Assembled exact sentences from retrieved passages.", durationMs: performance.now() - step });
  step = performance.now();
  const check = verifyCitations(answer.content, answer.citations, { requireCitation: !answer.refused });
  if (!check.valid) throw new Error("Citation validation failed.");
  trace.push({ id: "verify", label: "Citation check", status: "complete", detail: `${check.referenced.length} citation identifiers verified. Claim semantics still require review.`, durationMs: performance.now() - step });
  return { ...answer, mode: "demo", trace, metrics: { chunksSearched, sourcesUsed: answer.citations.length, latencyMs: performance.now() - start } };
}
