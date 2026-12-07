import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createCodexUsageAccumulator, summarizeCodexUsageText } from "./codex-session-usage.js";

function tokenLine(total: Record<string, number>, model = "gpt-5.3-codex"): string {
  return `${JSON.stringify({
    timestamp: "2026-12-07T03:00:00.000Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: total },
    },
  })}\n${JSON.stringify({ type: "turn_context", payload: { model } })}\n`;
}

describe("summarizeCodexUsageText", () => {
  it("bills the delta of cumulative totals and ignores a repeated snapshot", () => {
    const first = {
      input_tokens: 1000,
      cached_input_tokens: 200,
      output_tokens: 100,
      total_tokens: 1100,
    };
    const second = {
      input_tokens: 1800,
      cached_input_tokens: 400,
      output_tokens: 150,
      total_tokens: 1950,
    };
    const text = [
      JSON.stringify({ type: "session_meta", payload: { model: "gpt-5.3-codex" } }),
      JSON.stringify({
        timestamp: "2026-12-07T03:00:00.000Z",
        type: "event_msg",
        payload: { type: "token_count", info: { total_token_usage: first } },
      }),
      JSON.stringify({
        timestamp: "2026-12-07T03:01:00.000Z",
        type: "event_msg",
        payload: { type: "token_count", info: { total_token_usage: first } },
      }),
      JSON.stringify({
        timestamp: "2026-12-07T03:02:00.000Z",
        type: "event_msg",
        payload: { type: "token_count", info: { total_token_usage: second } },
      }),
    ].join("\n");
    const summary = summarizeCodexUsageText(text);
    assert.ok(summary);
    assert.equal(summary.inputTokens, 1400);
    assert.equal(summary.cacheReadTokens, 400);
    assert.equal(summary.outputTokens, 150);
    assert.equal(summary.totalTokens, 1950);
    assert.equal(summary.messages, 2);
    assert.equal(summary.costComplete, true);
    assert.ok(summary.costUsd! > 0);
    assert.deepEqual(summary.models, ["gpt-5.3-codex"]);
  });

  it("restarts the baseline when the cumulative total drops", () => {
    const acc = createCodexUsageAccumulator();
    acc.addText(
      tokenLine({
        input_tokens: 500,
        cached_input_tokens: 0,
        output_tokens: 50,
        total_tokens: 550,
      }),
    );
    acc.addText(
      tokenLine({
        input_tokens: 100,
        cached_input_tokens: 0,
        output_tokens: 10,
        total_tokens: 110,
      }),
    );
    const summary = acc.summary();
    assert.equal(summary.totalTokens, 660);
    assert.equal(summary.messages, 2);
  });

  it("returns null when the rollout has no token events", () => {
    assert.equal(
      summarizeCodexUsageText('{"type":"session_meta","payload":{"model":"gpt-5.4"}}\n'),
      null,
    );
  });
});
