import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RECONNECT_BASE_MS, RECONNECT_CAP_MS, reconnectDelayMs } from "./backoff.js";

describe("reconnectDelayMs", () => {
  it("doubles per attempt at full jitter", () => {
    const delays = [0, 1, 2, 3].map((attempt) => reconnectDelayMs(attempt, () => 1));
    assert.deepEqual(delays, [500, 1000, 2000, 4000]);
  });

  it("never goes below half the step", () => {
    assert.equal(
      reconnectDelayMs(0, () => 0),
      RECONNECT_BASE_MS / 2,
    );
    assert.equal(
      reconnectDelayMs(2, () => 0),
      1000,
    );
  });

  it("caps at the maximum", () => {
    assert.equal(
      reconnectDelayMs(5, () => 1),
      RECONNECT_CAP_MS,
    );
    assert.equal(
      reconnectDelayMs(1000, () => 1),
      RECONNECT_CAP_MS,
    );
    assert.equal(
      reconnectDelayMs(1000, () => 0),
      RECONNECT_CAP_MS / 2,
    );
  });

  it("stays inside the bounds for any random value", () => {
    for (let attempt = 0; attempt < 12; attempt++) {
      for (const r of [0, 0.25, 0.5, 0.999]) {
        const delay = reconnectDelayMs(attempt, () => r);
        assert.ok(delay >= RECONNECT_BASE_MS / 2 && delay <= RECONNECT_CAP_MS);
      }
    }
  });

  it("treats a bad attempt number as the first retry", () => {
    assert.equal(
      reconnectDelayMs(-3, () => 1),
      RECONNECT_BASE_MS,
    );
    assert.equal(
      reconnectDelayMs(Number.NaN, () => 1),
      RECONNECT_BASE_MS,
    );
  });
});
