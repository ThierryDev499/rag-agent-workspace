import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readLiveScope, defaultStoreFile } from "../../lib/store.mjs";

export async function scopedEvidence(requestId: string, tool: string) {
  const scope = await readLiveScope(requestId);
  const directory = path.join(path.dirname(defaultStoreFile()), "audit");
  mkdirSync(directory, { recursive: true });
  const auditFile = path.join(directory, `${requestId}.json`);
  let calls: { tool: string; at: string }[] = [];
  try { calls = JSON.parse(readFileSync(auditFile, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (calls.length >= 12) throw new Error("This request has reached its 12-call tool budget.");
  calls.push({ tool, at: new Date().toISOString() });
  writeFileSync(auditFile, JSON.stringify(calls), { mode: 0o600 });
  return scope;
}
