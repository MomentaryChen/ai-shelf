/**
 * Locate a Cursor agent transcript and its chat store.
 * The store is SQLite (`chats/<bucket>/<sessionId>/store.db`); only JSON blobs
 * are returned. Protobuf checkpoints are skipped — their token field is the
 * context meter, not billed usage.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isValidAgentSessionId } from "../shared/agent-session-resume.js";
import { cursorProjectSlug } from "../shared/cursor-transcript.js";
import { sqliteTableNames, withReadOnlySqlite } from "./local-sqlite.js";
import { createPauser } from "./pause.js";

export function cursorTranscriptPath(
  projectsDir: string,
  cwd: string,
  sessionId: string,
): string | null {
  if (!isValidAgentSessionId(sessionId)) return null;
  const slug = cursorProjectSlug(cwd);
  if (!slug) return null;
  return join(projectsDir, slug, "agent-transcripts", sessionId, `${sessionId}.jsonl`);
}

/** `<session dir>/subagents/*.jsonl` next to the main transcript. */
export function cursorSubagentDir(transcriptPath: string): string {
  return join(transcriptPath, "..", "subagents");
}

/** Chat store for a session id, found by id rather than by guessing the cwd hash. */
export function findCursorChatStore(chatsDir: string, sessionId: string): string | null {
  if (!isValidAgentSessionId(sessionId)) return null;
  let buckets: string[];
  try {
    buckets = readdirSync(chatsDir);
  } catch {
    return null;
  }
  for (const bucket of buckets) {
    const file = join(chatsDir, bucket, sessionId, "store.db");
    if (existsSync(file)) return file;
  }
  return null;
}

function blobText(data: unknown): string | null {
  const buf = Buffer.isBuffer(data) ? data : data instanceof Uint8Array ? Buffer.from(data) : null;
  if (!buf || buf.length === 0) return null;
  let i = 0;
  while (i < buf.length && (buf[i] === 32 || buf[i] === 9 || buf[i] === 10 || buf[i] === 13))
    i += 1;
  const head = buf[i];
  if (head !== 0x7b && head !== 0x5b) return null;
  if (buf.length - i > 8_000_000) return null;
  return buf.subarray(i).toString("utf8");
}

/** Pass on each JSON blob of a chat store, giving the event loop turns. Rejects when unreadable. */
export async function scanCursorStoreTexts(
  dbPath: string,
  onText: (text: string) => void,
): Promise<void> {
  await withReadOnlySqlite(dbPath, async (db) => {
    if (!sqliteTableNames(db).has("blobs")) return;
    const pause = createPauser();
    for (const row of db.prepare("SELECT data FROM blobs").iterate()) {
      const text = blobText(row.data);
      if (text) onText(text);
      await pause();
    }
  });
}

/** JSON blobs from a chat store. Empty when the file is missing or unreadable. */
export async function readCursorStoreTexts(dbPath: string): Promise<string[]> {
  const out: string[] = [];
  try {
    await scanCursorStoreTexts(dbPath, (text) => out.push(text));
    return out;
  } catch {
    return [];
  }
}
