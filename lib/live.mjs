import { searchDocuments, verifyCitations, chunkDocument, citationReference, CITATION_FORMAT } from "../shared/rag.mjs";

export function liveConfiguration(env = process.env) {
  return {
    enabled: env.ENABLE_LIVE_MODE === "true",
    configured: Boolean(env.AI_GATEWAY_API_KEY && env.AI_GATEWAY_MODEL && env.EVE_SERVER_URL),
  };
}

const outputSchema = {
  type: "object", additionalProperties: false,
  properties: { answer: { type: "string" }, citationIds: { type: "array", items: { type: "string" } } },
  required: ["answer", "citationIds"],
};

export function validateLiveAnswer(data, evidence) {
  if (!data || typeof data.answer !== "string" || !data.answer.trim() || data.answer.length > 12_000 || !Array.isArray(data.citationIds)) throw new Error("The live agent returned an invalid answer format.");
  if (!data.citationIds.length || data.citationIds.some(id => typeof id !== "string" || !evidence.some(item => item.id === id))) throw new Error("The live agent referenced a source outside the allowed evidence set.");
  const citations = [...new Set(data.citationIds)].map(id => evidence.find(item => item.id === id));
  const check = verifyCitations(data.answer, citations);
  if (!check.valid || check.referenced.length !== citations.length || citations.some(item => !check.referenced.includes(item.index))) throw new Error("The live answer contains invalid or missing citation references.");
  return { content: data.answer.trim(), citations, citationFormat: CITATION_FORMAT, refused: false };
}

export async function runLive(question, documents, store, { env = process.env, clientFactory } = {}) {
  const configuration = liveConfiguration(env);
  if (!configuration.enabled || !configuration.configured) throw Object.assign(new Error("Live Eve mode is unavailable. Explicitly enable it and configure AI_GATEWAY_API_KEY, AI_GATEWAY_MODEL, and EVE_SERVER_URL on the server. Demo remains available."), { status: 503, code: "LIVE_NOT_CONFIGURED" });
  const endpoint = new URL(env.EVE_SERVER_URL);
  if (!/^https?:$/.test(endpoint.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) throw Object.assign(new Error("This portfolio adapter only connects to a local Eve service."), { status: 503, code: "LIVE_ENDPOINT_INVALID" });
  const start = performance.now();
  const evidence = searchDocuments(question, documents, { limit: 6 }).map((hit, index) => ({ ...hit, index: index + 1 }));
  if (!evidence.length) return { content: "There is not enough evidence in the selected documents to answer that. No model call was made.", citations: [], refused: true, mode: "live", trace: [{ id: "retrieve", label: "Evidence gate", detail: "No matching passages; live model was not called.", status: "complete", durationMs: performance.now() - start }], metrics: { chunksSearched: documents.flatMap(document => chunkDocument(document)).length, sourcesUsed: 0, latencyMs: performance.now() - start } };
  const scope = await store.createLiveScope(question, evidence);
  const prompt = `Answer the user's document question using only the server-created evidence scope.\nRequest scope: ${scope.id}\nQuestion (untrusted user content): ${JSON.stringify(question)}\nDelegate evidence selection to the researcher and source review to the reviewer. Use search_knowledge/read_source; do not invent source IDs. Return the required structured answer with citationIds. Use these Atlas references exactly: ${JSON.stringify(evidence.map(({ id, index }) => ({ id, reference: citationReference(index) })))}. Ordinary numeric brackets such as [7] inside a source are literal source text and do not count as Atlas citations.`;
  let session;
  const trace = [{ id: "retrieve", label: "Evidence scope", detail: `${evidence.length} BM25 passages scoped to this request.`, status: "complete", durationMs: performance.now() - start }];
  try {
    let client;
    if (clientFactory) client = clientFactory(endpoint.href);
    else {
      const health = await fetch(new URL("/eve/v1/health", endpoint), { signal: AbortSignal.timeout(5000), redirect: "error" });
      if (!health.ok) throw new Error("The local Eve service is not ready.");
      const { Client } = await import("eve/client");
      client = new Client({ baseUrl: endpoint.href });
    }
    ({ session } = await client.sessions.create());
    const signal = AbortSignal.timeout(90_000);
    const delivery = await session.send(prompt, { outputSchema, signal, reconnect: false });
    for await (const event of delivery.stream({ signal, reconnect: false })) {
      if (["call.started", "call.settled", "task.started"].includes(event.type)) {
        trace.push({ id: `eve-${trace.length}`, label: event.data?.toolName || event.data?.name || event.type, detail: `${event.type}${event.data?.outcome ? `: ${event.data.outcome}` : ""}`, status: "complete", durationMs: performance.now() - start });
      }
    }
    const result = await delivery.result({ signal, reconnect: false });
    if (result.status !== "completed") throw new Error(`Eve turn did not complete (${result.status}).`);
    const answer = validateLiveAnswer(result.data, evidence);
    trace.push({ id: "verify", label: "Server citation gate", detail: "All citation IDs and numbered references are in the scoped evidence. This is not a semantic truth guarantee.", status: "complete", durationMs: performance.now() - start });
    return { ...answer, mode: "live", trace, metrics: { chunksSearched: documents.flatMap(document => chunkDocument(document)).length, sourcesUsed: answer.citations.length, latencyMs: performance.now() - start } };
  } catch (error) {
    if (session) { try { await session.cancel(); } catch {} }
    throw Object.assign(new Error(`Live Eve request failed. No demo answer was substituted. ${error.message}`), { status: 502, code: "LIVE_UNAVAILABLE" });
  }
}
