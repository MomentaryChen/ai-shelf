import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { isValidAgentSessionId } from "../shared/agent-session-resume.js";
import {
  CodexFullCollector,
  CodexHeadCollector,
  CodexLastAssistantCollector,
  CodexSearchCollector,
  codexSessionIdFromName,
} from "../shared/codex-transcript.js";
import {
  searchTerms,
  sortByUpdated,
  textMatchesTerms,
  type ConversationDetail,
  type ConversationSearchHit,
  type ConversationSearchResult,
  type ConversationSummary,
} from "../shared/conversation-history.js";
import { codexHome } from "../utils/config.js";
import type { ConversationProvider } from "./conversation-history-providers.js";
import { readJsonlLines } from "./jsonl-line-reader.js";

const HEAD_MAX_BYTES = 4 * 1024 * 1024;
const SCAN_CONCURRENCY = 8;

interface FileStamp {
  mtimeMs: number;
  size: number;
}

interface IndexedFile extends FileStamp {
  path: string;
  sessionId: string;
}

interface HeadCacheEntry extends FileStamp {
  title: string;
  startedAt: number | null;
  gitBranch: string | null;
  cwd: string | null;
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return out;
}

const sameStamp = (a: FileStamp | undefined, b: FileStamp) =>
  !!a && a.mtimeMs === b.mtimeMs && a.size === b.size;

async function dirExists(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Codex CLI rollouts under `$CODEX_HOME/sessions`. A pane resumes one with
 * `codex resume <id>` when the saved cwd still exists.
 */
export class CodexConversationProvider implements ConversationProvider {
  readonly id = "codex" as const;
  private readonly heads = new Map<string, HeadCacheEntry>();
  private readonly counts = new Map<string, FileStamp & { count: number }>();
  private index = new Map<string, IndexedFile>();

  constructor(private readonly home: () => string = () => codexHome()) {}

  private async walk(dir: string, depth: number, out: IndexedFile[]): Promise<void> {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    await mapLimit(names, SCAN_CONCURRENCY, async (name) => {
      const path = join(dir, name);
      if (name.endsWith(".jsonl")) {
        const sessionId = codexSessionIdFromName(name);
        if (!sessionId || !isValidAgentSessionId(sessionId)) return;
        try {
          const st = await stat(path);
          if (!st.isFile()) return;
          out.push({ path, sessionId, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          /* vanished */
        }
        return;
      }
      if (depth >= 3) return;
      try {
        const st = await stat(path);
        if (st.isDirectory()) await this.walk(path, depth + 1, out);
      } catch {
        /* not a directory */
      }
    });
  }

  private async scanFiles(): Promise<IndexedFile[]> {
    const found: IndexedFile[] = [];
    await this.walk(join(this.home(), "sessions"), 0, found);
    const index = new Map<string, IndexedFile>();
    for (const file of found) {
      const prev = index.get(file.sessionId);
      if (!prev || file.mtimeMs > prev.mtimeMs) index.set(file.sessionId, file);
    }
    this.index = index;
    return [...index.values()];
  }

  private async readHead(file: IndexedFile): Promise<HeadCacheEntry> {
    const cached = this.heads.get(file.path);
    if (cached && sameStamp(cached, file)) return cached;
    const head = new CodexHeadCollector();
    for await (const line of readJsonlLines(file.path, {
      maxBytes: HEAD_MAX_BYTES,
      shouldStop: () => head.done,
    })) {
      head.add(line);
      if (head.done) break;
    }
    const entry: HeadCacheEntry = {
      mtimeMs: file.mtimeMs,
      size: file.size,
      title: head.title ?? "",
      startedAt: head.startedAt,
      gitBranch: head.gitBranch,
      cwd: head.cwd,
    };
    this.heads.set(file.path, entry);
    return entry;
  }

  private toSummary(
    file: IndexedFile,
    head: HeadCacheEntry,
    resumable: boolean,
  ): ConversationSummary {
    const count = this.counts.get(file.path);
    return {
      provider: "codex",
      tool: "codex",
      sessionId: file.sessionId,
      cwd: head.cwd,
      title: head.title,
      startedAt: head.startedAt,
      updatedAt: file.mtimeMs,
      messageCount: count && sameStamp(count, file) ? count.count : null,
      gitBranch: head.gitBranch,
      sizeBytes: file.size,
      resumable,
      resumeSupported: true,
    };
  }

  private async resumableCwd(cwd: string | null, known: Map<string, boolean>): Promise<boolean> {
    if (!cwd) return false;
    const hit = known.get(cwd);
    if (hit !== undefined) return hit;
    const ok = await dirExists(cwd);
    known.set(cwd, ok);
    return ok;
  }

  async listSessions(): Promise<ConversationSummary[]> {
    const files = await this.scanFiles();
    const live = new Set(files.map((f) => f.path));
    for (const key of this.heads.keys()) if (!live.has(key)) this.heads.delete(key);
    for (const key of this.counts.keys()) if (!live.has(key)) this.counts.delete(key);
    const heads = await mapLimit(files, SCAN_CONCURRENCY, (f) => this.readHead(f));
    const known = new Map<string, boolean>();
    const rows = files.flatMap((file, i) => {
      const head = heads[i];
      return head && (head.title || head.cwd) ? [{ file, head }] : [];
    });
    return sortByUpdated(
      await mapLimit(rows, SCAN_CONCURRENCY, async ({ file, head }) =>
        this.toSummary(file, head, await this.resumableCwd(head.cwd, known)),
      ),
    );
  }

  private async fileFor(sessionId: string): Promise<IndexedFile | null> {
    if (!isValidAgentSessionId(sessionId)) return null;
    let file = this.index.get(sessionId);
    if (!file) {
      await this.scanFiles();
      file = this.index.get(sessionId);
    }
    if (!file) return null;
    try {
      const st = await stat(file.path);
      return { ...file, mtimeMs: st.mtimeMs, size: st.size };
    } catch {
      return null;
    }
  }

  async readSession(
    sessionId: string,
    opts: { maxMessages?: number; maxMessageChars?: number } = {},
  ): Promise<ConversationDetail | null> {
    const file = await this.fileFor(sessionId);
    if (!file) return null;
    const full = new CodexFullCollector({
      maxMessages: opts.maxMessages ?? 400,
      maxMessageChars: opts.maxMessageChars ?? 4000,
    });
    for await (const line of readJsonlLines(file.path)) full.add(line);
    this.counts.set(file.path, {
      mtimeMs: file.mtimeMs,
      size: file.size,
      count: full.messageCount,
    });
    const head = await this.readHead(file);
    if (!head.title && !head.cwd) return null;
    const resumable = await this.resumableCwd(head.cwd, new Map());
    return {
      summary: { ...this.toSummary(file, head, resumable), messageCount: full.messageCount },
      messages: full.messages,
      truncated: full.truncated,
    };
  }

  async readLastAssistant(
    sessionId: string,
    opts: { maxChars?: number } = {},
  ): Promise<{ text: string; truncated: boolean } | null> {
    const file = await this.fileFor(sessionId);
    if (!file) return null;
    const col = new CodexLastAssistantCollector(opts.maxChars ?? 12_000);
    for await (const line of readJsonlLines(file.path)) col.add(line);
    if (!col.found) return { text: "", truncated: false };
    return { text: col.text, truncated: col.truncated };
  }

  async searchSessions(
    query: string,
    opts: { limit: number; shouldStop: () => boolean },
  ): Promise<ConversationSearchResult> {
    const terms = searchTerms(query);
    if (terms.length === 0) return { hits: [], limited: false };
    const summaries = await this.listSessions();
    const hits: ConversationSearchHit[] = [];
    let limited = false;
    for (let i = 0; i < summaries.length; i += SCAN_CONCURRENCY) {
      if (opts.shouldStop()) return { hits, limited, cancelled: true };
      if (hits.length >= opts.limit) {
        limited = true;
        break;
      }
      const batch = summaries.slice(i, i + SCAN_CONCURRENCY);
      const found = await Promise.all(batch.map((s) => this.searchOne(s, terms, opts.shouldStop)));
      for (const hit of found) {
        if (!hit) continue;
        if (hits.length >= opts.limit) {
          limited = true;
          break;
        }
        hits.push(hit);
      }
    }
    if (opts.shouldStop()) return { hits, limited, cancelled: true };
    return { hits, limited };
  }

  private async searchOne(
    summary: ConversationSummary,
    terms: string[],
    shouldStop: () => boolean,
  ): Promise<ConversationSearchHit | null> {
    const file = this.index.get(summary.sessionId);
    if (!file) return null;
    const col = new CodexSearchCollector(terms);
    for await (const line of readJsonlLines(file.path, { shouldStop })) col.add(line);
    if (shouldStop()) return null;
    if (col.snippet !== null) {
      return { summary, snippet: col.snippet, role: col.role, matchCount: col.matchCount };
    }
    const meta = `${summary.title} ${summary.cwd ?? ""} ${summary.gitBranch ?? ""}`;
    if (textMatchesTerms(meta, terms)) {
      return {
        summary,
        snippet: summary.title || basename(summary.cwd ?? ""),
        role: "user",
        matchCount: 0,
      };
    }
    return null;
  }
}
