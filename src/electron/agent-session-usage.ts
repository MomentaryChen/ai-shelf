import { existsSync } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { AgentSessionUsage } from "../shared/agent-session-usage.js";
import { findClaudeTranscript, listCodexRollouts } from "./agent-session.js";
import {
  cursorTranscriptPath,
  findCursorChatStore,
  readCursorStoreTexts,
} from "../usage/cursor-chat-store.js";
import { fileSignature } from "../usage/local-sqlite.js";
import {
  completeLinesLength,
  createClaudeUsageAccumulator,
} from "../usage/claude-session-usage.js";
import { createCodexUsageAccumulator } from "../usage/codex-session-usage.js";
import { createCursorUsageAccumulator } from "../usage/cursor-session-usage.js";

/**
 * Live token / cost totals per terminal pane, read from the agent's own
 * conversation record.
 *
 * pty-spawn records which conversation a PTY runs only when it pinned a
 * session id. SSH and WSL panes are not tracked: their transcripts are on
 * the other machine. A pane with no pinned id stays blank.
 *
 * Claude, Codex, and Cursor (`agent` / `cursor-agent`) each have a reader.
 * Another tool joins by adding a reader once it has a reliable session id.
 */

export interface TrackedAgentSession {
  tool: string;
  agentSessionId: string;
  /**
   * Where that tool keeps conversations.
   * Claude: config dir. Codex: `$CODEX_HOME`. Cursor: `~/.cursor/projects`.
   */
  configDir: string;
  /** Spawn-time working dir (the transcript folder is derived from it). */
  cwd: string;
}

interface FileCursor {
  offset: number;
}

type UsageAccumulator = {
  addText(text: string): void;
  summary(): AgentSessionUsage;
};

interface ReaderState {
  files: Map<string, FileCursor>;
  acc: UsageAccumulator;
  /** Cursor chat-store signature. Unset until the first look. */
  storeSig?: string;
  storeSummary: AgentSessionUsage | null;
}

interface TrackedEntry extends TrackedAgentSession {
  state: ReaderState | null;
  inflight: Promise<AgentSessionUsage | null> | null;
}

const TRACKED = new Map<string, TrackedEntry>();

const READ_CHUNK_BYTES = 4 * 1024 * 1024;
/** A partial line longer than this is dropped (its remainder then fails to parse and is skipped). */
const MAX_LINE_BYTES = 32 * 1024 * 1024;

const USAGE_READERS: Partial<
  Record<string, (entry: TrackedEntry) => Promise<AgentSessionUsage | null>>
> = {
  claude: readClaudeUsage,
  codex: readCodexUsage,
  agent: readCursorUsage,
  "cursor-agent": readCursorUsage,
};

export function agentSessionUsageSupported(tool: string): boolean {
  return Object.prototype.hasOwnProperty.call(USAGE_READERS, tool);
}

/**
 * The status bar reads a local transcript. SSH and WSL keep theirs on the
 * other host, and a pane that never pinned a conversation has nothing to read.
 */
export function shouldTrackPaneUsage(input: {
  tool: string;
  agentSessionId?: string;
  remote: boolean;
  wsl: boolean;
}): boolean {
  return (
    !!input.agentSessionId && !input.remote && !input.wsl && agentSessionUsageSupported(input.tool)
  );
}

export function trackAgentSessionUsage(ptySessionId: string, info: TrackedAgentSession): void {
  TRACKED.set(ptySessionId, { ...info, state: null, inflight: null });
}

export function forgetAgentSessionUsage(ptySessionId: string): void {
  TRACKED.delete(ptySessionId);
}

/**
 * Read lines appended to `path` since `from`. Returns the new offset, or -1 when
 * the file shrank (rewritten) and the caller should start over.
 */
async function readAppended(
  path: string,
  from: number,
  onText: (text: string) => void,
): Promise<number> {
  const fh = await open(path, "r");
  try {
    const size = (await fh.stat()).size;
    if (size < from) return -1;
    let pos = from;
    let carry: Buffer | null = null;
    while (pos < size) {
      const len = Math.min(READ_CHUNK_BYTES, size - pos);
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, pos);
      if (bytesRead <= 0) break;
      pos += bytesRead;
      const data: Buffer = carry
        ? Buffer.concat([carry, buf.subarray(0, bytesRead)])
        : buf.subarray(0, bytesRead);
      const end = completeLinesLength(data);
      if (end > 0) onText(data.toString("utf8", 0, end));
      carry = end < data.length ? data.subarray(end) : null;
      if (carry && carry.length > MAX_LINE_BYTES) carry = null;
    }
    return pos - (carry?.length ?? 0);
  } finally {
    await fh.close();
  }
}

async function jsonlIn(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir);
    return names.filter((n) => n.endsWith(".jsonl")).map((n) => join(dir, n));
  } catch {
    return [];
  }
}

/** Claude: `<project>/<sessionId>/subagents/*.jsonl` beside `<sessionId>.jsonl`. */
function claudeSubagents(transcript: string): Promise<string[]> {
  return jsonlIn(join(dirname(transcript), basename(transcript, ".jsonl"), "subagents"));
}

/** Cursor: `<sessionId>/subagents/*.jsonl` beside `<sessionId>/<sessionId>.jsonl`. */
function cursorSubagents(transcript: string): Promise<string[]> {
  return jsonlIn(join(dirname(transcript), "subagents"));
}

function freshState(acc: UsageAccumulator): ReaderState {
  return { files: new Map(), acc, storeSummary: null };
}

async function readTranscriptFiles(
  entry: TrackedEntry,
  paths: string[],
  fresh: () => ReaderState,
): Promise<boolean> {
  let state = entry.state;
  if (!state) {
    state = fresh();
    entry.state = state;
  }
  let reset = false;
  for (const path of paths) {
    const cursor = state.files.get(path) ?? { offset: 0 };
    state.files.set(path, cursor);
    let next: number;
    try {
      next = await readAppended(path, cursor.offset, (text) => {
        state!.acc.addText(text);
      });
    } catch {
      if (path === paths[0]) {
        entry.state = null;
        return false;
      }
      continue;
    }
    if (next < 0) {
      entry.state = fresh();
      reset = true;
      break;
    }
    cursor.offset = next;
  }
  if (reset) return readTranscriptFiles(entry, paths, fresh);
  return true;
}

async function readClaudeUsage(entry: TrackedEntry): Promise<AgentSessionUsage | null> {
  const transcript = findClaudeTranscript(entry.configDir, entry.cwd, entry.agentSessionId);
  if (!transcript) {
    if (!entry.state) return null;
    entry.state = null;
    return null;
  }
  const ok = await readTranscriptFiles(
    entry,
    [transcript, ...(await claudeSubagents(transcript))],
    () => freshState(createClaudeUsageAccumulator()),
  );
  if (!ok || !entry.state) return null;
  const summary = entry.state.acc.summary();
  return summary.messages > 0 ? summary : null;
}

function codexRollout(entry: TrackedEntry): string | null {
  const want = entry.agentSessionId.toLowerCase();
  let best: { path: string; mtimeMs: number } | null = null;
  for (const file of listCodexRollouts(entry.configDir)) {
    if (file.id !== want) continue;
    if (!best || file.mtimeMs >= best.mtimeMs) best = file;
  }
  return best?.path ?? null;
}

async function readCodexUsage(entry: TrackedEntry): Promise<AgentSessionUsage | null> {
  const transcript = codexRollout(entry);
  if (!transcript) {
    entry.state = null;
    return null;
  }
  const ok = await readTranscriptFiles(entry, [transcript], () =>
    freshState(createCodexUsageAccumulator()),
  );
  if (!ok || !entry.state) return null;
  const summary = entry.state.acc.summary();
  return summary.messages > 0 ? summary : null;
}

async function refreshCursorStore(entry: TrackedEntry, state: ReaderState): Promise<void> {
  const chatsDir = join(dirname(entry.configDir), "chats");
  const store = findCursorChatStore(chatsDir, entry.agentSessionId);
  if (!store) {
    state.storeSig = "";
    state.storeSummary = null;
    return;
  }
  const sig = fileSignature(store);
  if (sig === state.storeSig) return;
  state.storeSig = sig;
  const acc = createCursorUsageAccumulator();
  for (const text of await readCursorStoreTexts(store)) acc.addText(text);
  const summary = acc.summary();
  state.storeSummary = summary.messages > 0 ? summary : null;
}

async function readCursorUsage(entry: TrackedEntry): Promise<AgentSessionUsage | null> {
  const transcript = cursorTranscriptPath(entry.configDir, entry.cwd, entry.agentSessionId);
  const paths =
    transcript && existsSync(transcript)
      ? [transcript, ...(await cursorSubagents(transcript))]
      : [];
  if (paths.length === 0 && !entry.state) {
    const state = freshState(createCursorUsageAccumulator());
    entry.state = state;
    await refreshCursorStore(entry, state);
    return state.storeSummary;
  }
  if (paths.length > 0) {
    const ok = await readTranscriptFiles(entry, paths, () =>
      freshState(createCursorUsageAccumulator()),
    );
    if (!ok || !entry.state) return null;
  }
  const state = entry.state;
  if (!state) return null;
  await refreshCursorStore(entry, state);
  const transcriptSummary = state.acc.summary();
  if (transcriptSummary.messages > 0) return transcriptSummary;
  return state.storeSummary;
}

/** Usage for the agent conversation running in a PTY, or null when unknown / unreadable. */
export async function readAgentSessionUsage(
  ptySessionId: string,
): Promise<AgentSessionUsage | null> {
  const entry = TRACKED.get(ptySessionId);
  if (!entry) return null;
  const reader = agentSessionUsageSupported(entry.tool) ? USAGE_READERS[entry.tool] : undefined;
  if (!reader) return null;
  // Concurrent polls (e.g. the pane shown in a view window too) share one read.
  if (!entry.inflight) {
    entry.inflight = reader(entry)
      .catch(() => null)
      .finally(() => {
        entry.inflight = null;
      });
  }
  return entry.inflight;
}
