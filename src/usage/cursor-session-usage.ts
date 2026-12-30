/**
 * Token / cost totals from a Cursor agent conversation.
 *
 * The agent transcript (`agent-transcripts/<id>/<id>.jsonl`) often has no usage.
 * When a line or a chat-store JSON blob does carry counts, they are read here.
 * Shapes accepted:
 * - `{ usage: { input_tokens | inputTokens, output_tokens | outputTokens, ... } }`
 * - a flat object with those fields (`turn_ended` from a hook-shaped record)
 *
 * `cache_read_input_tokens` means Claude-style uncached `input_tokens`.
 * `cached_input_tokens` means the input figure already includes the cache read.
 * Cursor's own names (`cache_read_tokens` / `cache_write_tokens`) are inclusive:
 * `input_tokens` contains both cache classes.
 *
 * Lines with no usage contribute nothing — a context-window meter is not a bill.
 */
import type { AgentSessionUsage } from "../shared/agent-session-usage.js";
import {
  summarizeTokenEntries,
  type PricedUsageEntry,
  type TokenCounts,
} from "./listed-model-price.js";

export interface CursorUsageHit extends PricedUsageEntry {
  timestampMs: number;
}

function count(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string {
  return typeof v === "string" && v.trim() ? v.trim() : "";
}

function timestampMs(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v > 1e11 ? v : v * 1000;
  if (typeof v !== "string" || !v.trim()) return 0;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : 0;
}

/** Normalize one usage object. Null when it carries no tokens. */
export function parseUsageObject(raw: Record<string, unknown>): TokenCounts | null {
  const input = count(raw.input_tokens ?? raw.inputTokens ?? raw.prompt_tokens ?? raw.promptTokens);
  const output = count(
    raw.output_tokens ?? raw.outputTokens ?? raw.completion_tokens ?? raw.completionTokens,
  );
  const claudeRead = count(raw.cache_read_input_tokens);
  const claudeWrite = count(raw.cache_creation_input_tokens);
  const openaiCached = count(raw.cached_input_tokens ?? raw.cachedInputTokens);
  const cursorRead = count(raw.cache_read_tokens ?? raw.cacheReadTokens);
  const cursorWrite = count(raw.cache_write_tokens ?? raw.cacheWriteTokens);

  let usage: TokenCounts;
  if (
    "cache_read_input_tokens" in raw ||
    "cache_creation_input_tokens" in raw ||
    claudeRead > 0 ||
    claudeWrite > 0
  ) {
    usage = {
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: claudeRead,
      cacheWriteTokens: claudeWrite,
    };
  } else if ("cached_input_tokens" in raw || "cachedInputTokens" in raw || openaiCached > 0) {
    const cacheRead = Math.min(openaiCached, input);
    usage = {
      inputTokens: input - cacheRead,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: count(raw.cache_write_input_tokens),
    };
  } else {
    const cacheRead = cursorRead;
    const cacheWrite = cursorWrite;
    const inclusive = cacheRead + cacheWrite;
    usage = {
      inputTokens: input >= inclusive ? input - inclusive : input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
    };
  }
  const tokens =
    usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return tokens > 0 ? usage : null;
}

function cursorModel(obj: Record<string, unknown>): string {
  const options = asRecord(obj.providerOptions);
  const cursor = asRecord(options?.cursor);
  return str(obj.model) || str(obj.modelName) || str(obj.model_id) || str(cursor?.modelName);
}

function hitKey(obj: Record<string, unknown>, fallback: string): string {
  for (const key of ["generation_id", "generationId", "request_id", "requestId", "id"]) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return `${key}:${value.trim()}`;
  }
  return fallback;
}

function hasTokenField(obj: Record<string, unknown>): boolean {
  return (
    "input_tokens" in obj ||
    "inputTokens" in obj ||
    "prompt_tokens" in obj ||
    "promptTokens" in obj ||
    "output_tokens" in obj ||
    "outputTokens" in obj
  );
}

const MAX_DEPTH = 8;

function collect(
  value: unknown,
  hits: Map<string, CursorUsageHit>,
  path: string,
  depth: number,
  inheritedModel: string,
): void {
  if (depth > MAX_DEPTH || value == null) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collect(item, hits, `${path}/${String(index)}`, depth + 1, inheritedModel),
    );
    return;
  }
  const obj = asRecord(value);
  if (!obj) return;
  const model = cursorModel(obj) || inheritedModel;
  const nested = asRecord(obj.usage);
  if (nested) {
    const usage = parseUsageObject(nested);
    if (usage) {
      hits.set(hitKey(obj, path), {
        model,
        usage,
        timestampMs: timestampMs(obj.timestamp ?? obj.createdAt ?? nested.timestamp),
      });
    }
  } else if (hasTokenField(obj)) {
    const usage = parseUsageObject(obj);
    if (usage) {
      hits.set(hitKey(obj, path), {
        model: inheritedModel || model,
        usage,
        timestampMs: timestampMs(obj.timestamp ?? obj.createdAt),
      });
    }
    return;
  }
  for (const [key, child] of Object.entries(obj)) {
    if (key === "usage" || child == null || typeof child !== "object") continue;
    collect(child, hits, `${path}/${key}`, depth + 1, model);
  }
}

/** Every accepted count field ends in `tokens` or `Tokens`. Other lines are not worth parsing. */
const USAGE_LINE = /okens"/;

export interface CursorUsageAccumulator {
  addText(text: string): void;
  summary(): AgentSessionUsage;
  hits(): CursorUsageHit[];
}

export function createCursorUsageAccumulator(): CursorUsageAccumulator {
  const hits = new Map<string, CursorUsageHit>();
  let lineNo = 0;
  let cached: AgentSessionUsage | null = null;

  return {
    addText(text) {
      for (const line of text.split("\n")) {
        const index = lineNo++;
        const trimmed = line.trim();
        if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) continue;
        if (!USAGE_LINE.test(trimmed)) continue;
        let value: unknown;
        try {
          value = JSON.parse(trimmed);
        } catch {
          continue;
        }
        const before = hits.size;
        collect(value, hits, `line:${String(index)}`, 0, "");
        if (hits.size !== before) cached = null;
      }
    },
    summary() {
      cached ??= summarizeTokenEntries([...hits.values()]);
      return cached;
    },
    hits() {
      return [...hits.values()];
    },
  };
}

export function summarizeCursorUsageText(text: string): AgentSessionUsage | null {
  return summarizeCursorUsageTexts([text]);
}

export function summarizeCursorUsageTexts(texts: readonly string[]): AgentSessionUsage | null {
  const acc = createCursorUsageAccumulator();
  for (const text of texts) acc.addText(text);
  const summary = acc.summary();
  return summary.messages > 0 ? summary : null;
}
