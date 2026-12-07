import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { listedMessageCostUsd, summarizeTokenEntries } from "./listed-model-price.js";

describe("listedMessageCostUsd", () => {
  it("prices a short gpt-5.4 request and leaves an unknown model unpriced", () => {
    const usage = {
      inputTokens: 1000,
      outputTokens: 100,
      cacheReadTokens: 200,
      cacheWriteTokens: 0,
    };
    // (1000 * 2.5 + 200 * 0.25 + 100 * 15) / 1e6
    assert.equal(listedMessageCostUsd("gpt-5.4-2026-08-01", usage), 0.00405);
    assert.equal(listedMessageCostUsd("mystery-model", usage), null);
    assert.equal(listedMessageCostUsd("", usage), null);
  });

  it("uses the long-context tier once the prompt crosses the threshold", () => {
    const usage = {
      inputTokens: 300_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    assert.equal(listedMessageCostUsd("gpt-5.4", usage), (300_000 * 5) / 1_000_000);
  });

  it("does not invent a price when cache writes have no published rate", () => {
    const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 50 };
    assert.equal(listedMessageCostUsd("gpt-5.4", usage), null);
    assert.equal(
      listedMessageCostUsd("gpt-5.6-sol", usage),
      (100 * 5 + 10 * 30 + 50 * 6.25) / 1_000_000,
    );
  });

  it("prices Cursor first-party models and keeps Claude on its own table", () => {
    const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };
    assert.equal(listedMessageCostUsd("composer-2.5", usage), (1000 * 0.5 + 100 * 2.5) / 1_000_000);
    assert.ok(listedMessageCostUsd("claude-opus-4-6", usage)! > 0);
  });
});

describe("summarizeTokenEntries", () => {
  it("shows tokens and a lower-bound cost when one request is unpriced", () => {
    const summary = summarizeTokenEntries([
      {
        model: "composer-2.5",
        usage: { inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
      {
        model: "mystery",
        usage: { inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    ]);
    assert.equal(summary.totalTokens, 1010);
    assert.equal(summary.costUsd, 0.0005);
    assert.equal(summary.costComplete, false);
    assert.deepEqual(summary.models, ["mystery", "composer-2.5"]);
  });
});
