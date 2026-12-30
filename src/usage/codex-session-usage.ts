/**
 * Token / cost totals from a Codex rollout (`~/.codex/sessions/.../rollout-*-<uuid>.jsonl`).
 * Pure: the caller feeds complete lines.
 *
 * Each `event_msg` / `token_count` carries a cumulative `total_token_usage`.
 * The delta from the previous cumulative is that request (a repeated snapshot
 * adds nothing). `input_tokens` already includes `cached_input_tokens`.
 * `output_tokens` already includes reasoning tokens.
 */
import type { AgentSessionUsage } from "../shared/agent-session-usage.js";
import {
  summarizeTokenEntries,
  type PricedUsageEntry,
  type TokenCounts,
} from "./listed-model-price.js";

export interface CodexUsageEvent extends PricedUsageEntry {
  timestampMs: number;
}

interface RawUsage {
  input: number;
  cached: number;
  write: number;
  output: number;
  total: number;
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

function readRaw(info: Record<string, unknown> | null): RawUsage | null {
  const total = asRecord(info?.total_token_usage);
  if (!total) return null;
  return {
    input: count(total.input_tokens),
    cached: count(total.cached_input_tokens),
    write: count(total.cache_write_input_tokens),
    output: count(total.output_tokens),
    total: count(total.total_tokens),
  };
}

/**
 * Billed tokens added between two cumulative snapshots.
 * A drop in the cumulative total starts a new baseline (the file was rewritten
 * or the counter reset) and bills the new snapshot.
 */
function deltaUsage(prev: RawUsage | null, next: RawUsage): TokenCounts | null {
  const base = prev && next.total >= prev.total ? prev : null;
  const dInput = Math.max(0, next.input - (base?.input ?? 0));
  const dCached = Math.max(0, next.cached - (base?.cached ?? 0));
  const cacheRead = Math.min(dCached, dInput);
  const usage: TokenCounts = {
    inputTokens: dInput - cacheRead,
    outputTokens: Math.max(0, next.output - (base?.output ?? 0)),
    cacheReadTokens: cacheRead,
    cacheWriteTokens: Math.max(0, next.write - (base?.write ?? 0)),
  };
  const tokens =
    usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return tokens > 0 ? usage : null;
}

function timestampMs(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v > 1e11 ? v : v * 1000;
  if (typeof v !== "string" || !v.trim()) return 0;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : 0;
}

/** Most of a rollout is messages and tool output. Those lines are not worth parsing. */
const USAGE_LINE = /"(?:token_count|turn_context|session_meta)"/;

export interface CodexUsageAccumulator {
  addText(text: string): void;
  summary(): AgentSessionUsage;
  events(): CodexUsageEvent[];
}

export function createCodexUsageAccumulator(): CodexUsageAccumulator {
  let model = "";
  let prev: RawUsage | null = null;
  const events: CodexUsageEvent[] = [];
  let cached: AgentSessionUsage | null = null;

  return {
    addText(text) {
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{") || !USAGE_LINE.test(trimmed)) continue;
        let row: unknown;
        try {
          row = JSON.parse(trimmed);
        } catch {
          continue;
        }
        const rec = asRecord(row);
        if (!rec) continue;
        const payload = asRecord(rec.payload) ?? rec;
        const type = rec.type;
        if (type === "turn_context" || type === "session_meta") {
          const next = str(payload.model);
          if (next) {
            model = next;
            cached = null;
          }
          continue;
        }
        if (type !== "event_msg" || payload.type !== "token_count") continue;
        const raw = readRaw(asRecord(payload.info));
        if (!raw) continue;
        const usage = deltaUsage(prev, raw);
        prev = raw;
        if (!usage) continue;
        events.push({ timestampMs: timestampMs(rec.timestamp), model, usage });
        cached = null;
      }
    },
    summary() {
      cached ??= summarizeTokenEntries(events);
      return cached;
    },
    events() {
      return events;
    },
  };
}

export function summarizeCodexUsageText(text: string): AgentSessionUsage | null {
  const acc = createCodexUsageAccumulator();
  acc.addText(text);
  const summary = acc.summary();
  return summary.messages > 0 ? summary : null;
}
