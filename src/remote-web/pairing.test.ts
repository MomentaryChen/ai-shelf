import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  E2EE_COMMIT_BYTES,
  E2EE_PAIR_ID_BYTES,
  E2EE_PAIR_NONCE_BYTES,
  E2EE_PUBLIC_KEY_BYTES,
  E2EE_TAG_BYTES,
  base64UrlDecodeExact,
  base64UrlEncode,
  constantTimeEqual,
  derivePairingKeys,
  pairDoneTag,
  pairSas,
  verifyPairCommit,
  verifyPairPollTag,
  verifyPairStartTag,
  type E2eeCrypto,
  type E2eeKeyPair,
} from "../shared/remote-e2ee.js";
import {
  REMOTE_PAIRING_RESULT_GRACE_MS,
  REMOTE_PAIRING_TTL_MS,
  REMOTE_PAIR_POLL_PATH,
  REMOTE_PAIR_REVEAL_PATH,
  REMOTE_PAIR_START_PATH,
  parseRemotePairPollRequest,
  parseRemotePairRevealRequest,
  parseRemotePairStartRequest,
} from "../shared/remote-protocol.js";
import { nobleE2eeCrypto } from "./lib/e2ee-noble.js";
import { createWebCryptoE2ee, webCryptoPrivateKeyOf } from "./lib/e2ee-webcrypto.js";
import type { PairOffer } from "./lib/hash.js";
import { DeviceKeyStore, createMemoryStore } from "./lib/keystore.js";
import {
  pairDeviceName,
  runPairing,
  type PairHttpResult,
  type PairingOptions,
  type PairingProgress,
} from "./pairing.js";

const crypto = nobleE2eeCrypto;
const webcrypto = createWebCryptoE2ee();

type Step = "start" | "reveal" | "poll";
const STEP_OF: Record<string, Step> = {
  [REMOTE_PAIR_START_PATH]: "start",
  [REMOTE_PAIR_REVEAL_PATH]: "reveal",
  [REMOTE_PAIR_POLL_PATH]: "poll",
};

const err = (status: number, error: string): PairHttpResult => ({
  status,
  body: { ok: false, error },
});

/**
 * The desktop's pairing endpoints with the real derivations (the same checks
 * as RemoteAuth, without rate limits or expiry), and a hook to answer any
 * request differently.
 */
class FakeDesktop {
  secret!: Uint8Array;
  pairId!: Uint8Array;
  authKey!: Uint8Array;
  key!: E2eeKeyPair;
  bound: { commit: Uint8Array; nd: Uint8Array; deviceName: string } | null = null;
  revealed: { devicePub: Uint8Array; np: Uint8Array; sas: string } | null = null;
  outcome: { kind: "rejected" } | { kind: "paired"; deviceId: string; tag2: Uint8Array } | null =
    null;
  readonly calls: Step[] = [];
  /** Return a result to answer in the real handler's place. */
  intercept: (
    step: Step,
    nth: number,
    body: unknown,
  ) => PairHttpResult | undefined | Promise<PairHttpResult | undefined> = () => undefined;

  static async create(): Promise<FakeDesktop> {
    const desktop = new FakeDesktop();
    desktop.secret = await crypto.randomBytes(32);
    ({ pairId: desktop.pairId, authKey: desktop.authKey } = await derivePairingKeys(
      crypto,
      desktop.secret,
    ));
    desktop.key = await crypto.generateKeyPair();
    return desktop;
  }

  /** What the QR code carries. */
  async offer(): Promise<PairOffer> {
    return {
      secret: this.secret.slice(),
      desktopKey: await crypto.compressPublicKey(this.key.publicKey),
    };
  }

  count(step: Step): number {
    return this.calls.filter((s) => s === step).length;
  }

  /** The user typed the code the phone shows. */
  async confirm(typed: string, deviceId = "dev-AbC_123"): Promise<void> {
    assert.ok(this.revealed, "nothing was revealed yet");
    assert.equal(typed, this.revealed.sas, "the phone shows the code the desktop expects");
    this.outcome = {
      kind: "paired",
      deviceId,
      tag2: await pairDoneTag(crypto, this.authKey, {
        pairId: this.pairId,
        devicePub: this.revealed.devicePub,
        desktopPub: this.key.publicKey,
        deviceId,
      }),
    };
  }

  readonly transport = {
    post: async (path: string, body: unknown): Promise<PairHttpResult> => {
      const step = STEP_OF[path];
      assert.ok(step, `unexpected path ${path}`);
      this.calls.push(step);
      // What goes over the wire is JSON.
      const wire: unknown = JSON.parse(JSON.stringify(body));
      const intercepted = await this.intercept(step, this.count(step), wire);
      if (intercepted !== undefined) return intercepted;
      if (step === "start") return this.start(wire);
      if (step === "reveal") return this.reveal(wire);
      return this.poll(wire);
    },
  };

  private async start(body: unknown): Promise<PairHttpResult> {
    const parsed = parseRemotePairStartRequest(body);
    if (!parsed.ok) return err(400, parsed.error);
    const pairId = base64UrlDecodeExact(parsed.request.pairId, E2EE_PAIR_ID_BYTES);
    const commit = base64UrlDecodeExact(parsed.request.commit, E2EE_COMMIT_BYTES);
    const tag = base64UrlDecodeExact(parsed.request.tag, E2EE_TAG_BYTES);
    assert.ok(pairId && commit && tag);
    const authentic =
      constantTimeEqual(pairId, this.pairId) &&
      (await verifyPairStartTag(
        crypto,
        this.authKey,
        { pairId, commit, deviceName: parsed.request.deviceName, desktopPub: this.key.publicKey },
        tag,
      ));
    if (!authentic) return err(403, "invalid_code");
    if (this.bound && !constantTimeEqual(this.bound.commit, commit)) return err(409, "busy");
    this.bound ??= {
      commit,
      nd: await crypto.randomBytes(E2EE_PAIR_NONCE_BYTES),
      deviceName: parsed.request.deviceName,
    };
    return { status: 200, body: { ok: true, nd: base64UrlEncode(this.bound.nd) } };
  }

  private async reveal(body: unknown): Promise<PairHttpResult> {
    const request = parseRemotePairRevealRequest(body);
    if (!request) return err(400, "bad_request");
    const devicePub = base64UrlDecodeExact(request.devicePub, E2EE_PUBLIC_KEY_BYTES);
    const np = base64UrlDecodeExact(request.np, E2EE_PAIR_NONCE_BYTES);
    assert.ok(devicePub && np);
    if (!this.bound || request.pairId !== base64UrlEncode(this.pairId)) {
      return err(403, "invalid_code");
    }
    if (!(await verifyPairCommit(crypto, this.bound.commit, devicePub, np))) {
      return err(403, "invalid_code");
    }
    this.revealed ??= {
      devicePub,
      np,
      sas: await pairSas(crypto, this.authKey, {
        devicePub,
        desktopPub: this.key.publicKey,
        np,
        nd: this.bound.nd,
      }),
    };
    return { status: 200, body: { ok: true } };
  }

  private async poll(body: unknown): Promise<PairHttpResult> {
    const request = parseRemotePairPollRequest(body);
    if (!request) return err(400, "bad_request");
    const tag = base64UrlDecodeExact(request.tag, E2EE_TAG_BYTES);
    assert.ok(tag);
    if (!this.revealed) return err(403, "invalid_code");
    const authentic = await verifyPairPollTag(
      crypto,
      this.authKey,
      { pairId: this.pairId, devicePub: this.revealed.devicePub },
      tag,
    );
    if (!authentic) return err(403, "invalid_code");
    if (!this.outcome) return { status: 200, body: { ok: true, status: "pending" } };
    if (this.outcome.kind === "rejected") {
      return { status: 200, body: { ok: true, status: "rejected" } };
    }
    return {
      status: 200,
      body: {
        ok: true,
        status: "paired",
        deviceId: this.outcome.deviceId,
        tag2: base64UrlEncode(this.outcome.tag2),
      },
    };
  }
}

interface Run {
  desktop: FakeDesktop;
  store: ReturnType<typeof createMemoryStore>;
  keys: DeviceKeyStore;
  progress: PairingProgress[];
  clock: { now: number; sleeps: number[] };
  options: PairingOptions;
}

/** Everything one pairing needs, with a clock that only moves when the flow sleeps. */
async function setup(overrides: Partial<PairingOptions> = {}): Promise<Run> {
  const desktop = await FakeDesktop.create();
  const store = createMemoryStore();
  const keys = new DeviceKeyStore(store, { webcrypto });
  const progress: PairingProgress[] = [];
  const clock = { now: 5_000_000, sleeps: [] as number[] };
  const options: PairingOptions = {
    crypto,
    kind: "noble",
    offer: await desktop.offer(),
    deviceName: "Chrome on Android",
    transport: desktop.transport,
    keyStore: keys,
    onProgress: (p) => progress.push(p),
    now: () => clock.now,
    sleep: (ms) => {
      clock.sleeps.push(ms);
      clock.now += ms;
      return Promise.resolve();
    },
    ...overrides,
  };
  return { desktop, store, keys, progress, clock, options };
}

/** The user types the code the moment the phone shows it. */
function typeCodeAtOnce(run: Run): void {
  const { onProgress } = run.options;
  run.options.onProgress = (p) => {
    onProgress(p);
    if (p.step === "code") void run.desktop.confirm(p.code);
  };
}

async function assertNothingStored(run: Run): Promise<void> {
  assert.equal(run.store.size, 0);
  assert.deepEqual(await run.keys.load(), { status: "missing" });
}

describe("runPairing", () => {
  it("pairs: start, reveal, show the code, poll, verify, store", async () => {
    const run = await setup();
    let shown = "";
    run.desktop.intercept = async (step, nth) => {
      // The user has typed the code by the time of the fourth poll.
      if (step === "poll" && nth === 4) await run.desktop.confirm(shown);
      return undefined;
    };
    const { onProgress } = run.options;
    run.options.onProgress = (p) => {
      onProgress(p);
      if (p.step === "code") shown = p.code;
    };

    const outcome = await runPairing(run.options);
    assert.ok(outcome.ok);
    assert.deepEqual(run.desktop.calls, ["start", "reveal", "poll", "poll", "poll", "poll"]);
    assert.deepEqual(
      run.progress.map((p) => p.step),
      ["starting", "code"],
    );
    assert.match(shown, /^[0-9]{6}$/);
    assert.equal(shown, run.desktop.revealed?.sas);
    assert.equal(run.desktop.bound?.deviceName, "Chrome on Android");
    // One second between polls, and nothing held open.
    assert.deepEqual(run.clock.sleeps, [1000, 1000, 1000, 1000]);

    assert.equal(outcome.identity.deviceId, "dev-AbC_123");
    assert.deepEqual(outcome.identity.desktopPub, run.desktop.key.publicKey);
    assert.deepEqual(outcome.identity.devicePub, run.desktop.revealed?.devicePub);

    const loaded = await run.keys.load();
    assert.ok(loaded.status === "ok");
    assert.equal(loaded.identity.deviceId, "dev-AbC_123");
    assert.deepEqual(loaded.identity.desktopPub, run.desktop.key.publicKey);
    assert.deepEqual(loaded.identity.devicePub, outcome.identity.devicePub);
    // And the stored key is the one the desktop was shown.
    const peer = await crypto.generateKeyPair();
    assert.deepEqual(
      await crypto.ecdh(loaded.identity.deviceKey, peer.publicKey),
      await crypto.ecdh(peer.privateKey, outcome.identity.devicePub),
    );
  });

  it("makes a non-extractable key with the WebCrypto provider", async () => {
    const run = await setup({ crypto: webcrypto, kind: "webcrypto" });
    typeCodeAtOnce(run);
    const outcome = await runPairing(run.options);
    assert.ok(outcome.ok);
    assert.equal(outcome.identity.kind, "webcrypto");
    const key = webCryptoPrivateKeyOf(outcome.identity.deviceKey);
    assert.equal(key.extractable, false);
    const loaded = await run.keys.load();
    assert.ok(loaded.status === "ok");
    assert.equal(webCryptoPrivateKeyOf(loaded.identity.deviceKey), key);
  });

  it("uses a new key, nonce and code for every pairing", async () => {
    const a = await setup();
    typeCodeAtOnce(a);
    const first = await runPairing(a.options);
    const b = await setup();
    typeCodeAtOnce(b);
    const second = await runPairing(b.options);
    assert.ok(first.ok && second.ok);
    assert.notDeepEqual(first.identity.devicePub, second.identity.devicePub);
    assert.notDeepEqual(a.desktop.revealed?.np, b.desktop.revealed?.np);
  });

  it("stores nothing before the desktop has confirmed", async () => {
    const run = await setup();
    let polls = 0;
    run.desktop.intercept = async (step) => {
      if (step !== "poll") return undefined;
      polls += 1;
      assert.equal(run.store.size, 0, "no key in storage while the code is on screen");
      if (polls === 2) await run.desktop.confirm(run.desktop.revealed?.sas ?? "");
      return undefined;
    };
    assert.ok((await runPairing(run.options)).ok);
    assert.equal(run.store.size, 1);
  });

  it("sends the device name it signed, cut to what the desktop accepts", async () => {
    const long = `${"名".repeat(79)}😀tail`;
    const run = await setup({ deviceName: `  ${long}  ` });
    typeCodeAtOnce(run);
    assert.ok((await runPairing(run.options)).ok);
    // 79 characters, then an emoji that would end past 80 units: it is left out whole.
    assert.equal(run.desktop.bound?.deviceName, "名".repeat(79));
    assert.equal(pairDeviceName("  Pixel 9  "), "Pixel 9");
    assert.equal(pairDeviceName("x".repeat(200)).length, 80);
  });

  it("says expired when the desktop has no such offer", async () => {
    // The QR code is from an offer that has since been replaced.
    const run = await setup();
    run.options.offer = await (await FakeDesktop.create()).offer();
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "expired" });
    assert.deepEqual(run.desktop.calls, ["start"]);
    await assertNothingStored(run);
  });

  it("gets no further when the QR code names another desktop key", async () => {
    // Right secret, someone else's key in `dk`: the start tag covers the key.
    const run = await setup();
    const other = await crypto.generateKeyPair();
    run.options.offer = {
      secret: run.desktop.secret,
      desktopKey: await crypto.compressPublicKey(other.publicKey),
    };
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "expired" });
    assert.equal(run.desktop.bound, null);
    await assertNothingStored(run);
  });

  it("says expired when the offer dies while the code is on screen", async () => {
    const run = await setup();
    run.desktop.intercept = (step, nth) =>
      step === "poll" && nth === 4 ? err(403, "invalid_code") : undefined;
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "expired" });
    assert.equal(run.desktop.count("poll"), 4);
    await assertNothingStored(run);
  });

  it("gives up by itself once the offer cannot be alive any more", async () => {
    const run = await setup();
    const outcome = await runPairing(run.options);
    assert.deepEqual(outcome, { ok: false, reason: "expired" });
    // Every poll was answered `pending`; the phone stopped once the offer's
    // two minutes and the time a late result waits on the desktop were over.
    assert.equal(
      run.desktop.count("poll"),
      (REMOTE_PAIRING_TTL_MS + REMOTE_PAIRING_RESULT_GRACE_MS) / 1000,
    );
    await assertNothingStored(run);
  });

  it("still collects a pairing made in the offer's last second", async () => {
    const run = await setup();
    let shown = "";
    const { onProgress } = run.options;
    run.options.onProgress = (p) => {
      onProgress(p);
      if (p.step === "code") shown = p.code;
    };
    // The code is typed as the offer runs out: the desktop has made the device
    // by the time of the first poll after the two minutes.
    const firstLatePoll = REMOTE_PAIRING_TTL_MS / 1000 + 1;
    run.desktop.intercept = async (step, nth) => {
      if (step === "poll" && nth === firstLatePoll) await run.desktop.confirm(shown);
      return undefined;
    };
    const outcome = await runPairing(run.options);
    assert.ok(outcome.ok, "the phone must not drop a key the desktop has accepted");
    assert.equal(run.desktop.count("poll"), firstLatePoll);
    assert.equal((await run.keys.load()).status, "ok");
  });

  it("says rejected when the user cancels or mistypes on the desktop", async () => {
    const run = await setup();
    run.desktop.intercept = (step, nth) => {
      if (step === "poll" && nth === 2) run.desktop.outcome = { kind: "rejected" };
      return undefined;
    };
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "rejected" });
    await assertNothingStored(run);

    for (const step of ["start", "reveal", "poll"] as const) {
      const again = await setup();
      again.desktop.intercept = (s) => (s === step ? err(403, "rejected") : undefined);
      assert.deepEqual(await runPairing(again.options), { ok: false, reason: "rejected" }, step);
      await assertNothingStored(again);
    }
  });

  it("says rate limited", async () => {
    for (const step of ["start", "reveal", "poll"] as const) {
      const run = await setup();
      run.desktop.intercept = (s) => (s === step ? err(429, "rate_limited") : undefined);
      assert.deepEqual(await runPairing(run.options), { ok: false, reason: "rate_limited" }, step);
      await assertNothingStored(run);
    }
    // A proxy's own 429, with a body that is not ours.
    const run = await setup();
    run.desktop.intercept = () => ({ status: 429, body: null });
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "rate_limited" });
  });

  it("says busy when another device holds the offer", async () => {
    const run = await setup();
    run.desktop.bound = {
      commit: await crypto.randomBytes(32),
      nd: await crypto.randomBytes(32),
      deviceName: "Someone else",
    };
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "busy" });
    await assertNothingStored(run);
  });

  it("maps the desktop's other refusals", async () => {
    const cases: Array<[number, string, string]> = [
      [400, "unsupported_version", "outdated"],
      [400, "bad_request", "failed"],
      [403, "disabled", "disabled"],
      [403, "something_new", "failed"],
    ];
    for (const [status, error, reason] of cases) {
      const run = await setup();
      run.desktop.intercept = () => err(status, error);
      assert.deepEqual(await runPairing(run.options), { ok: false, reason }, error);
      await assertNothingStored(run);
    }
    // 200 without the nonce, or with one of the wrong size.
    for (const body of [{ ok: true }, { ok: true, nd: "AAAA" }, { ok: true, nd: 7 }]) {
      const run = await setup();
      run.desktop.intercept = (step) => (step === "start" ? { status: 200, body } : undefined);
      assert.deepEqual(await runPairing(run.options), { ok: false, reason: "failed" });
      assert.deepEqual(run.desktop.calls, ["start"]);
    }
    // A poll status this page does not know.
    const run = await setup();
    run.desktop.intercept = (step) =>
      step === "poll" ? { status: 200, body: { ok: true, status: "later" } } : undefined;
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "failed" });
  });

  it("says network when the computer does not answer", async () => {
    for (const answer of [null, { status: 502, body: null }] as PairHttpResult[]) {
      const run = await setup();
      run.desktop.intercept = () => answer;
      assert.deepEqual(await runPairing(run.options), { ok: false, reason: "network" });
      assert.deepEqual(run.desktop.calls, ["start", "start", "start"]);
      await assertNothingStored(run);
    }
    const run = await setup();
    run.desktop.intercept = (step) => (step === "reveal" ? null : undefined);
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "network" });
    assert.deepEqual(run.desktop.calls, ["start", "reveal", "reveal", "reveal"]);
  });

  it("asks again after a lost request, and gets the same answers", async () => {
    const run = await setup();
    typeCodeAtOnce(run);
    const nds: unknown[] = [];
    const real = run.desktop.transport.post;
    // The first start and the first reveal reach the desktop but their answers are lost.
    const lost = new Set(["start", "reveal"]);
    run.options.transport = {
      post: async (path, body) => {
        const result = await real(path, body);
        const step = STEP_OF[path] ?? "";
        if (step === "start" && result) nds.push((result.body as { nd: unknown }).nd);
        if (lost.delete(step)) return null;
        return result;
      },
    };
    const outcome = await runPairing(run.options);
    assert.ok(outcome.ok);
    assert.deepEqual(run.desktop.calls, ["start", "start", "reveal", "reveal", "poll"]);
    assert.equal(nds.length, 2);
    assert.equal(nds[0], nds[1]);
  });

  it("keeps polling through a patch of no network", async () => {
    const run = await setup();
    run.desktop.intercept = async (step, nth) => {
      if (step !== "poll") return undefined;
      if (nth <= 5) return nth % 2 ? null : { status: 503, body: null };
      if (nth === 7) await run.desktop.confirm(run.desktop.revealed?.sas ?? "");
      return undefined;
    };
    assert.ok((await runPairing(run.options)).ok);
    assert.equal(run.desktop.count("poll"), 7);
  });

  it("says network when the computer stays away until the offer is gone", async () => {
    const run = await setup();
    run.desktop.intercept = (step) => (step === "poll" ? null : undefined);
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "network" });
    await assertNothingStored(run);
  });

  it("refuses a final answer that does not come from the QR code's desktop", async () => {
    const impostor = await crypto.generateKeyPair();
    type Forge = (run: Run, devicePub: Uint8Array) => Promise<Record<string, unknown>>;
    const tag = (
      run: Run,
      fields: { desktopPub?: Uint8Array; deviceId?: string },
      pub: Uint8Array,
    ) =>
      pairDoneTag(crypto, run.desktop.authKey, {
        pairId: run.desktop.pairId,
        devicePub: pub,
        desktopPub: fields.desktopPub ?? run.desktop.key.publicKey,
        deviceId: fields.deviceId ?? "dev-1",
      });
    const forgeries: Record<string, Forge> = {
      "tag2 over another desktop key": async (run, pub) => ({
        deviceId: "dev-1",
        tag2: base64UrlEncode(await tag(run, { desktopPub: impostor.publicKey }, pub)),
      }),
      "tag2 over another device id": async (run, pub) => ({
        deviceId: "dev-2",
        tag2: base64UrlEncode(await tag(run, { deviceId: "dev-1" }, pub)),
      }),
      "tag2 over another device key": async (run) => ({
        deviceId: "dev-1",
        tag2: base64UrlEncode(await tag(run, {}, impostor.publicKey)),
      }),
      "tag2 made without the QR code's secret": async (run, pub) => ({
        deviceId: "dev-1",
        tag2: base64UrlEncode(
          await pairDoneTag(crypto, await crypto.randomBytes(32), {
            pairId: run.desktop.pairId,
            devicePub: pub,
            desktopPub: run.desktop.key.publicKey,
            deviceId: "dev-1",
          }),
        ),
      }),
      "one flipped bit": async (run, pub) => {
        const good = await tag(run, {}, pub);
        good[31] = (good[31] ?? 0) ^ 1;
        return { deviceId: "dev-1", tag2: base64UrlEncode(good) };
      },
      "a short tag": async (run, pub) => ({
        deviceId: "dev-1",
        tag2: base64UrlEncode((await tag(run, {}, pub)).slice(0, 16)),
      }),
      "no tag": () => Promise.resolve({ deviceId: "dev-1" }),
      "a device id that is not one": async (run, pub) => ({
        deviceId: "dev 1",
        tag2: base64UrlEncode(await tag(run, {}, pub)),
      }),
      "no device id": async (run, pub) => ({ tag2: base64UrlEncode(await tag(run, {}, pub)) }),
    };
    for (const [name, forge] of Object.entries(forgeries)) {
      const run = await setup();
      const real = run.desktop.transport.post;
      run.options.transport = {
        post: async (path, body) => {
          if (STEP_OF[path] !== "poll") return real(path, body);
          assert.ok(run.desktop.revealed);
          const fields = await forge(run, run.desktop.revealed.devicePub);
          return { status: 200, body: { ok: true, status: "paired", ...fields } };
        },
      };
      assert.deepEqual(await runPairing(run.options), { ok: false, reason: "wrong_desktop" }, name);
      await assertNothingStored(run);
    }

    // The same answer with the right tag is accepted: the cases above fail on the tag alone.
    const run = await setup();
    const real = run.desktop.transport.post;
    run.options.transport = {
      post: async (path, body) => {
        if (STEP_OF[path] !== "poll") return real(path, body);
        assert.ok(run.desktop.revealed);
        const tag2 = base64UrlEncode(await tag(run, {}, run.desktop.revealed.devicePub));
        return { status: 200, body: { ok: true, status: "paired", deviceId: "dev-1", tag2 } };
      },
    };
    assert.ok((await runPairing(run.options)).ok);
  });

  it("rejects a link whose desktop key is not a point on the curve", async () => {
    const run = await setup();
    const offCurve = new Uint8Array(33).fill(0xff);
    offCurve[0] = 0x02;
    for (const desktopKey of [offCurve, new Uint8Array(33), new Uint8Array(10)]) {
      run.options.offer = { secret: run.desktop.secret, desktopKey };
      assert.deepEqual(await runPairing(run.options), { ok: false, reason: "invalid_link" });
    }
    run.options.offer = {
      secret: new Uint8Array(8),
      desktopKey: (await run.desktop.offer()).desktopKey,
    };
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "invalid_link" });
    assert.deepEqual(run.desktop.calls, []);
    await assertNothingStored(run);
  });

  it("does not start when the browser cannot store a key", async () => {
    const run = await setup();
    run.options.keyStore = {
      probe: () => Promise.resolve(false),
      save: run.keys.save.bind(run.keys),
    };
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "storage" });
    // The desktop never heard of it, so no device is left behind there.
    assert.deepEqual(run.desktop.calls, []);
  });

  it("says storage when saving fails after all", async () => {
    const run = await setup();
    typeCodeAtOnce(run);
    run.options.keyStore = {
      probe: () => Promise.resolve(true),
      save: () => Promise.reject(new Error("QuotaExceededError")),
    };
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "storage" });
    await assertNothingStored(run);
  });

  it("stops when cancelled and stores nothing", async () => {
    const run = await setup();
    const signal = { aborted: false };
    run.options.signal = signal;
    run.desktop.intercept = (step, nth) => {
      if (step === "poll" && nth === 3) signal.aborted = true;
      return undefined;
    };
    assert.deepEqual(await runPairing(run.options), { ok: false, reason: "cancelled" });
    assert.equal(run.desktop.count("poll"), 3);
    await assertNothingStored(run);
  });

  it("finishes a pairing the desktop has already made, even if cancelled just then", async () => {
    const run = await setup();
    const signal = { aborted: false };
    run.options.signal = signal;
    run.desktop.intercept = async (step, nth) => {
      if (step === "poll" && nth === 2) {
        signal.aborted = true;
        await run.desktop.confirm(run.desktop.revealed?.sas ?? "");
      }
      return undefined;
    };
    assert.ok((await runPairing(run.options)).ok);
    assert.equal(run.store.size, 1);
  });

  it("leaves an earlier pairing's keys alone when a new one fails", async () => {
    const first = await setup();
    typeCodeAtOnce(first);
    const paired = await runPairing(first.options);
    assert.ok(paired.ok);

    const second = await setup({ keyStore: first.keys });
    second.desktop.intercept = (step) => (step === "poll" ? err(403, "rejected") : undefined);
    assert.deepEqual(await runPairing(second.options), { ok: false, reason: "rejected" });
    const loaded = await first.keys.load();
    assert.ok(loaded.status === "ok");
    assert.equal(loaded.identity.deviceId, paired.identity.deviceId);
  });
});
