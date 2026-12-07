/**
 * List prices for one model request. Claude stays in claude-pricing.ts.
 * A model with no row is not priced: callers still show the tokens.
 *
 * OpenAI rows are standard (not batch / fast) short-context API prices.
 * When a row has a long-context tier, the whole request uses it once the
 * prompt (uncached input + cache read + cache write) exceeds the threshold.
 * Cursor rows are that product's published per-million prices for usage
 * beyond the included pool. Rates as of 2026-11.
 */
import type { AgentSessionUsage } from "../shared/agent-session-usage.js";
import { claudeMessageCostUsd, parseClaudeModel } from "./claude-pricing.js";

export interface TokenCounts {
  /** Uncached input tokens. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

interface Rates {
  input: number;
  output: number;
  cacheRead: number;
  /** Present when this model publishes a cache-write price. */
  cacheWrite?: number;
  long?: { above: number; input: number; output: number; cacheRead: number; cacheWrite?: number };
}

const OPENAI: Record<string, Rates> = {
  "gpt-5.6-sol": { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 6.25 },
  "gpt-5.6-terra": { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5 },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25 },
  "gpt-5.5": {
    input: 5,
    output: 30,
    cacheRead: 0.5,
    long: { above: 272_000, input: 10, output: 45, cacheRead: 1 },
  },
  "gpt-5.5-pro": {
    input: 30,
    output: 180,
    cacheRead: 0,
    long: { above: 272_000, input: 60, output: 270, cacheRead: 0 },
  },
  "gpt-5.4": {
    input: 2.5,
    output: 15,
    cacheRead: 0.25,
    long: { above: 272_000, input: 5, output: 22.5, cacheRead: 0.5 },
  },
  "gpt-5.4-pro": {
    input: 30,
    output: 180,
    cacheRead: 0,
    long: { above: 272_000, input: 60, output: 270, cacheRead: 0 },
  },
  "gpt-5.4-mini": { input: 0.75, output: 4.5, cacheRead: 0.075 },
  "gpt-5.4-nano": { input: 0.2, output: 1.25, cacheRead: 0.02 },
  "gpt-5.3-codex": { input: 1.75, output: 14, cacheRead: 0.175 },
  "gpt-5.2-codex": { input: 1.75, output: 14, cacheRead: 0.175 },
  "gpt-5.2": { input: 1.75, output: 14, cacheRead: 0.175 },
  "gpt-5.2-pro": { input: 21, output: 168, cacheRead: 0 },
  "gpt-5.1": { input: 1.25, output: 10, cacheRead: 0.125 },
  "gpt-5": { input: 1.25, output: 10, cacheRead: 0.125 },
  "gpt-5-mini": { input: 0.25, output: 2, cacheRead: 0.025 },
  "gpt-5-nano": { input: 0.05, output: 0.4, cacheRead: 0.005 },
  "gpt-5-pro": { input: 15, output: 120, cacheRead: 0 },
};

/** Cursor first-party models. Third-party ids fall through to OpenAI or Claude. */
const CURSOR: Record<string, Rates> = {
  "composer-2.5": { input: 0.5, output: 2.5, cacheRead: 0.2 },
  "composer-2.5-fast": { input: 3, output: 15, cacheRead: 0.5 },
  "grok-4.7": {
    input: 2,
    output: 6,
    cacheRead: 0.5,
    long: { above: 256_000, input: 4, output: 12, cacheRead: 1 },
  },
  "grok-4.6": { input: 2, output: 6, cacheRead: 0.5 },
  "grok-4.5": { input: 2, output: 6, cacheRead: 0.5 },
};

/** Model id without a provider prefix or a dated snapshot suffix. */
export function baseModelId(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/^openai\//, "")
    .replace(/-\d{4}-\d{2}-\d{2}$/, "")
    .replace(/-\d{8}$/, "");
}

function ratesFor(model: string, promptTokens: number): Rates | null {
  const id = baseModelId(model);
  const row = OPENAI[id] ?? CURSOR[id];
  if (!row) return null;
  if (row.long && promptTokens > row.long.above) {
    return {
      input: row.long.input,
      output: row.long.output,
      cacheRead: row.long.cacheRead,
      cacheWrite: row.long.cacheWrite ?? row.cacheWrite,
    };
  }
  return row;
}

/**
 * Estimated USD for one request, or null when the model has no known price.
 * A cache write on a model that publishes no write price is also unpriced —
 * counting those tokens at the input rate would invent a figure.
 */
export function listedMessageCostUsd(model: string, usage: TokenCounts): number | null {
  if (!model.trim()) return null;
  if (parseClaudeModel(model)) {
    return claudeMessageCostUsd(model, {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWrite5mTokens: usage.cacheWriteTokens,
      cacheWrite1hTokens: 0,
    });
  }
  const prompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  const rates = ratesFor(model, prompt);
  if (!rates) return null;
  if (usage.cacheWriteTokens > 0 && rates.cacheWrite == null) return null;
  const perMillion =
    usage.inputTokens * rates.input +
    usage.outputTokens * rates.output +
    usage.cacheReadTokens * rates.cacheRead +
    usage.cacheWriteTokens * (rates.cacheWrite ?? 0);
  if (!Number.isFinite(perMillion) || perMillion < 0) return null;
  return perMillion / 1_000_000;
}

export interface PricedUsageEntry {
  model: string;
  usage: TokenCounts;
}

/** Roll priced requests into the same totals the status bar shows for Claude. */
export function summarizeTokenEntries(entries: readonly PricedUsageEntry[]): AgentSessionUsage {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let cost = 0;
  let priced = 0;
  let billable = 0;
  const modelLastSeen = new Map<string, number>();
  let seq = 0;

  for (const entry of entries) {
    const u = entry.usage;
    const tokens = u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;
    if (tokens <= 0) continue;
    inputTokens += u.inputTokens;
    outputTokens += u.outputTokens;
    cacheReadTokens += u.cacheReadTokens;
    cacheWriteTokens += u.cacheWriteTokens;
    billable += 1;
    if (entry.model) modelLastSeen.set(entry.model, ++seq);
    const c = listedMessageCostUsd(entry.model, u);
    if (c != null) {
      cost += c;
      priced += 1;
    }
  }

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    costUsd: priced > 0 ? Math.round(cost * 1_000_000) / 1_000_000 : null,
    costComplete: priced === billable,
    models: [...modelLastSeen.entries()].sort((a, b) => b[1] - a[1]).map(([model]) => model),
    messages: billable,
  };
}
