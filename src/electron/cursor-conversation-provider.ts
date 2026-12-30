import { readdirSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { isValidAgentSessionId } from "../shared/agent-session-resume.js";
import {
  CursorFullCollector,
  CursorHeadCollector,
  CursorLastAssistantCollector,
  CursorSearchCollector,
  isCursorSessionId,
  resolveCursorProjectSlug,
} from "../shared/cursor-transcript.js";
import {
  searchTerms,
  sortByUpdated,
  textMatchesTerms,
  type ConversationDetail,
  type ConversationSearchHit,
  type ConversationSearchResult,
  type ConversationSummary,
} from "../shared/conversation-history.js";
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
  /** `~/.cursor/projects/<slug>` folder name. */
  slug: string;
}

interface HeadCacheEntry extends FileStamp {
  title: string;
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
 * Cursor agent CLI transcripts. The IDE's `state.vscdb` is a different store
 * and is not read. Resume launches `agent --resume <id>` (the CLI, not the IDE).
 */
export class CursorConversationProvider implements ConversationProvider {
  readonly id = "cursor" as const;
  private readonly heads = new Map<string, HeadCacheEntry>();
  private readonly counts = new Map<string, FileStamp & { count: number }>();
  private readonly slugCwd = new Map<string, string | null>();
  private readonly dirNames = new Map<string, string[]>();
  private index = new Map<string, IndexedFile>();

  constructor(
    private readonly projectsDir: () => string = () => join(homedir(), ".cursor", "projects"),
  ) {}

  private listSubdirs(dir: string): string[] {
    const hit = this.dirNames.get(dir);
    if (hit) return hit;
    let names: string[] = [];
    try {
      names = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      names = [];
    }
    this.dirNames.set(dir, names);
    return names;
  }

  private cwdForSlug(slug: string): string | null {
    const hit = this.slugCwd.get(slug);
    if (hit !== undefined) return hit;
    const cwd = resolveCursorProjectSlug(slug, (dir) => this.listSubdirs(dir), {
      platform: process.platform === "win32" ? "win32" : "posix",
      caseInsensitive: process.platform === "win32" || process.platform === "darwin",
    });
    this.slugCwd.set(slug, cwd);
    return cwd;
  }

  private async scanFiles(): Promise<IndexedFile[]> {
    const root = this.projectsDir();
    let projects: string[];
    try {
      projects = await readdir(root);
    } catch {
      this.index = new Map();
      return [];
    }
    const perProject = await mapLimit(projects, SCAN_CONCURRENCY, async (slug) => {
      const transcripts = join(root, slug, "agent-transcripts");
      let ids: string[];
      try {
        ids = await readdir(transcripts);
      } catch {
        return [];
      }
      const files: IndexedFile[] = [];
      for (const id of ids) {
        if (!isCursorSessionId(id) || !isValidAgentSessionId(id)) continue;
        const path = join(transcripts, id, `${id}.jsonl`);
        try {
          const st = await stat(path);
          if (!st.isFile()) continue;
          files.push({
            path,
            sessionId: id.toLowerCase(),
            slug,
            mtimeMs: st.mtimeMs,
            size: st.size,
          });
        } catch {
          /* not the main transcript */
        }
      }
      return files;
    });
    const index = new Map<string, IndexedFile>();
    for (const file of perProject.flat()) {
      const prev = index.get(file.sessionId);
      if (!prev || file.mtimeMs > prev.mtimeMs) index.set(file.sessionId, file);
    }
    this.index = index;
    return [...index.values()];
  }

  private async readHead(file: IndexedFile): Promise<HeadCacheEntry> {
    const cached = this.heads.get(file.path);
    if (cached && sameStamp(cached, file)) return cached;
    const head = new CursorHeadCollector();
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
    const cwd = this.cwdForSlug(file.slug);
    return {
      provider: "cursor",
      tool: "agent",
      sessionId: file.sessionId,
      cwd,
      title: head.title,
      startedAt: null,
      updatedAt: file.mtimeMs,
      messageCount: count && sameStamp(count, file) ? count.count : null,
      gitBranch: null,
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

  async listSessions(opts: { refresh?: boolean } = {}): Promise<ConversationSummary[]> {
    if (opts.refresh) {
      this.slugCwd.clear();
      this.dirNames.clear();
    }
    const files = await this.scanFiles();
    const live = new Set(files.map((f) => f.path));
    for (const key of this.heads.keys()) if (!live.has(key)) this.heads.delete(key);
    for (const key of this.counts.keys()) if (!live.has(key)) this.counts.delete(key);
    const heads = await mapLimit(files, SCAN_CONCURRENCY, (f) => this.readHead(f));
    const known = new Map<string, boolean>();
    const rows = files.flatMap((file, i) => {
      const head = heads[i];
      return head && (head.title || this.cwdForSlug(file.slug)) ? [{ file, head }] : [];
    });
    return sortByUpdated(
      await mapLimit(rows, SCAN_CONCURRENCY, async ({ file, head }) =>
        this.toSummary(file, head, await this.resumableCwd(this.cwdForSlug(file.slug), known)),
      ),
    );
  }

  private async fileFor(sessionId: string): Promise<IndexedFile | null> {
    if (!isValidAgentSessionId(sessionId)) return null;
    let file = this.index.get(sessionId.toLowerCase());
    if (!file) {
      await this.scanFiles();
      file = this.index.get(sessionId.toLowerCase());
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
    const full = new CursorFullCollector({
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
    if (!head.title && !this.cwdForSlug(file.slug)) return null;
    const resumable = await this.resumableCwd(this.cwdForSlug(file.slug), new Map());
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
    const col = new CursorLastAssistantCollector(opts.maxChars ?? 12_000);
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
    const col = new CursorSearchCollector(terms);
    for await (const line of readJsonlLines(file.path, { shouldStop })) col.add(line);
    if (shouldStop()) return null;
    if (col.snippet !== null) {
      return { summary, snippet: col.snippet, role: col.role, matchCount: col.matchCount };
    }
    const meta = `${summary.title} ${summary.cwd ?? ""}`;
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
