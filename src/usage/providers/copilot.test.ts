import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { summarizeCopilotReports } from "./copilot.js";

const DAYS = ["2026-12-01", "2026-12-02", "2026-12-03"];

const org = JSON.stringify({
  day_totals: DAYS.map((day, i) => ({
    day,
    totals_by_cli: { token_usage: { prompt_tokens_sum: 100 * (i + 1), output_tokens_sum: 10 } },
    totals_by_language_model: [{ model: `model-${i}`, code_generation_activity_count: 5 }],
  })),
});
// 100 credits are one dollar.
const users = DAYS.map((day) => JSON.stringify({ day, ai_credits_used: 100 })).join("\n");

describe("summarizeCopilotReports", () => {
  it("counts only the days shown in totals and models", () => {
    const summary = summarizeCopilotReports(org, users, 2);
    assert.ok(summary);
    assert.deepEqual(
      summary.daily.map((d) => d.date),
      DAYS.slice(-2),
    );
    assert.equal(summary.totalInputTokens, 500);
    assert.equal(summary.totalOutputTokens, 20);
    assert.ok(Math.abs(summary.totalCostUsd - 2) < 1e-9);
    assert.deepEqual(summary.byModel.map((m) => m.model).sort(), ["model-1", "model-2"]);
  });

  it("covers the whole report when the span is longer", () => {
    const summary = summarizeCopilotReports(org, users, 28);
    assert.equal(summary?.daily.length, 3);
    assert.equal(summary?.totalInputTokens, 600);
  });

  it("keeps days that only have credits, and returns null for empty reports", () => {
    const summary = summarizeCopilotReports("", users, 1);
    assert.deepEqual(
      summary?.daily.map((d) => d.date),
      ["2026-12-03"],
    );
    assert.equal(summarizeCopilotReports("", "", 7), null);
  });
});
