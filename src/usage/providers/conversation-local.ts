/**
 * Cost-page usage from local Codex and Cursor conversations.
 * Used when the tool has no supplier credentials, or the supplier request fails.
 * Dollars are list-price estimates, the same source as the pane status bar.
 */
import { closeSync, openSync, readFileSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { listCodexRollouts } from "../../electron/agent-session.js";
import { isValidAgentSessionId } from "../../shared/agent-session-resume.js";
import { codexHome } from "../../utils/config.js";
import { createCodexUsageAccumulator } from "../codex-session-usage.js";
import { findCursorChatStore, readCursorStoreTexts } from "../cursor-chat-store.js";
import { createCursorUsageAccumulator } from "../cursor-session-usage.js";
import { listedMessageCostUsd, type TokenCounts } from "../listed-model-price.js";
import { cachedLocalRead, fileSignature, LocalUsageNotFoundError } from "../local-sqlite.js";
import {
  summarizeLocalUsage,
  type LocalUsageRecord,
  type LocalUsageResult,
} from "./local-usage.js";

const MAX_BYTES = 32 * 1024 * 1024;

function readUsageText(file: string): string | null {
  let size = 0;
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size <= 0) return null;
    size = st.size;
  } catch {
    return null;
  }
  if (size <= MAX_BYTES) {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  }
  // The tail still holds a cumulative total, so the first complete snapshot
  // bills the whole session and later lines add only what came after.
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(MAX_BYTES);
    readSync(fd, buf, 0, MAX_BYTES, size - MAX_BYTES);
    const text = buf.toString("utf8");
    const nl = text.indexOf("\n");
    return nl >= 0 ? text.slice(nl + 1) : text;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
}

function recordFrom(usage: TokenCounts, model: string, timestampMs: number): LocalUsageRecord {
  return {
    timestampMs,
    costUsd: listedMessageCostUsd(model, usage) ?? 0,
    inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
    ...(model ? { model } : {}),
  };
}

function codexRecords(text: string, fallbackMs: number): LocalUsageRecord[] {
  const acc = createCodexUsageAccumulator();
  acc.addText(text);
  const out: LocalUsageRecord[] = [];
  for (const event of acc.events()) {
    const tokens =
      event.usage.inputTokens +
      event.usage.outputTokens +
      event.usage.cacheReadTokens +
      event.usage.cacheWriteTokens;
    if (tokens <= 0) continue;
    out.push(recordFrom(event.usage, event.model, event.timestampMs || fallbackMs));
  }
  return out;
}

function cursorRecords(texts: readonly string[], fallbackMs: number): LocalUsageRecord[] {
  const acc = createCursorUsageAccumulator();
  for (const text of texts) acc.addText(text);
  const hits = acc.hits();
  if (hits.length === 0) return [];
  if (hits.every((hit) => hit.timestampMs > 0)) {
    return hits.map((hit) => recordFrom(hit.usage, hit.model, hit.timestampMs));
  }
  const summary = acc.summary();
  if (summary.totalTokens <= 0) return [];
  return [
    {
      timestampMs: fallbackMs,
      costUsd: summary.costUsd ?? 0,
      inputTokens: summary.inputTokens + summary.cacheReadTokens + summary.cacheWriteTokens,
      outputTokens: summary.outputTokens,
      ...(summary.models[0] ? { model: summary.models[0] } : {}),
    },
  ];
}

interface CursorSession {
  sessionId: string;
  path: string;
  mtimeMs: number;
}

function listCursorSessions(projectsDir: string): CursorSession[] {
  let slugs: string[];
  try {
    slugs = readdirSync(projectsDir);
  } catch {
    return [];
  }
  const out: CursorSession[] = [];
  for (const slug of slugs) {
    let ids: string[];
    try {
      ids = readdirSync(join(projectsDir, slug, "agent-transcripts"));
    } catch {
      continue;
    }
    for (const sessionId of ids) {
      if (!isValidAgentSessionId(sessionId)) continue;
      const path = join(projectsDir, slug, "agent-transcripts", sessionId, `${sessionId}.jsonl`);
      try {
        const st = statSync(path);
        if (!st.isFile()) continue;
        out.push({ sessionId, path, mtimeMs: st.mtimeMs });
      } catch {
        /* vanished */
      }
    }
  }
  return out;
}

function subagentTexts(transcript: string): string[] {
  const out: string[] = [];
  try {
    const dir = join(transcript, "..", "subagents");
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const text = readUsageText(join(dir, name));
      if (text) out.push(text);
    }
  } catch {
    /* no subagents */
  }
  return out;
}

async function cursorSessionTexts(session: CursorSession, chatsDir: string): Promise<string[]> {
  const texts: string[] = [];
  const main = readUsageText(session.path);
  if (main) texts.push(main, ...subagentTexts(session.path));
  if (cursorRecords(texts, session.mtimeMs).length > 0) return texts;
  const store = findCursorChatStore(chatsDir, session.sessionId);
  if (!store) return texts;
  return [...texts, ...(await readCursorStoreTexts(store))];
}

function looseStores(
  chatsDir: string,
  known: Set<string>,
): Array<{ path: string; mtimeMs: number }> {
  let buckets: string[];
  try {
    buckets = readdirSync(chatsDir);
  } catch {
    return [];
  }
  const out: Array<{ path: string; mtimeMs: number }> = [];
  for (const bucket of buckets) {
    let ids: string[];
    try {
      ids = readdirSync(join(chatsDir, bucket));
    } catch {
      continue;
    }
    for (const sessionId of ids) {
      if (!isValidAgentSessionId(sessionId) || known.has(sessionId)) continue;
      const path = join(chatsDir, bucket, sessionId, "store.db");
      try {
        const st = statSync(path);
        if (!st.isFile()) continue;
        out.push({ path, mtimeMs: st.mtimeMs });
      } catch {
        /* vanished */
      }
    }
  }
  return out;
}

function stamp(path: string): string {
  try {
    const st = statSync(path);
    return `${path}:${String(st.mtimeMs)}:${String(st.size)}`;
  } catch {
    return path;
  }
}

export async function fetchCodexConversationUsage(
  days: number,
  home = codexHome(),
): Promise<LocalUsageResult> {
  const files = listCodexRollouts(home);
  if (files.length === 0) throw new LocalUsageNotFoundError();
  const signature = files.map((file) => stamp(file.path)).join("|");
  return cachedLocalRead(`codex-conv:${home}:${String(days)}`, signature, async () => {
    const records: LocalUsageRecord[] = [];
    for (const file of files) {
      const text = readUsageText(file.path);
      if (!text) continue;
      records.push(...codexRecords(text, file.mtimeMs));
    }
    if (records.length === 0) throw new LocalUsageNotFoundError();
    return summarizeLocalUsage(records, days);
  });
}

export async function fetchCursorConversationUsage(
  days: number,
  root = join(homedir(), ".cursor"),
): Promise<LocalUsageResult> {
  const projectsDir = join(root, "projects");
  const chatsDir = join(root, "chats");
  const sessions = listCursorSessions(projectsDir);
  const stores = looseStores(chatsDir, new Set(sessions.map((session) => session.sessionId)));
  if (sessions.length === 0 && stores.length === 0) throw new LocalUsageNotFoundError();
  const signature = [
    ...sessions.map((session) => stamp(session.path)),
    ...stores.map((store) => fileSignature(store.path)),
  ].join("|");
  return cachedLocalRead(`cursor-conv:${root}:${String(days)}`, signature, async () => {
    const records: LocalUsageRecord[] = [];
    for (const session of sessions) {
      const texts = await cursorSessionTexts(session, chatsDir);
      records.push(...cursorRecords(texts, session.mtimeMs));
    }
    for (const store of stores) {
      records.push(...cursorRecords(await readCursorStoreTexts(store.path), store.mtimeMs));
    }
    if (records.length === 0) throw new LocalUsageNotFoundError();
    return summarizeLocalUsage(records, days);
  });
}
