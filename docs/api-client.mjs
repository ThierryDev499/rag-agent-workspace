import { sampleDocuments } from "./shared/sample-documents.mjs";
import { documentMetadata, LIMITS, runDemo, validateDocument } from "./shared/rag.mjs";

const STORAGE_KEY = "atlas.workspace.v1";
export async function createWorkspaceClient() {
  const configResponse = await fetch(new URL("./site-config.json", import.meta.url));
  if (!configResponse.ok) throw new Error("Workspace configuration could not be loaded.");
  const config = await configResponse.json();
  if (config.staticDemo) return createBrowserClient();
  const endpoint = new URL("./api/", import.meta.url);
  async function request(route, data) {
    const response = await fetch(new URL(route, endpoint), data === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || "The workspace request failed.");
    return value;
  }
  return {
    bootstrap: async () => { const [documents, sessions, health] = await Promise.all([request("documents"), request("sessions"), request("health")]); return { documents, sessions, health }; },
    createSession: () => request("sessions", {}),
    getSession: id => request(`sessions/${encodeURIComponent(id)}`),
    getDocument: id => request(`documents/${encodeURIComponent(id)}`),
    addDocument: document => request("documents", document),
    chat: async input => (await request("chat", input)).message,
  };
}

function createBrowserClient() {
  let state;
  try { state = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); }
  catch { throw new Error("Saved browser workspace could not be read. Clear the Atlas browser storage to reset it."); }
  state ||= { version: 1, documents: structuredClone(sampleDocuments), sessions: [] };
  if (state.version !== 1 || !Array.isArray(state.documents) || !Array.isArray(state.sessions)) throw new Error("This saved browser workspace has an unsupported format.");
  function save(value = state) { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); } catch { throw new Error("Browser storage is unavailable or full. Your changes could not be saved."); } }
  function mutate(change) {
    const next = structuredClone(state);
    const result = structuredClone(change(next));
    save(next);
    state = next;
    return result;
  }
  const summaries = () => state.sessions.map(({ messages, ...session }) => ({ ...session, messageCount: messages.length })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  save();
  return {
    bootstrap: async () => ({ documents: state.documents.map(documentMetadata), sessions: summaries(), health: { status: "ready", defaultMode: "demo", storage: "browser", live: { enabled: false, configured: false } } }),
    createSession: async () => {
      if (state.sessions.length >= 50) throw new Error("This demo is limited to 50 conversations.");
      const session = { id: crypto.randomUUID(), title: "New conversation", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [] };
      return mutate(next => { next.sessions.push(session); return session; });
    },
    getSession: async id => { const session = state.sessions.find(item => item.id === id); if (!session) throw new Error("Conversation not found."); return structuredClone(session); },
    getDocument: async id => { const document = state.documents.find(item => item.id === id); if (!document) throw new Error("Document not found."); return structuredClone(document); },
    addDocument: async input => {
      const document = validateDocument(input);
      const existing = state.documents.find(item => item.text === document.text);
      if (existing) return documentMetadata(existing);
      if (state.documents.length >= LIMITS.maxDocuments) throw new Error("The demo is limited to 30 documents.");
      const entry = { ...document, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
      return mutate(next => { next.documents.push(entry); return documentMetadata(entry); });
    },
    chat: async ({ sessionId, message, mode = "demo", documentIds }) => {
      if (mode !== "demo") throw new Error("Live agents cannot run on a static site. Run the local server and configure Eve to use live mode.");
      if (typeof message !== "string" || !message.trim() || message.length > LIMITS.maxQuestionLength) throw new Error("Questions must contain 1 to 1,500 characters.");
      const session = state.sessions.find(item => item.id === sessionId);
      if (!session) throw new Error("Conversation not found.");
      if (session.messages.length >= 200) throw new Error("Start a new conversation after 100 questions.");
      let documents = state.documents;
      if (documentIds !== undefined) {
        if (!Array.isArray(documentIds) || !documentIds.length || documentIds.some(id => !documents.some(document => document.id === id))) throw new Error("Select at least one valid document.");
        documents = documents.filter(document => documentIds.includes(document.id));
      }
      const answer = { ...runDemo(message.trim(), documents), id: crypto.randomUUID(), role: "assistant", createdAt: new Date().toISOString() };
      return mutate(next => {
        const savedSession = next.sessions.find(item => item.id === sessionId);
        if (!savedSession.messages.length) savedSession.title = message.trim().slice(0, 58);
        savedSession.messages.push({ id: crypto.randomUUID(), role: "user", content: message.trim(), createdAt: answer.createdAt }, answer);
        savedSession.updatedAt = answer.createdAt;
        return answer;
      });
    },
  };
}
