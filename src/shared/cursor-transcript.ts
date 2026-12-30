/**
 * Cursor agent CLI transcripts
 * (`~/.cursor/projects/<slug>/agent-transcripts/<uuid>/<uuid>.jsonl`).
 *
 * Lines are `{ role, message: { content } }` plus `{ type: "turn_ended" }`.
 * They carry no timestamps, no token totals and no workspace path. The project
 * folder name is a lossy slug of the path; only a single existing directory is
 * trusted when turning it back into a cwd.
 *
 * Subagent files (`subagents/*.jsonl`) are not part of the main conversation.
 * Never log a line or a JSON parse error.
 */
import {
  conversationTitle,
  searchSnippet,
  textMatchesTerms,
  type ConversationMessage,
  type ConversationRole,
} from "./conversation-history.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isCursorSessionId(id: string): boolean {
  return UUID_RE.test(id);
}

/**
 * Cursor's project folder name: every run of non-alphanumeric characters in the
 * absolute path becomes one hyphen, and a leading or trailing hyphen is dropped.
 * `C:\\repo\\ai-shelf` and `/home/me/ai-shelf` both keep the hyphen inside `ai-shelf`.
 */
export function cursorProjectSlug(absPath: string): string {
  let slug = "";
  for (const c of absPath) {
    if (/[A-Za-z0-9]/.test(c)) slug += c;
    else if (slug && !slug.endsWith("-")) slug += "-";
  }
  return slug.replace(/-+$/g, "");
}

export interface CursorSlugResolveOptions {
  platform: "win32" | "posix";
  /** When true, directory names match the slug without regard to case. */
  caseInsensitive: boolean;
}

/**
 * The one existing directory whose slug is `slug`, or null when none or more
 * than one path fits (a hyphen can be a separator or part of a folder name).
 * `listSubdirs` returns directory names directly inside `dir`.
 */
export function resolveCursorProjectSlug(
  slug: string,
  listSubdirs: (dir: string) => readonly string[],
  opts: CursorSlugResolveOptions,
): string | null {
  let root: string;
  let rest = slug;
  const sep = opts.platform === "win32" ? "\\" : "/";
  if (opts.platform === "win32") {
    const [, drive, afterDrive] = /^([A-Za-z])-(.*)$/.exec(slug) ?? [];
    if (drive === undefined || afterDrive === undefined) return null;
    root = `${drive.toUpperCase()}:\\`;
    rest = afterDrive;
  } else {
    root = "/";
  }
  const found = collectSlugPaths(root, rest, listSubdirs, sep, opts.caseInsensitive);
  return found.length === 1 ? (found[0] ?? null) : null;
}

function joinPath(dir: string, name: string, sep: string): string {
  if (dir.endsWith(sep)) return dir + name;
  return dir + sep + name;
}

function nameMatch(
  rest: string,
  name: string,
  caseInsensitive: boolean,
): "exact" | "prefix" | null {
  const r = caseInsensitive ? rest.toLowerCase() : rest;
  const n = caseInsensitive ? name.toLowerCase() : name;
  if (r === n) return "exact";
  if (r.startsWith(`${n}-`)) return "prefix";
  return null;
}

function collectSlugPaths(
  dir: string,
  rest: string,
  listSubdirs: (dir: string) => readonly string[],
  sep: string,
  caseInsensitive: boolean,
): string[] {
  if (!rest) return [];
  const out: string[] = [];
  for (const name of listSubdirs(dir)) {
    if (!name || name === "." || name === "..") continue;
    const how = nameMatch(rest, name, caseInsensitive);
    if (how === "exact") out.push(joinPath(dir, name, sep));
    else if (how === "prefix") {
      out.push(
        ...collectSlugPaths(
          joinPath(dir, name, sep),
          rest.slice(name.length + 1),
          listSubdirs,
          sep,
          caseInsensitive,
        ),
      );
    }
  }
  return out;
}

export type CursorLineInfo =
  | { kind: "message"; role: ConversationRole; text: string; isPrompt: boolean }
  | { kind: "skip" };

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function blocksText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as { type?: unknown; text?: unknown };
    if (b.type === "text" && typeof b.text === "string") {
      const text = b.text.trim();
      if (text && text !== "[REDACTED]") parts.push(text);
    }
  }
  return parts.join("\n\n").trim();
}

const INJECTED_PREFIXES = [
  "<user_info>",
  "<system_reminder>",
  "<attached_files>",
  "<image_files>",
  "<uploaded_documents>",
  "<task-notification>",
];

/** The typed prompt inside a user turn, or null for harness text. */
export function cursorUserPrompt(raw: string): string | null {
  const tagged = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/.exec(raw);
  const text = (tagged?.[1] ?? raw).trim();
  if (!text) return null;
  if (text.includes("<task-notification>")) return null;
  if (INJECTED_PREFIXES.some((p) => text.startsWith(p))) return null;
  if (!tagged && text.startsWith("<")) return null;
  return text;
}

/** Parse one agent-transcript line. Malformed lines return null. */
export function parseCursorLine(line: string): CursorLineInfo | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let rec: unknown;
  try {
    rec = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const row = asRecord(rec);
  if (!row) return null;
  if (row.type === "turn_ended") return { kind: "skip" };
  const role = row.role === "user" || row.role === "assistant" ? row.role : null;
  if (!role) return { kind: "skip" };
  const message = asRecord(row.message);
  const raw = blocksText(message?.content ?? row.content);
  if (!raw) return { kind: "skip" };
  if (role === "user") {
    const prompt = cursorUserPrompt(raw);
    return prompt ? { kind: "message", role, text: prompt, isPrompt: true } : { kind: "skip" };
  }
  return { kind: "message", role, text: raw, isPrompt: false };
}

/** List-row title. Stops once the first real prompt is known. */
export class CursorHeadCollector {
  title: string | null = null;

  get done(): boolean {
    return this.title !== null;
  }

  add(line: string): void {
    if (this.title !== null) return;
    const info = parseCursorLine(line);
    if (!info || info.kind !== "message" || !info.isPrompt) return;
    const title = conversationTitle(info.text);
    if (title) this.title = title;
  }
}

export interface CursorFullCollectorOptions {
  maxMessages?: number;
  maxMessageChars?: number;
}

export class CursorFullCollector {
  readonly messages: ConversationMessage[] = [];
  messageCount = 0;
  truncated = false;
  private readonly maxMessages: number;
  private readonly maxChars: number;

  constructor(opts: CursorFullCollectorOptions = {}) {
    this.maxMessages = opts.maxMessages ?? Number.POSITIVE_INFINITY;
    this.maxChars = opts.maxMessageChars ?? Number.POSITIVE_INFINITY;
  }

  add(line: string): void {
    const info = parseCursorLine(line);
    if (!info || info.kind !== "message") return;
    this.messageCount += 1;
    if (this.messages.length >= this.maxMessages) {
      this.truncated = true;
      return;
    }
    const text =
      info.text.length > this.maxChars ? `${info.text.slice(0, this.maxChars)}…` : info.text;
    if (text.length < info.text.length) this.truncated = true;
    this.messages.push({ role: info.role, text, timestamp: null });
  }
}

/** The last non-empty assistant reply in an agent transcript. */
export class CursorLastAssistantCollector {
  text = "";
  truncated = false;
  found = false;

  constructor(private readonly maxChars: number) {}

  add(line: string): void {
    const info = parseCursorLine(line);
    if (!info || info.kind !== "message" || info.role !== "assistant") return;
    const raw = info.text.trim();
    if (!raw) return;
    this.found = true;
    if (raw.length > this.maxChars) {
      this.text = raw.slice(0, this.maxChars);
      this.truncated = true;
    } else {
      this.text = raw;
      this.truncated = false;
    }
  }
}

export class CursorSearchCollector {
  matchCount = 0;
  snippet: string | null = null;
  role: ConversationRole = "user";
  private readonly rawPrefilter: boolean;

  constructor(private readonly terms: readonly string[]) {
    // eslint-disable-next-line no-control-regex
    this.rawPrefilter = terms.every((t) => !/["\\\u0000-\u001f]/.test(t));
  }

  add(line: string): void {
    if (this.rawPrefilter && !textMatchesTerms(line, this.terms)) return;
    const info = parseCursorLine(line);
    if (!info || info.kind !== "message") return;
    if (!textMatchesTerms(info.text, this.terms)) return;
    this.matchCount += 1;
    if (this.snippet === null) {
      this.snippet = searchSnippet(info.text, this.terms[0] ?? "");
      this.role = info.role;
    }
  }
}
