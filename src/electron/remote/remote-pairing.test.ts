import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { REMOTE_PAIRING_TTL_MS, REMOTE_SESSION_IDLE_MS } from "../../shared/remote-protocol.js";
import {
  REMOTE_LAST_SEEN_SAVE_INTERVAL_MS,
  REMOTE_MAX_DEVICES,
  REMOTE_PAIR_FAILURE_WINDOW_MS,
  REMOTE_PAIR_MAX_FAILURES_PER_CODE,
  REMOTE_PAIR_MAX_FAILURES_PER_WINDOW,
  RemoteAuth,
  deviceNameFromUserAgent,
  type RemoteDeviceRecord,
} from "./remote-pairing.js";

const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

function harness(initial: RemoteDeviceRecord[] = []) {
  const state = { now: 1_000_000, saves: [] as RemoteDeviceRecord[][] };
  const auth = new RemoteAuth({
    load: () => initial,
    save: (devices) => state.saves.push(devices),
    now: () => state.now,
  });
  const pair = (userAgent = ANDROID_CHROME, deviceName?: string) => {
    const { code } = auth.createPairingCode();
    const result = auth.redeemPairingCode(code, { userAgent, deviceName });
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error("unreachable");
    return result;
  };
  return { auth, state, pair };
}

const info = { userAgent: ANDROID_CHROME };

describe("RemoteAuth pairing codes", () => {
  it("creates a 32-byte base64url code that expires after the TTL", () => {
    const { auth, state } = harness();
    const { code, expiresAt } = auth.createPairingCode();
    assert.match(code, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(expiresAt, state.now + REMOTE_PAIRING_TTL_MS);
  });

  it("redeems a code once and stores only the token hash", () => {
    const { auth, state } = harness();
    const { code } = auth.createPairingCode();
    const first = auth.redeemPairingCode(code, info);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(first.device.tokenHash, createHash("sha256").update(first.token).digest("hex"));
    assert.equal(first.device.name, "Chrome on Android");
    assert.equal(state.saves.length, 1);
    assert.equal(JSON.stringify(state.saves).includes(first.token), false);
    assert.equal(first.device.id.includes(first.token.slice(0, 8)), false);

    assert.deepEqual(auth.redeemPairingCode(code, info), { ok: false, error: "invalid_code" });
    assert.equal(auth.listDevices().length, 1);
  });

  it("rejects a code at and after its expiry", () => {
    const { auth, state } = harness();
    const { code, expiresAt } = auth.createPairingCode();
    state.now = expiresAt;
    assert.deepEqual(auth.redeemPairingCode(code, info), { ok: false, error: "invalid_code" });
    assert.equal(auth.listDevices().length, 0);

    const fresh = auth.createPairingCode();
    state.now = fresh.expiresAt - 1;
    assert.equal(auth.redeemPairingCode(fresh.code, info).ok, true);
  });

  it("a new code replaces the earlier one", () => {
    const { auth } = harness();
    const first = auth.createPairingCode();
    const second = auth.createPairingCode();
    assert.notEqual(first.code, second.code);
    assert.equal(auth.redeemPairingCode(first.code, info).ok, false);
    assert.equal(auth.redeemPairingCode(second.code, info).ok, true);
  });

  it("cancel kills the live code", () => {
    const { auth } = harness();
    const { code } = auth.createPairingCode();
    auth.cancelPairingCode();
    assert.deepEqual(auth.redeemPairingCode(code, info), { ok: false, error: "invalid_code" });
  });

  it("handles wrong-length and non-string input without throwing", () => {
    const { auth } = harness();
    const { code } = auth.createPairingCode();
    const bad: unknown[] = [
      "",
      "x",
      code.slice(0, -1),
      `${code}A`,
      "é".repeat(43),
      "a".repeat(10_000),
      undefined,
      42,
    ];
    for (const value of bad.slice(0, REMOTE_PAIR_MAX_FAILURES_PER_CODE - 1)) {
      assert.deepEqual(auth.redeemPairingCode(value as string, info), {
        ok: false,
        error: "invalid_code",
      });
    }
    assert.equal(auth.redeemPairingCode(code, info).ok, true);

    const again = auth.createPairingCode();
    for (const value of bad.slice(REMOTE_PAIR_MAX_FAILURES_PER_CODE - 1)) {
      assert.equal(auth.redeemPairingCode(value as string, info).ok, false);
    }
    assert.equal(auth.redeemPairingCode(again.code, info).ok, true);
  });
});

describe("RemoteAuth rate limiting", () => {
  it("destroys the code after five wrong guesses and stays shut until a new code", () => {
    const { auth } = harness();
    const { code } = auth.createPairingCode();
    for (let i = 0; i < REMOTE_PAIR_MAX_FAILURES_PER_CODE; i++) {
      assert.deepEqual(auth.redeemPairingCode(`wrong-${i}`, info), {
        ok: false,
        error: "invalid_code",
      });
    }
    assert.deepEqual(auth.redeemPairingCode(code, info), { ok: false, error: "rate_limited" });
    assert.deepEqual(auth.redeemPairingCode("x", info), { ok: false, error: "rate_limited" });
    assert.equal(auth.listDevices().length, 0);

    const fresh = auth.createPairingCode();
    assert.equal(auth.redeemPairingCode(fresh.code, info).ok, true);
  });

  it("four wrong guesses leave the code usable", () => {
    const { auth } = harness();
    const { code } = auth.createPairingCode();
    for (let i = 0; i < REMOTE_PAIR_MAX_FAILURES_PER_CODE - 1; i++) {
      auth.redeemPairingCode("nope", info);
    }
    assert.equal(auth.redeemPairingCode(code, info).ok, true);
  });

  it("a guess with no live code is invalid_code and counts towards the window", () => {
    const { auth, state } = harness();
    for (let i = 0; i < REMOTE_PAIR_MAX_FAILURES_PER_WINDOW; i++) {
      assert.deepEqual(auth.redeemPairingCode("guess", info), {
        ok: false,
        error: "invalid_code",
      });
    }
    const { code } = auth.createPairingCode();
    assert.deepEqual(auth.redeemPairingCode(code, info), { ok: false, error: "rate_limited" });

    // Refused attempts must not extend the lockout.
    state.now += REMOTE_PAIR_FAILURE_WINDOW_MS;
    const fresh = auth.createPairingCode();
    assert.equal(auth.redeemPairingCode(fresh.code, info).ok, true);
  });

  it("caps failures per window across freshly created codes", () => {
    const { auth, state } = harness();
    let failures = 0;
    while (failures < REMOTE_PAIR_MAX_FAILURES_PER_WINDOW) {
      auth.createPairingCode();
      for (let i = 0; i < REMOTE_PAIR_MAX_FAILURES_PER_CODE - 1; i++, failures++) {
        assert.equal(auth.redeemPairingCode("guess", info).ok, false);
      }
    }
    const { code } = auth.createPairingCode();
    assert.deepEqual(auth.redeemPairingCode(code, info), { ok: false, error: "rate_limited" });

    state.now += REMOTE_PAIR_FAILURE_WINDOW_MS - 1;
    assert.deepEqual(auth.redeemPairingCode(code, info), { ok: false, error: "rate_limited" });
    state.now += 1;
    const fresh = auth.createPairingCode();
    assert.equal(auth.redeemPairingCode(fresh.code, info).ok, true);
  });
});

describe("RemoteAuth sessions", () => {
  it("authenticates the issued token and nothing else", () => {
    const { auth, pair } = harness();
    const { token, device } = pair();
    assert.equal(auth.authenticate(token)?.id, device.id);
    assert.equal(
      auth.authenticate(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`),
      null,
    );
    assert.equal(auth.authenticate(device.tokenHash), null);
    assert.equal(auth.authenticate(""), null);
    assert.equal(auth.authenticate("short"), null);
    assert.equal(auth.authenticate("a".repeat(5000)), null);
    assert.equal(auth.authenticate("!".repeat(43)), null);
    assert.equal(auth.authenticate(undefined as unknown as string), null);
  });

  it("updates lastSeenAt in memory but saves at most once a minute", () => {
    const { auth, state, pair } = harness();
    const { token } = pair();
    assert.equal(state.saves.length, 1);

    state.now += 1000;
    assert.equal(auth.authenticate(token)?.lastSeenAt, state.now);
    state.now += REMOTE_LAST_SEEN_SAVE_INTERVAL_MS - 1001;
    auth.authenticate(token);
    assert.equal(auth.listDevices()[0].lastSeenAt, state.now);
    assert.equal(state.saves.length, 1);

    state.now += 1;
    auth.authenticate(token);
    assert.equal(state.saves.length, 2);
    assert.equal(state.saves[1][0].lastSeenAt, state.now);

    state.now += 10;
    auth.authenticate(token);
    assert.equal(state.saves.length, 2);
  });

  it("throttles per device", () => {
    const { auth, state, pair } = harness();
    const a = pair();
    state.now += 30_000;
    const b = pair(IPHONE_SAFARI);
    const saves = state.saves.length;

    state.now += 30_000;
    // a's stored lastSeenAt is a minute old, b's only half a minute.
    auth.authenticate(b.token);
    assert.equal(state.saves.length, saves);
    auth.authenticate(a.token);
    assert.equal(state.saves.length, saves + 1);
  });

  it("drops a device that stayed away past the idle limit", () => {
    const { auth, state, pair } = harness();
    const { token } = pair();
    state.now += REMOTE_SESSION_IDLE_MS;
    assert.notEqual(auth.authenticate(token), null);

    const saves = state.saves.length;
    state.now += REMOTE_SESSION_IDLE_MS + 1;
    assert.equal(auth.authenticate(token), null);
    assert.equal(state.saves.length, saves + 1);
    assert.deepEqual(state.saves.at(-1), []);
    assert.equal(auth.authenticate(token), null);
    assert.equal(state.saves.length, saves + 1);
  });

  it("listDevices prunes idle devices loaded from disk", () => {
    const stale: RemoteDeviceRecord = {
      id: "old",
      name: "Old phone",
      userAgent: "",
      tokenHash: "a".repeat(64),
      createdAt: 0,
      lastSeenAt: 0,
    };
    const live: RemoteDeviceRecord = { ...stale, id: "new", tokenHash: "b".repeat(64) };
    const { auth, state } = harness([stale, live]);
    state.now = REMOTE_SESSION_IDLE_MS + 500;
    live.lastSeenAt = 999; // the loaded array is copied, so this must not leak in
    assert.deepEqual(auth.listDevices(), []);
    assert.equal(state.saves.length, 1);
  });

  it("revoke removes the device and saves at once", () => {
    const { auth, state, pair } = harness();
    const a = pair();
    const b = pair(IPHONE_SAFARI);
    const saves = state.saves.length;
    assert.equal(auth.revoke(a.device.id), true);
    assert.equal(state.saves.length, saves + 1);
    assert.equal(auth.authenticate(a.token), null);
    assert.equal(auth.authenticate(b.token)?.id, b.device.id);
    assert.equal(auth.revoke(a.device.id), false);
    assert.equal(auth.revoke("missing"), false);
    assert.equal(state.saves.length, saves + 1);
  });

  it("returns copies, so callers cannot edit the stored records", () => {
    const { auth, pair } = harness();
    const { token } = pair();
    auth.listDevices()[0].tokenHash = "tampered";
    const seen = auth.authenticate(token);
    assert.notEqual(seen, null);
    if (seen) seen.name = "tampered";
    assert.equal(auth.listDevices()[0].name, "Chrome on Android");
  });

  it("caps the device list, evicting the least recently seen", () => {
    const { auth, state, pair } = harness();
    const first = pair();
    state.now += 1000;
    const second = pair();
    for (let i = 2; i < REMOTE_MAX_DEVICES; i++) {
      state.now += 1000;
      pair();
    }
    state.now += 1000;
    auth.authenticate(first.token);
    state.now += 1000;
    pair();
    const devices = auth.listDevices();
    assert.equal(devices.length, REMOTE_MAX_DEVICES);
    assert.notEqual(auth.authenticate(first.token), null);
    assert.equal(auth.authenticate(second.token), null);
  });
});

describe("RemoteAuth device names", () => {
  it("cleans and caps the given name", () => {
    const { pair } = harness();
    assert.equal(pair(ANDROID_CHROME, "  My\u0000 \u202ePhone\r\n ").device.name, "My Phone");
    assert.equal(pair(ANDROID_CHROME, "x".repeat(200)).device.name.length, 60);
    assert.equal(Array.from(pair(ANDROID_CHROME, "😀".repeat(100)).device.name).length, 60);
  });

  it("falls back to the User-Agent, then to Device", () => {
    const { pair } = harness();
    assert.equal(pair(IPHONE_SAFARI, " \t\u0007 ").device.name, "Safari on iPhone");
    assert.equal(pair("curl/8.0").device.name, "Device");
    assert.equal(pair("").device.name, "Device");
    assert.equal(pair(`${ANDROID_CHROME}${"z".repeat(500)}`).device.userAgent.length, 300);
  });

  it("names common browsers", () => {
    assert.equal(deviceNameFromUserAgent(ANDROID_CHROME), "Chrome on Android");
    assert.equal(deviceNameFromUserAgent(IPHONE_SAFARI), "Safari on iPhone");
    assert.equal(
      deviceNameFromUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
      ),
      "Edge on Windows",
    );
    assert.equal(
      deviceNameFromUserAgent(
        "Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0",
      ),
      "Firefox on Android",
    );
    assert.equal(
      deviceNameFromUserAgent(
        "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0 Mobile/15E148 Safari/604.1",
      ),
      "Chrome on iPad",
    );
    assert.equal(deviceNameFromUserAgent("okhttp/4.12 (Linux)"), "Linux");
    assert.equal(deviceNameFromUserAgent("nothing here"), null);
  });
});
