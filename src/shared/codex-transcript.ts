/**
 * Codex CLI rollout lines (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*-<uuid>.jsonl`).
 *
 * The rollout format is not a stable API. This accepts the shapes Codex has written:
 * `session_meta` (payload is the meta, or `{ meta, git }`), `response_item` messages,
 * and `event_msg` user/agent messages. A response and the matching event often repeat
 * the same text; collectors keep the first copy.
 *
 * Never log a line or a JSON parse error (Node embeds a snippet of the input).
 */
import {
  conversationTitle,
  searchSnippet,
  textMatchesTerms,
  type ConversationMessage,
  type ConversationRole,
} from "./conversation-history.js";

export type CodexLineInfo =
  | {
      kind: "meta";
      cwd: string | null;
      gitBranch: string | null;
      timestamp: number | null;
    }
  | {
      kind: "message";
      role: ConversationRole;
      text: string;
      timestamp: number | null;
    }
  | { kind: "skip" };

const UUID_IN_NAME = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

/** Session id from a rollout file name, or null when the name has no UUID. */
export function codexSessionIdFromName(name: string): string | null {
  const id = UUID_IN_NAME.exec(name)?.[1];
  return id ? id.toLowerCase() : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v : null;
}

function parseTimestamp(v: unknown): number | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const ms = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as { type?: unknown; text?: unknown };
    if (b.type === "input_text" || b.type === "output_text" || b.type === "text") {
      if (typeof b.text === "string" && b.text.trim()) parts.push(b.text.trim());
    }
  }
  return parts.join("\n\n").trim();
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Parse one rollout line. Malformed lines return null. */
export function parseCodexLine(line: string): CodexLineInfo | null {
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
  const timestamp = parseTimestamp(row.timestamp);
  const payload = asRecord(row.payload) ?? row;
  const type = row.type;

  if (type === "session_meta") {
    const meta = asRecord(payload.meta) ?? payload;
    const git = asRecord(payload.git);
    return {
      kind: "meta",
      cwd: str(meta.cwd),
      gitBranch: str(git?.branch),
      timestamp: parseTimestamp(meta.timestamp) ?? timestamp,
    };
  }

  if (type === "response_item") {
    const itemType = payload.type;
    if (itemType === "agent_message") {
      const text = str(payload.message) ?? textFromContent(payload.content);
      return text ? { kind: "message", role: "assistant", text, timestamp } : { kind: "skip" };
    }
    if (itemType !== "message") return { kind: "skip" };
    const role = payload.role === "user" || payload.role === "assistant" ? payload.role : null;
    if (!role) return { kind: "skip" };
    const text = textFromContent(payload.content) || (str(payload.content) ?? "");
    return text ? { kind: "message", role, text, timestamp } : { kind: "skip" };
  }

  if (type === "event_msg") {
    const event = payload.type;
    const role: ConversationRole | null =
      event === "user_message" ? "user" : event === "agent_message" ? "assistant" : null;
    if (!role) return { kind: "skip" };
    const text = str(payload.message) ?? str(payload.text);
    return text ? { kind: "message", role, text: text.trim(), timestamp } : { kind: "skip" };
  }

  return { kind: "skip" };
}

function messageKey(role: ConversationRole, text: string): string {
  return `${role}\0${text}`;
}

/** List-row metadata. Feed lines until `done`. */
export class CodexHeadCollector {
  title: string | null = null;
  startedAt: number | null = null;
  gitBranch: string | null = null;
  cwd: string | null = null;
  private readonly seen = new Set<string>();

  get done(): boolean {
    return this.title !== null && this.cwd !== null;
  }

  add(line: string): void {
    const info = parseCodexLine(line);
    if (!info || info.kind === "skip") return;
    if (this.startedAt === null && info.timestamp !== null) this.startedAt = info.timestamp;
    if (info.kind === "meta") {
      if (info.cwd && !this.cwd) this.cwd = info.cwd;
      if (info.gitBranch && !this.gitBranch) this.gitBranch = info.gitBranch;
      return;
    }
    const key = messageKey(info.role, info.text);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (info.role === "user" && this.title === null) {
      const title = conversationTitle(info.text);
      if (title) this.title = title;
    }
  }
}

export interface CodexFullCollectorOptions {
  maxMessages?: number;
  maxMessageChars?: number;
}

/** Visible user and assistant messages, duplicates removed. */
export class CodexFullCollector {
  readonly messages: ConversationMessage[] = [];
  messageCount = 0;
  truncated = false;
  private readonly seen = new Set<string>();
  private readonly maxMessages: number;
  private readonly maxChars: number;

  constructor(opts: CodexFullCollectorOptions = {}) {
    this.maxMessages = opts.maxMessages ?? Number.POSITIVE_INFINITY;
    this.maxChars = opts.maxMessageChars ?? Number.POSITIVE_INFINITY;
  }

  add(line: string): void {
    const info = parseCodexLine(line);
    if (!info || info.kind !== "message") return;
    const key = messageKey(info.role, info.text);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.messageCount += 1;
    if (this.messages.length >= this.maxMessages) {
      this.truncated = true;
      return;
    }
    const text =
      info.text.length > this.maxChars ? `${info.text.slice(0, this.maxChars)}…` : info.text;
    if (text.length < info.text.length) this.truncated = true;
    this.messages.push({ role: info.role, text, timestamp: info.timestamp });
  }
}

/**
 * The last non-empty assistant reply in a rollout.
 * A response item and the matching event repeat the same text; writing it
 * again leaves the same reply.
 */
export class CodexLastAssistantCollector {
  text = "";
  truncated = false;
  found = false;

  constructor(private readonly maxChars: number) {}

  add(line: string): void {
    const info = parseCodexLine(line);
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

/** Search one rollout. Repeated response/event pairs count once. */
export class CodexSearchCollector {
  matchCount = 0;
  snippet: string | null = null;
  role: ConversationRole = "user";
  private readonly seen = new Set<string>();
  private readonly rawPrefilter: boolean;

  constructor(private readonly terms: readonly string[]) {
    // eslint-disable-next-line no-control-regex
    this.rawPrefilter = terms.every((t) => !/["\\\u0000-\u001f]/.test(t));
  }

  add(line: string): void {
    if (this.rawPrefilter && !textMatchesTerms(line, this.terms)) return;
    const info = parseCodexLine(line);
    if (!info || info.kind !== "message") return;
    if (!textMatchesTerms(info.text, this.terms)) return;
    const key = messageKey(info.role, info.text);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.matchCount += 1;
    if (this.snippet === null) {
      this.snippet = searchSnippet(info.text, this.terms[0] ?? "");
      this.role = info.role;
    }
  }
}
