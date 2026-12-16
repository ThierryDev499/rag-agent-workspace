import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { sampleDocuments } from "../shared/sample-documents.mjs";
import { documentMetadata, LIMITS, validateDocument } from "../shared/rag.mjs";

export const defaultStoreFile = () => path.resolve(process.env.ATLAS_DATA_FILE || path.join(process.cwd(), ".data", "workspace.json"));

export async function openStore(file = defaultStoreFile()) {
  let state;
  try {
    state = JSON.parse(await readFile(file, "utf8"));
    if (state.version !== 1 || !Array.isArray(state.documents) || !Array.isArray(state.sessions)) throw new Error("Unsupported workspace data format.");
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error(`Workspace data could not be read. Preserve the file and check its format. ${error.message}`);
    state = { version: 1, documents: structuredClone(sampleDocuments), sessions: [], liveRequests: [] };
  }
  let queue = Promise.resolve();
  async function save() {
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    await rename(temporary, file);
  }
  async function mutate(action) {
    const operation = queue.then(async () => {
      const previous = structuredClone(state);
      try { const result = action(state); await save(); return structuredClone(result); }
      catch (error) { state = previous; throw error; }
    });
    queue = operation.catch(() => {});
    return operation;
  }
  await save();
  return {
    getDocuments: () => structuredClone(state.documents),
    listDocuments: () => state.documents.map(documentMetadata),
    getDocument: id => structuredClone(state.documents.find(document => document.id === id) || null),
    listSessions: () => state.sessions.map(({ messages, ...session }) => ({ ...session, messageCount: messages.length })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    getSession: id => structuredClone(state.sessions.find(session => session.id === id) || null),
    createSession: () => mutate(data => {
      if (data.sessions.length >= 50) throw new Error("This local workspace is limited to 50 conversations.");
      const session = { id: randomUUID(), title: "New conversation", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [] };
      data.sessions.push(session); return session;
    }),
    addDocument: input => mutate(data => {
      const document = validateDocument(input);
      const existing = data.documents.find(item => item.text === document.text);
      if (existing) return documentMetadata(existing);
      if (data.documents.length >= LIMITS.maxDocuments) throw new Error(`The workspace is limited to ${LIMITS.maxDocuments} documents.`);
      const entry = { ...document, id: randomUUID(), createdAt: new Date().toISOString() };
      data.documents.push(entry); return documentMetadata(entry);
    }),
    addTurn: (sessionId, question, answer) => mutate(data => {
      const session = data.sessions.find(item => item.id === sessionId);
      if (!session) throw new Error("Conversation not found.");
      if (session.messages.length >= 200) throw new Error("Start a new conversation after 100 questions.");
      const createdAt = new Date().toISOString();
      const assistant = { ...answer, id: randomUUID(), role: "assistant", createdAt };
      if (!session.messages.length) session.title = question.slice(0, 58);
      session.messages.push({ id: randomUUID(), role: "user", content: question, createdAt }, assistant);
      session.updatedAt = createdAt;
      return assistant;
    }),
    createLiveScope: (question, evidence) => mutate(data => {
      const now = Date.now();
      const scope = { id: randomUUID(), question, evidence, expiresAt: now + 15 * 60_000 };
      data.liveRequests = [...(data.liveRequests || []).filter(item => item.expiresAt > now).slice(-19), scope];
      return scope;
    }),
  };
}

export async function readLiveScope(requestId) {
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error("Invalid request scope.");
  const data = JSON.parse(await readFile(defaultStoreFile(), "utf8"));
  const scope = data.liveRequests?.find(item => item.id === requestId && item.expiresAt > Date.now());
  if (!scope) throw new Error("The evidence scope is missing or expired. Send a new question.");
  return scope;
}
