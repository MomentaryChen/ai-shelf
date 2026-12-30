/**
 * Cost-page usage from local Codex and Cursor conversations.
 * Used when the tool has no supplier credentials, or the supplier request fails.
 * Dollars are list-price estimates, the same source as the pane status bar.
 *
 * This runs on the Electron main process over every conversation the user has
 * kept, so files are read in small steps, files last written before the window
 * are left out, and parsed records are kept until their file changes.
 */
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { listCodexRolloutFiles } from "../../electron/agent-session.js";
import { isValidAgentSessionId } from "../../shared/agent-session-resume.js";
import { codexHome } from "../../utils/config.js";
import { createCodexUsageAccumulator, type CodexUsageAccumulator } from "../codex-session-usage.js";
import { scanCursorStoreTexts } from "../cursor-chat-store.js";
import {
  createCursorUsageAccumulator,
  type CursorUsageAccumulator,
} from "../cursor-session-usage.js";
import { listedMessageCostUsd, type TokenCounts } from "../listed-model-price.js";
import {
  LocalRecordCache,
  type LocalRecordRead,
  type LocalRecordSource,
} from "../local-record-cache.js";
import { LocalUsageNotFoundError } from "../local-sqlite.js";
import { createPauser } from "../pause.js";
import { streamTranscript } from "../transcript-stream.js";
import {
  createLocalUsageSummary,
  windowStartMs,
  type LocalUsageRecord,
  type LocalUsageResult,
} from "./local-usage.js";

/**
 * An event is written no later than its file's mtime, so an old file cannot hold
 * a recent event. The day of slack covers clock changes and coarse file times.
 */
const MTIME_MARGIN_MS = 86_400_000;
/** Per tool. About 15 MB when full. */
const MAX_CACHED_RECORDS = 100_000;
const STAT_BATCH = 32;

const codexCache = new LocalRecordCache(MAX_CACHED_RECORDS);
const cursorCache = new LocalRecordCache(MAX_CACHED_RECORDS);

function recordFrom(usage: TokenCounts, model: string, timestampMs: number): LocalUsageRecord {
  return {
    timestampMs,
    costUsd: listedMessageCostUsd(model, usage) ?? 0,
    inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
    ...(model ? { model } : {}),
  };
}

function codexRecords(acc: CodexUsageAccumulator, fallbackMs: number): LocalUsageRecord[] {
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

function cursorRecords(acc: CursorUsageAccumulator, fallbackMs: number): LocalUsageRecord[] {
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

interface FileStamp {
  path: string;
  mtimeMs: number;
  size: number;
}

async function stampFile(path: string): Promise<FileStamp | null> {
  try {
    const st = await stat(path);
    return st.isFile() ? { path, mtimeMs: st.mtimeMs, size: st.size } : null;
  } catch {
    return null;
  }
}

function signatureOf(files: readonly FileStamp[]): string {
  return files.map((file) => `${file.path}:${String(file.mtimeMs)}:${String(file.size)}`).join("|");
}

function newestOf(files: readonly FileStamp[]): number {
  return Math.max(...files.map((file) => file.mtimeMs));
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

/** `fn` over `items` a batch at a time. Keeps the order and drops nulls. */
async function mapBatched<T, R>(
  items: readonly T[],
  fn: (item: T) => Promise<R | null>,
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += STAT_BATCH) {
    for (const item of await Promise.all(items.slice(i, i + STAT_BATCH).map(fn))) {
      if (item !== null) out.push(item);
    }
  }
  return out;
}

async function readCodexRollout(path: string, mtimeMs: number): Promise<LocalRecordRead> {
  const acc = createCodexUsageAccumulator();
  try {
    await streamTranscript(path, (text) => {
      acc.addText(text);
    });
  } catch {
    return { records: [], complete: false };
  }
  return { records: codexRecords(acc, mtimeMs), complete: true };
}

async function codexSources(home: string): Promise<LocalRecordSource[]> {
  const files = await listCodexRolloutFiles(home);
  return files.map((file) => ({
    key: file.path,
    signature: signatureOf([file]),
    newestMs: file.mtimeMs,
    read: () => readCodexRollout(file.path, file.mtimeMs),
  }));
}

interface CursorStore {
  sessionId: string;
  db: FileStamp;
  /** The database and its WAL: a write may touch only the WAL. */
  files: FileStamp[];
}

async function listCursorStores(chatsDir: string): Promise<CursorStore[]> {
  const out: CursorStore[] = [];
  for (const bucket of await namesIn(chatsDir)) {
    const ids = (await namesIn(join(chatsDir, bucket))).filter(isValidAgentSessionId);
    out.push(
      ...(await mapBatched(ids, async (sessionId) => {
        const path = join(chatsDir, bucket, sessionId, "store.db");
        const [db, wal] = await Promise.all([stampFile(path), stampFile(`${path}-wal`)]);
        return db && { sessionId, db, files: wal ? [db, wal] : [db] };
      })),
    );
  }
  return out;
}

interface CursorSession {
  sessionId: string;
  main: FileStamp;
  subagents: FileStamp[];
}

async function listCursorSessions(projectsDir: string): Promise<CursorSession[]> {
  const out: CursorSession[] = [];
  for (const slug of await namesIn(projectsDir)) {
    const transcripts = join(projectsDir, slug, "agent-transcripts");
    const ids = (await namesIn(transcripts)).filter(isValidAgentSessionId);
    out.push(
      ...(await mapBatched(ids, async (sessionId) => {
        const main = await stampFile(join(transcripts, sessionId, `${sessionId}.jsonl`));
        if (!main) return null;
        const dir = join(transcripts, sessionId, "subagents");
        const names = (await namesIn(dir)).filter((name) => name.endsWith(".jsonl"));
        const subagents = await mapBatched(names, (name) => stampFile(join(dir, name)));
        return { sessionId, main, subagents };
      })),
    );
  }
  return out;
}

async function readCursorStore(path: string, fallbackMs: number): Promise<LocalRecordRead> {
  const acc = createCursorUsageAccumulator();
  try {
    await scanCursorStoreTexts(path, (text) => {
      acc.addText(text);
    });
  } catch {
    return { records: [], complete: false };
  }
  return { records: cursorRecords(acc, fallbackMs), complete: true };
}

/** The transcript and its subagents, or the chat store when those carry no usage. */
async function readCursorSession(
  session: CursorSession,
  store: CursorStore | undefined,
): Promise<LocalRecordRead> {
  const acc = createCursorUsageAccumulator();
  let unreadable = 0;
  const add = async (path: string): Promise<boolean> => {
    try {
      return await streamTranscript(path, (text) => {
        acc.addText(text);
      });
    } catch {
      unreadable += 1;
      return false;
    }
  };
  if (await add(session.main.path)) {
    for (const file of session.subagents) await add(file.path);
  }
  const records = cursorRecords(acc, session.main.mtimeMs);
  if (records.length > 0 || !store) return { records, complete: unreadable === 0 };
  const stored = await readCursorStore(store.db.path, session.main.mtimeMs);
  return { records: stored.records, complete: unreadable === 0 && stored.complete };
}

async function cursorSources(root: string): Promise<LocalRecordSource[]> {
  const sessions = await listCursorSessions(join(root, "projects"));
  const stores = await listCursorStores(join(root, "chats"));
  const storeById = new Map<string, CursorStore>();
  for (const store of stores) {
    if (!storeById.has(store.sessionId)) storeById.set(store.sessionId, store);
  }
  const known = new Set(sessions.map((session) => session.sessionId));
  return [
    ...sessions.map((session): LocalRecordSource => {
      const store = storeById.get(session.sessionId);
      const files = [session.main, ...session.subagents, ...(store?.files ?? [])];
      return {
        key: session.main.path,
        signature: signatureOf(files),
        newestMs: newestOf(files),
        read: () => readCursorSession(session, store),
      };
    }),
    ...stores
      .filter((store) => !known.has(store.sessionId))
      .map(
        (store): LocalRecordSource => ({
          key: store.db.path,
          signature: signatureOf(store.files),
          newestMs: newestOf(store.files),
          read: () => readCursorStore(store.db.path, store.db.mtimeMs),
        }),
      ),
  ];
}

async function summarizeSources(
  sources: readonly LocalRecordSource[],
  days: number,
  cache: LocalRecordCache,
): Promise<LocalUsageResult> {
  const nowMs = Date.now();
  const cutoffMs = windowStartMs(days, nowMs) - MTIME_MARGIN_MS;
  const summary = createLocalUsageSummary(days, nowMs);
  const scan = cache.beginScan(sources);
  const pause = createPauser();
  const older: LocalRecordSource[] = [];
  let found = false;
  for (const source of sources) {
    if (source.newestMs < cutoffMs) {
      older.push(source);
      continue;
    }
    const records = await cache.get(source, scan);
    if (records.length > 0) found = true;
    summary.add(records);
    await pause();
  }
  // Usage only before the window is an empty period. No usage at all means there
  // is no local data to show. Tell them apart by the newest older file with any.
  older.sort((a, b) => b.newestMs - a.newestMs);
  for (const source of older) {
    if (found) break;
    found = (await cache.get(source, scan)).length > 0;
    await pause();
  }
  if (!found) throw new LocalUsageNotFoundError();
  return summary.result();
}

const running = new Map<string, Promise<LocalUsageResult>>();

/** Requests for the same data while a scan is running get that scan's result. */
function shareRunning(
  key: string,
  start: () => Promise<LocalUsageResult>,
): Promise<LocalUsageResult> {
  const current = running.get(key);
  if (current) return current;
  const started = start().finally(() => {
    running.delete(key);
  });
  running.set(key, started);
  return started;
}

export function fetchCodexConversationUsage(
  days: number,
  home = codexHome(),
): Promise<LocalUsageResult> {
  return shareRunning(`codex:${home}:${String(days)}`, async () =>
    summarizeSources(await codexSources(home), days, codexCache),
  );
}

export function fetchCursorConversationUsage(
  days: number,
  root = join(homedir(), ".cursor"),
): Promise<LocalUsageResult> {
  return shareRunning(`cursor:${root}:${String(days)}`, async () =>
    summarizeSources(await cursorSources(root), days, cursorCache),
  );
}
