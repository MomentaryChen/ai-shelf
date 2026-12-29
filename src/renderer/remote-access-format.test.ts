import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  findNewDevice,
  formatPairingCountdown,
  parseHttpsOrigin,
  relativeTimeParts,
} from "./remote-access-format";

describe("formatPairingCountdown", () => {
  it("formats minutes and zero-padded seconds", () => {
    assert.equal(formatPairingCountdown(103_000), "1:43");
    assert.equal(formatPairingCountdown(120_000), "2:00");
    assert.equal(formatPairingCountdown(5_000), "0:05");
  });

  it("rounds a partial second up so it never shows 0:00 early", () => {
    assert.equal(formatPairingCountdown(400), "0:01");
    assert.equal(formatPairingCountdown(59_001), "1:00");
  });

  it("clamps at zero", () => {
    assert.equal(formatPairingCountdown(0), "0:00");
    assert.equal(formatPairingCountdown(-5_000), "0:00");
  });
});

describe("relativeTimeParts", () => {
  const now = 1_800_000_000_000;

  it("picks the largest unit that fits", () => {
    assert.deepEqual(relativeTimeParts(now - 20_000, now), { value: -20, unit: "second" });
    assert.deepEqual(relativeTimeParts(now - 5 * 60_000, now), { value: -5, unit: "minute" });
    assert.deepEqual(relativeTimeParts(now - 3 * 3_600_000, now), { value: -3, unit: "hour" });
    assert.deepEqual(relativeTimeParts(now - 2 * 86_400_000, now), { value: -2, unit: "day" });
  });

  it("returns null from 30 days on", () => {
    assert.equal(relativeTimeParts(now - 30 * 86_400_000, now), null);
  });
});

describe("parseHttpsOrigin", () => {
  it("keeps only the origin", () => {
    assert.equal(parseHttpsOrigin("  https://pc.tail1234.ts.net/  "), "https://pc.tail1234.ts.net");
    assert.equal(parseHttpsOrigin("https://example.com:8443/x?y=1#z"), "https://example.com:8443");
  });

  it("rejects anything that is not an https origin", () => {
    assert.equal(parseHttpsOrigin(""), null);
    assert.equal(parseHttpsOrigin("pc.tail1234.ts.net"), null);
    assert.equal(parseHttpsOrigin("http://pc.tail1234.ts.net"), null);
    assert.equal(parseHttpsOrigin("https://user:pw@example.com"), null);
  });
});

describe("findNewDevice", () => {
  it("returns the device that was not known", () => {
    const known = new Set(["a"]);
    assert.deepEqual(findNewDevice(known, [{ id: "a" }, { id: "b" }]), { id: "b" });
  });

  it("returns null when nothing is new, including after a revoke", () => {
    assert.equal(findNewDevice(new Set(["a", "b"]), [{ id: "a" }]), null);
    assert.equal(findNewDevice(new Set<string>(), []), null);
  });
});
