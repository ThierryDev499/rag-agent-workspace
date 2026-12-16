import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { openStore } from "./lib/store.mjs";
import { liveConfiguration, runLive } from "./lib/live.mjs";
import { LIMITS, runDemo, searchDocuments } from "./shared/rag.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };

async function body(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) throw Object.assign(new Error("Send application/json."), { status: 415 });
  let length = 0;
  const parts = [];
  for await (const part of request) { length += part.length; if (length > 250_000) throw Object.assign(new Error("Request is too large."), { status: 413 }); parts.push(part); }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { throw Object.assign(new Error("Invalid JSON request."), { status: 400 }); }
}

function json(response, status, value) { response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }); response.end(JSON.stringify(value)); }

export async function createApp({ storeFile, env = process.env, liveRunner = runLive } = {}) {
  const store = await openStore(storeFile);
  const inFlight = new Set();
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      const method = request.method;
      const host = new URL(`http://${request.headers.host || "invalid"}`).hostname;
      if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) return json(response, 403, { error: "Only a loopback Host header is allowed." });
      if (url.pathname.startsWith("/api/") && request.headers["sec-fetch-site"] === "cross-site") return json(response, 403, { error: "Cross-site API access is disabled." });
      if (method === "POST" && request.headers.origin && new URL(request.headers.origin).host !== request.headers.host) return json(response, 403, { error: "Cross-origin writes are disabled." });
      if (url.pathname === "/api/health" && method === "GET") return json(response, 200, { status: "ready", defaultMode: "demo", storage: "server", live: liveConfiguration(env) });
      if (url.pathname === "/api/documents" && method === "GET") return json(response, 200, store.listDocuments());
      if (url.pathname === "/api/documents" && method === "POST") return json(response, 201, await store.addDocument(await body(request)));
      if (url.pathname.startsWith("/api/documents/") && method === "GET") {
        const document = store.getDocument(decodeURIComponent(url.pathname.slice(15)));
        return json(response, document ? 200 : 404, document || { error: "Document not found." });
      }
      if (url.pathname === "/api/sessions" && method === "GET") return json(response, 200, store.listSessions());
      if (url.pathname === "/api/sessions" && method === "POST") { await body(request); return json(response, 201, await store.createSession()); }
      if (url.pathname.startsWith("/api/sessions/") && method === "GET") {
        const session = store.getSession(decodeURIComponent(url.pathname.slice(14)));
        return json(response, session ? 200 : 404, session || { error: "Conversation not found." });
      }
      if (["/api/search", "/api/chat"].includes(url.pathname) && method === "POST") {
        const input = await body(request);
        const question = input.message ?? input.query;
        if (typeof question !== "string" || !question.trim() || question.length > LIMITS.maxQuestionLength) throw new Error("Questions must contain 1 to 1,500 characters.");
        let documents = store.getDocuments();
        if (input.documentIds !== undefined) {
          if (!Array.isArray(input.documentIds) || !input.documentIds.length || input.documentIds.some(id => typeof id !== "string" || !documents.some(document => document.id === id))) throw new Error("Select at least one valid document.");
          documents = documents.filter(document => input.documentIds.includes(document.id));
        }
        if (url.pathname === "/api/search") return json(response, 200, searchDocuments(question, documents));
        const session = store.getSession(input.sessionId);
        if (!session) return json(response, 404, { error: "Conversation not found." });
        if (input.mode !== undefined && !["demo", "live"].includes(input.mode)) throw new Error("Choose demo or live mode.");
        if (inFlight.has(session.id)) return json(response, 409, { error: "A response is already running in this conversation." });
        inFlight.add(session.id);
        try {
          const answer = input.mode === "live" ? await liveRunner(question.trim(), documents, store, { env }) : runDemo(question.trim(), documents);
          return json(response, 200, { sessionId: session.id, message: await store.addTurn(session.id, question.trim(), answer) });
        } finally { inFlight.delete(session.id); }
      }
      if (url.pathname.startsWith("/api/")) return json(response, 404, { error: "API route not found." });
      if (method !== "GET" && method !== "HEAD") return json(response, 405, { error: "Method not allowed." });
      const requested = decodeURIComponent(url.pathname);
      let file;
      if (["/shared/rag.mjs", "/shared/sample-documents.mjs"].includes(requested)) file = path.join(root, requested);
      else {
        const publicRoot = path.join(root, "public");
        file = path.resolve(publicRoot, `.${requested === "/" ? "/index.html" : requested}`);
        if (!file.startsWith(`${publicRoot}${path.sep}`)) return json(response, 403, { error: "Path is not available." });
      }
      try {
        const bytes = await readFile(file);
        response.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'" });
        response.end(method === "HEAD" ? undefined : bytes);
      } catch (error) { if (error.code === "ENOENT" || error.code === "EISDIR") return json(response, 404, { error: "File not found." }); throw error; }
    } catch (error) { json(response, error.status || 400, { error: error.message || "Request failed.", ...(error.code ? { code: error.code } : {}) }); }
  });
  return { server, store };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server } = await createApp();
  const port = Number(process.env.PORT || 4181);
  server.listen(port, "127.0.0.1", () => console.log(`Atlas ready at http://127.0.0.1:${port} (local demo; no model calls)`));
}
