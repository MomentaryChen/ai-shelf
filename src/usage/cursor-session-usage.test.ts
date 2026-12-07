import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseUsageObject, summarizeCursorUsageText } from "./cursor-session-usage.js";

describe("parseUsageObject", () => {
  it("treats Cursor hook names as inclusive of cache", () => {
    const usage = parseUsageObject({
      input_tokens: 1000,
      output_tokens: 100,
      cache_read_tokens: 200,
      cache_write_tokens: 50,
    });
    assert.deepEqual(usage, {
      inputTokens: 750,
      outputTokens: 100,
      cacheReadTokens: 200,
      cacheWriteTokens: 50,
    });
  });

  it("treats Claude cache_read_input_tokens as extra to uncached input", () => {
    const usage = parseUsageObject({
      input_tokens: 800,
      output_tokens: 10,
      cache_read_input_tokens: 200,
    });
    assert.deepEqual(usage, {
      inputTokens: 800,
      outputTokens: 10,
      cacheReadTokens: 200,
      cacheWriteTokens: 0,
    });
  });

  it("treats OpenAI cached_input_tokens as already inside input", () => {
    const usage = parseUsageObject({
      input_tokens: 1000,
      output_tokens: 10,
      cached_input_tokens: 200,
    });
    assert.deepEqual(usage, {
      inputTokens: 800,
      outputTokens: 10,
      cacheReadTokens: 200,
      cacheWriteTokens: 0,
    });
  });

  it("ignores a context-window meter that is not billed usage", () => {
    assert.equal(parseUsageObject({ used_tokens: 12000, context_window: 200000 }), null);
  });
});

describe("summarizeCursorUsageText", () => {
  it("dedupes a repeated generation and prices the request", () => {
    const hit = {
      generation_id: "gen-1",
      model: "composer-2.5",
      usage: { inputTokens: 1000, outputTokens: 100 },
    };
    const text = `${JSON.stringify(hit)}\n${JSON.stringify({ ...hit, outputTokens: 999 })}\n`;
    const summary = summarizeCursorUsageText(text);
    assert.ok(summary);
    assert.equal(summary.messages, 1);
    assert.equal(summary.inputTokens, 1000);
    assert.equal(summary.outputTokens, 100);
    assert.equal(summary.costUsd, 0.00075);
    assert.equal(summary.costComplete, true);
  });

  it("returns null when the transcript has no billed usage", () => {
    assert.equal(summarizeCursorUsageText('{"role":"user","message":{"content":"hello"}}\n'), null);
  });
});
