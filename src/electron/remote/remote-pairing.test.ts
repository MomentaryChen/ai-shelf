import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import {
  E2EE_INSECURE_SESSION_IDLE_MS,
  E2EE_PAIR_NONCE_BYTES,
  E2EE_PAIR_SECRET_BYTES,
  E2EE_SAS_MAX_ATTEMPTS,
  base64UrlDecode,
  base64UrlDecodeExact,
  base64UrlEncode,
  derivePairingKeys,
  pairCommit,
  pairPollTag,
  pairSas,
  pairStartTag,
  verifyPairDoneTag,
  type E2eeKeyPair,
} from "../../shared/remote-e2ee.js";
import {
  REMOTE_PAIRING_RESULT_GRACE_MS,
  REMOTE_PAIRING_TTL_MS,
  REMOTE_SESSION_IDLE_MS,
  type RemotePairPollRequest,
  type RemotePairRevealRequest,
  type RemotePairStartRequest,
} from "../../shared/remote-protocol.js";
import { nodeE2eeCrypto, nodeGenerateKeyPair } from "./e2ee-node.js";
import {
  REMOTE_LAST_SEEN_SAVE_INTERVAL_MS,
  REMOTE_MAX_DEVICES,
  REMOTE_PAIR_FAILURE_WINDOW_MS,
  REMOTE_PAIR_MAX_FAILURES_PER_WINDOW,
  RemoteAuth,
  deviceNameFromUserAgent,
  type RemoteDeviceRecord,
  type RemotePairPollResult,
} from "./remote-pairing.js";

const crypto = nodeE2eeCrypto;

const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

const SECURE = { userAgent: ANDROID_CHROME, insecureContext: false };

/** What a phone holds after reading the QR code. */
interface Scan {
  pairId: Uint8Array;
  authKey: Uint8Array;
  desktopPub: Uint8Array;
  expiresAt: number;
}

/** One phone's side of a pairing: its key, its nonce and the three requests. */
interface Phone {
  key: E2eeKeyPair;
  np: Uint8Array;
  start: RemotePairStartRequest;
  reveal: RemotePairRevealRequest;
  poll: RemotePairPollRequest;
  sas(nd: Uint8Array): Promise<string>;
}

async function makePhone(scan: Scan, deviceName = ""): Promise<Phone> {
  const key = await crypto.generateKeyPair();
  const np = await crypto.randomBytes(E2EE_PAIR_NONCE_BYTES);
  const commit = await pairCommit(crypto, key.publicKey, np);
  const { pairId, authKey, desktopPub } = scan;
  const tag = await pairStartTag(crypto, authKey, { pairId, commit, deviceName, desktopPub });
  const pollTag = await pairPollTag(crypto, authKey, { pairId, devicePub: key.publicKey });
  return {
    key,
    np,
    start: {
      v: 2,
      pairId: base64UrlEncode(pairId),
      commit: base64UrlEncode(commit),
      deviceName,
      tag: base64UrlEncode(tag),
    },
    reveal: {
      pairId: base64UrlEncode(pairId),
      devicePub: base64UrlEncode(key.publicKey),
      np: base64UrlEncode(np),
    },
    poll: { pairId: base64UrlEncode(pairId), tag: base64UrlEncode(pollTag) },
    sas: (nd) => pairSas(crypto, authKey, { devicePub: key.publicKey, desktopPub, np, nd }),
  };
}

function wrongSas(sas: string): string {
  return sas === "000000" ? "000001" : "000000";
}

type Paired = Extract<RemotePairPollResult, { status: "paired" }>;

function harness(initial: RemoteDeviceRecord[] = []) {
  const desktop = nodeGenerateKeyPair();
  const state = { now: 1_000_000, saves: [] as RemoteDeviceRecord[][], prompts: 0 };
  const dropped: string[][] = [];
  const auth = new RemoteAuth({
    load: () => initial,
    save: (devices) => state.saves.push(devices),
    now: () => state.now,
    desktopPublicKey: () => desktop.publicKey,
    onDropped: (ids) => dropped.push(ids),
    onPairingChanged: () => {
      state.prompts += 1;
    },
  });

  /** Make an offer and read its QR code like a phone would. */
  const scan = async (): Promise<Scan> => {
    const offer = await auth.createPairingOffer();
    const secret = base64UrlDecodeExact(offer.secret, E2EE_PAIR_SECRET_BYTES);
    assert.ok(secret);
    const keys = await derivePairingKeys(crypto, secret);
    const desktopPub = await crypto.decompressPublicKey(base64UrlDecode(offer.desktopKey));
    return { ...keys, desktopPub, expiresAt: offer.expiresAt };
  };

  /** Start and reveal; returns the code both sides now hold. */
  const reveal = async (phone: Phone, info = SECURE): Promise<string> => {
    const started = await auth.pairStart(phone.start, info);
    assert.ok(started.ok);
    assert.deepEqual(await auth.pairReveal(phone.reveal, info), { ok: true });
    return phone.sas(started.nd);
  };

  /** The whole pairing, with the user typing the right code. */
  const pair = async (userAgent = ANDROID_CHROME, deviceName = "", insecureContext = false) => {
    const scanned = await scan();
    const phone = await makePhone(scanned, deviceName);
    const sas = await reveal(phone, { userAgent, insecureContext });
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
    const polled = await auth.pairPoll(phone.poll);
    assert.ok(polled.ok && polled.status === "paired");
    const device = auth.listDevices().find((d) => d.id === polled.deviceId);
    assert.ok(device);
    return { token: polled.token, device, phone, scanned, polled };
  };

  return { auth, state, desktop, dropped, scan, reveal, pair };
}

describe("RemoteAuth pairing", () => {
  it("offers a 32-byte secret and the compressed desktop key, for the TTL", async () => {
    const { auth, state, desktop } = harness();
    const offer = await auth.createPairingOffer();
    assert.match(offer.secret, /^[A-Za-z0-9_-]{43}$/);
    assert.match(offer.desktopKey, /^[A-Za-z0-9_-]{44}$/);
    assert.deepEqual(
      await crypto.decompressPublicKey(base64UrlDecode(offer.desktopKey)),
      desktop.publicKey,
    );
    assert.equal(offer.expiresAt, state.now + REMOTE_PAIRING_TTL_MS);
  });

  it("pairs: start, reveal, the typed code, poll", async () => {
    const { auth, state, desktop, scan } = harness();
    const scanned = await scan();
    const phone = await makePhone(scanned, "My Pixel");

    const started = await auth.pairStart(phone.start, SECURE);
    assert.ok(started.ok);
    assert.equal(started.nd.length, E2EE_PAIR_NONCE_BYTES);
    assert.equal(auth.pendingPairing(), null, "nothing to confirm before the reveal");

    assert.deepEqual(await auth.pairReveal(phone.reveal, SECURE), { ok: true });
    assert.deepEqual(auth.pendingPairing(), {
      deviceName: "My Pixel",
      userAgent: "Chrome on Android",
      attemptsLeft: E2EE_SAS_MAX_ATTEMPTS,
      insecureContext: false,
    });
    assert.equal(state.prompts, 1);

    // Poll before confirm.
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: true, status: "pending" });
    assert.equal(auth.listDevices().length, 0);

    assert.deepEqual(await auth.confirmPairing(await phone.sas(started.nd)), { result: "paired" });
    assert.equal(auth.pendingPairing(), null);

    const polled = await auth.pairPoll(phone.poll);
    assert.ok(polled.ok && polled.status === "paired");
    assert.match(polled.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(
      await verifyPairDoneTag(
        crypto,
        scanned.authKey,
        {
          pairId: scanned.pairId,
          devicePub: phone.key.publicKey,
          desktopPub: desktop.publicKey,
          deviceId: polled.deviceId,
        },
        polled.tag2,
      ),
      true,
    );

    const [device] = auth.listDevices();
    assert.equal(device.id, polled.deviceId);
    assert.equal(device.name, "My Pixel");
    assert.equal(device.tokenHash, createHash("sha256").update(polled.token).digest("hex"));
    assert.equal(device.devicePub, base64UrlEncode(phone.key.publicKey));
    assert.equal(device.insecureContext, false);
    assert.equal(state.saves.length, 1);
    assert.equal(JSON.stringify(state.saves).includes(polled.token), false);
    assert.equal(auth.authenticate(polled.token)?.id, device.id);
  });

  it("answers a repeat of each step the same way, and creates the device once", async () => {
    const { auth, state, scan } = harness();
    const phone = await makePhone(await scan());

    const first = await auth.pairStart(phone.start, SECURE);
    const again = await auth.pairStart(phone.start, SECURE);
    assert.ok(first.ok && again.ok);
    assert.deepEqual(again.nd, first.nd);

    assert.deepEqual(await auth.pairReveal(phone.reveal, SECURE), { ok: true });
    assert.deepEqual(await auth.pairReveal(phone.reveal, SECURE), { ok: true });
    assert.equal(state.prompts, 1, "the dialog is raised once");

    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: true, status: "pending" });
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: true, status: "pending" });

    const sas = await phone.sas(first.nd);
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
    assert.deepEqual(await auth.confirmPairing(sas), { result: "none" });

    const polled: Paired[] = [];
    for (let i = 0; i < 3; i++) {
      const result = await auth.pairPoll(phone.poll);
      assert.ok(result.ok && result.status === "paired");
      polled.push(result);
    }
    assert.deepEqual(polled[1], polled[0]);
    assert.deepEqual(polled[2], polled[0]);

    // A phone that lost an answer can run the earlier steps again too.
    const late = await auth.pairStart(phone.start, SECURE);
    assert.ok(late.ok);
    assert.deepEqual(late.nd, first.nd);
    assert.deepEqual(await auth.pairReveal(phone.reveal, SECURE), { ok: true });

    assert.equal(auth.listDevices().length, 1);
    assert.equal(state.saves.length, 1);
  });

  it("refuses a wrong tag without binding the offer", async () => {
    const { auth, scan, reveal } = harness();
    const scanned = await scan();
    const phone = await makePhone(scanned);
    // Someone who saw the pairId on the wire but never the QR code.
    const outsider = await makePhone({ ...scanned, authKey: new Uint8Array(32) });

    assert.deepEqual(await auth.pairStart(outsider.start, SECURE), {
      ok: false,
      error: "invalid_code",
    });
    // A valid tag does not cover another commit or another name.
    assert.deepEqual(
      await auth.pairStart({ ...phone.start, commit: outsider.start.commit }, SECURE),
      { ok: false, error: "invalid_code" },
    );
    assert.deepEqual(await auth.pairStart({ ...phone.start, deviceName: "Other" }, SECURE), {
      ok: false,
      error: "invalid_code",
    });
    assert.deepEqual(await auth.pairReveal(outsider.reveal, SECURE), {
      ok: false,
      error: "invalid_code",
    });

    const sas = await reveal(phone);
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
  });

  it("refuses a second commit while the offer is bound", async () => {
    const { auth, scan, reveal } = harness();
    const scanned = await scan();
    const first = await makePhone(scanned, "First");
    // Someone else who photographed the same QR code.
    const second = await makePhone(scanned, "Second");

    assert.equal((await auth.pairStart(first.start, SECURE)).ok, true);
    assert.deepEqual(await auth.pairStart(second.start, SECURE), { ok: false, error: "busy" });
    assert.deepEqual(await auth.pairReveal(second.reveal, SECURE), {
      ok: false,
      error: "invalid_code",
    });
    assert.equal(auth.pendingPairing(), null);

    const sas = await reveal(first);
    assert.equal(auth.pendingPairing()?.deviceName, "First");
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
    assert.deepEqual(await auth.pairStart(second.start, SECURE), { ok: false, error: "busy" });
  });

  it("refuses a reveal that does not open the commit", async () => {
    const { auth, state, scan } = harness();
    const scanned = await scan();
    const phone = await makePhone(scanned);
    const other = await makePhone(scanned);
    const started = await auth.pairStart(phone.start, SECURE);
    assert.ok(started.ok);

    for (const reveal of [
      { ...phone.reveal, devicePub: other.reveal.devicePub },
      { ...phone.reveal, np: other.reveal.np },
      other.reveal,
    ]) {
      assert.deepEqual(await auth.pairReveal(reveal, SECURE), { ok: false, error: "invalid_code" });
    }
    assert.equal(auth.pendingPairing(), null);
    assert.equal(state.prompts, 0);

    // The mismatches did not use the offer up.
    assert.deepEqual(await auth.pairReveal(phone.reveal, SECURE), { ok: true });
    assert.deepEqual(await auth.confirmPairing(await phone.sas(started.nd)), { result: "paired" });
  });

  it("refuses a reveal or a poll that comes out of order", async () => {
    const { auth, scan, reveal } = harness();
    const scanned = await scan();
    const phone = await makePhone(scanned);
    assert.deepEqual(await auth.pairReveal(phone.reveal, SECURE), {
      ok: false,
      error: "invalid_code",
    });
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: false, error: "invalid_code" });
    assert.equal((await auth.pairStart(phone.start, SECURE)).ok, true);
    // Before the reveal the desktop has no device key to check a poll against.
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: false, error: "invalid_code" });

    await reveal(phone);
    const stranger = await makePhone(scanned);
    assert.deepEqual(await auth.pairPoll(stranger.poll), { ok: false, error: "invalid_code" });
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: true, status: "pending" });
  });

  it("consumes the offer after three wrong codes", async () => {
    const { auth, state, scan, reveal } = harness();
    const scanned = await scan();
    const phone = await makePhone(scanned);
    const sas = await reveal(phone);
    const wrong = wrongSas(sas);

    assert.deepEqual(await auth.confirmPairing(wrong), { result: "wrong", attemptsLeft: 2 });
    assert.equal(auth.pendingPairing()?.attemptsLeft, 2);
    assert.deepEqual(await auth.confirmPairing(wrong), { result: "wrong", attemptsLeft: 1 });
    assert.deepEqual(await auth.confirmPairing(wrong), { result: "rejected" });
    assert.equal(auth.pendingPairing(), null);
    assert.equal(state.prompts, 4, "raised once, then updated after each wrong code");

    // The right code is too late now.
    assert.deepEqual(await auth.confirmPairing(sas), { result: "none" });
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: true, status: "rejected" });
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: true, status: "rejected" });
    assert.deepEqual(await auth.pairStart(phone.start, SECURE), { ok: false, error: "rejected" });
    assert.deepEqual(await auth.pairReveal(phone.reveal, SECURE), {
      ok: false,
      error: "rejected",
    });
    assert.equal(auth.listDevices().length, 0);
    assert.equal(state.saves.length, 0);
  });

  it("does not count input that is not six digits", async () => {
    const { auth, scan, reveal } = harness();
    const phone = await makePhone(await scan());
    const sas = await reveal(phone);
    const bad: unknown[] = [
      "",
      "12345",
      "1234567",
      "12345a",
      " 12345",
      "１２３４５６",
      null,
      123456,
    ];
    for (const typed of bad) {
      assert.deepEqual(await auth.confirmPairing(typed), { result: "bad_input", attemptsLeft: 3 });
    }
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
  });

  it("confirms nothing when no device is waiting", async () => {
    const { auth, scan } = harness();
    assert.deepEqual(await auth.confirmPairing("123456"), { result: "none" });
    const phone = await makePhone(await scan());
    await auth.pairStart(phone.start, SECURE);
    assert.deepEqual(await auth.confirmPairing("123456"), { result: "none" });
  });

  it("cancel rejects a waiting device and kills an unused offer", async () => {
    const { auth, state, scan, reveal } = harness();
    const unused = await makePhone(await scan());
    await auth.cancelPairing();
    assert.deepEqual(await auth.pairStart(unused.start, SECURE), {
      ok: false,
      error: "invalid_code",
    });

    const phone = await makePhone(await scan());
    const sas = await reveal(phone);
    const prompts = state.prompts;
    await auth.cancelPairing();
    assert.equal(state.prompts, prompts + 1);
    assert.equal(auth.pendingPairing(), null);
    assert.deepEqual(await auth.confirmPairing(sas), { result: "none" });
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: true, status: "rejected" });
    assert.equal(auth.listDevices().length, 0);
  });

  it("cancel leaves a finished pairing retrievable", async () => {
    const { auth, pair } = harness();
    const { phone, polled } = await pair();
    await auth.cancelPairing();
    assert.deepEqual(await auth.pairPoll(phone.poll), polled);
    assert.equal(auth.listDevices().length, 1);
  });

  it("an offer dies at its expiry, whatever state it is in", async () => {
    const { auth, state, scan, reveal } = harness();
    const unused = await scan();
    const late = await makePhone(unused);
    state.now = unused.expiresAt;
    assert.deepEqual(await auth.pairStart(late.start, SECURE), {
      ok: false,
      error: "invalid_code",
    });

    const waiting = await scan();
    const phone = await makePhone(waiting);
    const sas = await reveal(phone);
    state.now = waiting.expiresAt - 1;
    assert.notEqual(auth.pendingPairing(), null);
    state.now = waiting.expiresAt;
    assert.equal(auth.pendingPairing(), null);
    assert.deepEqual(await auth.confirmPairing(sas), { result: "none" });
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: false, error: "invalid_code" });
    assert.equal(auth.listDevices().length, 0);
  });

  it("keeps a paired result for 30 s past the offer's expiry, and no longer", async () => {
    const { auth, state, pair } = harness();
    const { phone, scanned, polled } = await pair();
    state.now = scanned.expiresAt - 1;
    assert.deepEqual(await auth.pairPoll(phone.poll), polled);
    state.now = scanned.expiresAt + REMOTE_PAIRING_RESULT_GRACE_MS - 1;
    assert.deepEqual(await auth.pairPoll(phone.poll), polled);
    state.now = scanned.expiresAt + REMOTE_PAIRING_RESULT_GRACE_MS;
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: false, error: "invalid_code" });
    // The device itself is paired for good.
    assert.equal(auth.authenticate(polled.token)?.id, polled.deviceId);
  });

  it("hands over a pairing typed in the offer's last second to a poll that comes after it", async () => {
    const { auth, state, scan, reveal } = harness();
    const scanned = await scan();
    const phone = await makePhone(scanned);
    const sas = await reveal(phone);
    state.now = scanned.expiresAt - 1;
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: true, status: "pending" });
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });

    // The phone's next poll is a second later, after the expiry.
    state.now = scanned.expiresAt + 999;
    const polled = await auth.pairPoll(phone.poll);
    assert.ok(polled.ok && polled.status === "paired");
    assert.equal(auth.authenticate(polled.token)?.id, polled.deviceId);
    assert.equal(auth.listDevices().length, 1);
  });

  it("past the expiry gives the result to nothing but the same poll proof", async () => {
    const { auth, state, pair, scan } = harness();
    const { phone, scanned } = await pair();
    state.now = scanned.expiresAt + 1;

    // Not to a poll with another tag, and not to the other steps.
    const stranger = await makePhone(scanned);
    assert.deepEqual(await auth.pairPoll(stranger.poll), { ok: false, error: "invalid_code" });
    assert.deepEqual(await auth.pairStart(phone.start, SECURE), {
      ok: false,
      error: "invalid_code",
    });
    assert.deepEqual(await auth.pairReveal(phone.reveal, SECURE), {
      ok: false,
      error: "invalid_code",
    });
    // Nor is there anything left to type a code for.
    assert.equal(auth.pendingPairing(), null);
    assert.deepEqual(await auth.confirmPairing("000000"), { result: "none" });
    const polled = await auth.pairPoll(phone.poll);
    assert.ok(polled.ok && polled.status === "paired");

    // A new offer ends the wait at once.
    await scan();
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: false, error: "invalid_code" });
  });

  it("does not keep a pending or rejected offer past its expiry", async () => {
    const waiting = harness();
    const scanned = await waiting.scan();
    const phone = await makePhone(scanned);
    await waiting.reveal(phone);
    waiting.state.now = scanned.expiresAt;
    assert.deepEqual(await waiting.auth.pairPoll(phone.poll), {
      ok: false,
      error: "invalid_code",
    });

    const refused = harness();
    const scanned2 = await refused.scan();
    const phone2 = await makePhone(scanned2);
    await refused.reveal(phone2);
    await refused.auth.cancelPairing();
    assert.deepEqual(await refused.auth.pairPoll(phone2.poll), { ok: true, status: "rejected" });
    refused.state.now = scanned2.expiresAt;
    assert.deepEqual(await refused.auth.pairPoll(phone2.poll), {
      ok: false,
      error: "invalid_code",
    });
  });

  it("a new offer replaces the earlier one", async () => {
    const { auth, state, scan, reveal } = harness();
    const first = await makePhone(await scan());
    await reveal(first);
    assert.notEqual(auth.pendingPairing(), null);
    const prompts = state.prompts;

    const second = await makePhone(await scan());
    assert.equal(auth.pendingPairing(), null);
    assert.equal(state.prompts, prompts + 1);
    assert.deepEqual(await auth.pairPoll(first.poll), { ok: false, error: "invalid_code" });
    const sas = await reveal(second);
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
  });

  it("answers bad_request for fields of the wrong size", async () => {
    const { auth, scan } = harness();
    const phone = await makePhone(await scan());
    const short = base64UrlEncode(new Uint8Array(8));
    for (const start of [
      { ...phone.start, pairId: short },
      { ...phone.start, commit: short },
      { ...phone.start, tag: `${phone.start.tag}A` },
      { ...phone.start, pairId: "!".repeat(22) },
    ]) {
      assert.deepEqual(await auth.pairStart(start, SECURE), { ok: false, error: "bad_request" });
    }
    assert.deepEqual(await auth.pairReveal({ ...phone.reveal, np: short }, SECURE), {
      ok: false,
      error: "bad_request",
    });
    assert.deepEqual(await auth.pairPoll({ ...phone.poll, tag: short }), {
      ok: false,
      error: "bad_request",
    });
    assert.equal((await auth.pairStart(phone.start, SECURE)).ok, true);
  });

  it("records a device paired over plain HTTP, whichever step said so", async () => {
    const { auth, pair, scan } = harness();
    assert.equal((await pair(ANDROID_CHROME, "", true)).device.insecureContext, true);
    assert.equal((await pair(ANDROID_CHROME, "", false)).device.insecureContext, false);

    const phone = await makePhone(await scan());
    const started = await auth.pairStart(phone.start, SECURE);
    assert.ok(started.ok);
    await auth.pairReveal(phone.reveal, { insecureContext: true });
    assert.equal(auth.pendingPairing()?.insecureContext, true);
    await auth.confirmPairing(await phone.sas(started.nd));
    const polled = await auth.pairPoll(phone.poll);
    assert.ok(polled.ok && polled.status === "paired");
    assert.equal(polled.insecureContext, true);
  });
});

describe("RemoteAuth requests that fail authentication", () => {
  it("cannot burn a live offer or block the right phone", async () => {
    const { auth, scan, reveal } = harness();
    const scanned = await scan();
    const phone = await makePhone(scanned);
    const outsider = await makePhone({ ...scanned, authKey: new Uint8Array(32) });
    for (let i = 0; i < REMOTE_PAIR_MAX_FAILURES_PER_WINDOW * 3; i++) {
      const result =
        i % 3 === 0
          ? await auth.pairStart(outsider.start, SECURE)
          : i % 3 === 1
            ? await auth.pairReveal(outsider.reveal, SECURE)
            : await auth.pairPoll(outsider.poll);
      assert.equal(result.ok, false);
    }
    const sas = await reveal(phone);
    assert.deepEqual(await auth.pairPoll(phone.poll), { ok: true, status: "pending" });
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
    assert.equal(auth.listDevices().length, 1);
  });

  it("answers rate_limited once the window is full, and invalid_code again after it", async () => {
    const { auth, state, scan } = harness();
    const scanned = await scan();
    const outsider = await makePhone({ ...scanned, authKey: new Uint8Array(32) });
    for (let i = 0; i < REMOTE_PAIR_MAX_FAILURES_PER_WINDOW; i++) {
      assert.deepEqual(await auth.pairStart(outsider.start, SECURE), {
        ok: false,
        error: "invalid_code",
      });
    }
    assert.deepEqual(await auth.pairStart(outsider.start, SECURE), {
      ok: false,
      error: "rate_limited",
    });
    assert.deepEqual(await auth.pairPoll(outsider.poll), { ok: false, error: "rate_limited" });

    // Refused attempts are not recorded, so retrying does not extend the window.
    state.now += REMOTE_PAIR_FAILURE_WINDOW_MS;
    assert.deepEqual(await auth.pairStart(outsider.start, SECURE), {
      ok: false,
      error: "invalid_code",
    });
  });

  it("lets a fresh offer through while the window is full", async () => {
    const { auth, scan, reveal } = harness();
    const outsider = await makePhone({ ...(await scan()), authKey: new Uint8Array(32) });
    for (let i = 0; i <= REMOTE_PAIR_MAX_FAILURES_PER_WINDOW; i++) {
      await auth.pairStart(outsider.start, SECURE);
    }
    const phone = await makePhone(await scan());
    const sas = await reveal(phone);
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
  });
});

describe("RemoteAuth dropped devices", () => {
  it("reports a device that idled out", async () => {
    const { auth, state, dropped, pair } = harness();
    const { device } = await pair();
    state.now += REMOTE_SESSION_IDLE_MS + 1;
    assert.equal(auth.listDevices().length, 0);
    assert.deepEqual(dropped, [[device.id]]);
  });

  it("gives a device paired over plain HTTP seven days instead of thirty", async () => {
    const { auth, state, dropped, pair } = harness();
    const insecure = await pair(ANDROID_CHROME, "Lan phone", true);
    const secure = await pair(IPHONE_SAFARI, "Tunnel phone", false);
    assert.equal(E2EE_INSECURE_SESSION_IDLE_MS, 7 * 24 * 60 * 60_000);

    state.now = insecure.device.lastSeenAt + E2EE_INSECURE_SESSION_IDLE_MS;
    assert.equal(auth.listDevices().length, 2);
    state.now += 1;
    assert.deepEqual(
      auth.listDevices().map((d) => d.id),
      [secure.device.id],
    );
    assert.deepEqual(dropped, [[insecure.device.id]]);
    assert.equal(auth.authenticate(insecure.token), null);
  });

  it("keeps a device alive while its socket is touched", async () => {
    const { auth, state, pair } = harness();
    const { device } = await pair();
    state.now += REMOTE_SESSION_IDLE_MS - 1;
    auth.touch(device.id);
    state.now += REMOTE_SESSION_IDLE_MS - 1;
    assert.equal(auth.listDevices().length, 1);
  });
});

describe("RemoteAuth sessions", () => {
  it("authenticates the issued token and nothing else", async () => {
    const { auth, pair } = harness();
    const { token, device } = await pair();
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

  it("a token alone does not count as the device being seen", async () => {
    const { auth, state, pair } = harness();
    const { token, device } = await pair();
    const saves = state.saves.length;

    state.now += REMOTE_LAST_SEEN_SAVE_INTERVAL_MS * 5;
    assert.equal(auth.authenticate(token)?.lastSeenAt, device.lastSeenAt);
    assert.equal(auth.listDevices()[0].lastSeenAt, device.lastSeenAt);
    assert.equal(state.saves.length, saves);

    // So a stolen cookie cannot keep a device paired past its idle limit.
    state.now = device.lastSeenAt + REMOTE_SESSION_IDLE_MS;
    assert.notEqual(auth.authenticate(token), null);
    state.now += 1;
    assert.equal(auth.authenticate(token), null);
  });

  it("touch updates lastSeenAt in memory but saves at most once a minute", async () => {
    const { auth, state, pair } = harness();
    const { device } = await pair();
    assert.equal(state.saves.length, 1);

    state.now += 1000;
    auth.touch(device.id);
    assert.equal(auth.listDevices()[0].lastSeenAt, state.now);
    state.now += REMOTE_LAST_SEEN_SAVE_INTERVAL_MS - 1001;
    auth.touch(device.id);
    assert.equal(auth.listDevices()[0].lastSeenAt, state.now);
    assert.equal(state.saves.length, 1);

    state.now += 1;
    auth.touch(device.id);
    assert.equal(state.saves.length, 2);
    assert.equal(state.saves[1][0].lastSeenAt, state.now);

    state.now += 10;
    auth.touch(device.id);
    auth.touch("missing");
    assert.equal(state.saves.length, 2);
  });

  it("throttles per device", async () => {
    const { auth, state, pair } = harness();
    const a = await pair();
    state.now += 30_000;
    const b = await pair(IPHONE_SAFARI);
    const saves = state.saves.length;

    state.now += 30_000;
    // a's stored lastSeenAt is a minute old, b's only half a minute.
    auth.touch(b.device.id);
    assert.equal(state.saves.length, saves);
    auth.touch(a.device.id);
    assert.equal(state.saves.length, saves + 1);
  });

  it("drops a device that stayed away past the idle limit", async () => {
    const { auth, state, pair } = harness();
    const { token } = await pair();
    state.now += REMOTE_SESSION_IDLE_MS;
    assert.notEqual(auth.authenticate(token), null);

    const saves = state.saves.length;
    state.now += 1;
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
      devicePub: "",
      insecureContext: false,
    };
    const live: RemoteDeviceRecord = { ...stale, id: "new", tokenHash: "b".repeat(64) };
    const { auth, state } = harness([stale, live]);
    state.now = REMOTE_SESSION_IDLE_MS + 500;
    live.lastSeenAt = 999; // the loaded array is copied, so this must not leak in
    assert.deepEqual(auth.listDevices(), []);
    assert.equal(state.saves.length, 1);
  });

  it("revoke removes the device and saves at once", async () => {
    const { auth, state, pair } = harness();
    const a = await pair();
    const b = await pair(IPHONE_SAFARI);
    const saves = state.saves.length;
    assert.equal(auth.revoke(a.device.id), true);
    assert.equal(state.saves.length, saves + 1);
    assert.equal(auth.authenticate(a.token), null);
    assert.equal(auth.authenticate(b.token)?.id, b.device.id);
    assert.equal(auth.revoke(a.device.id), false);
    assert.equal(auth.revoke("missing"), false);
    assert.equal(state.saves.length, saves + 1);
  });

  it("revokeAll empties the list and names what it removed", async () => {
    const { auth, state, pair } = harness();
    assert.deepEqual(auth.revokeAll(), []);
    assert.equal(state.saves.length, 0);
    const a = await pair();
    const b = await pair(IPHONE_SAFARI);
    assert.deepEqual(auth.revokeAll().sort(), [a.device.id, b.device.id].sort());
    assert.deepEqual(state.saves.at(-1), []);
    assert.equal(auth.authenticate(a.token), null);
    assert.equal(auth.authenticate(b.token), null);
  });

  it("returns copies, so callers cannot edit the stored records", async () => {
    const { auth, pair } = harness();
    const { token } = await pair();
    auth.listDevices()[0].tokenHash = "tampered";
    const seen = auth.authenticate(token);
    assert.notEqual(seen, null);
    if (seen) seen.name = "tampered";
    assert.equal(auth.listDevices()[0].name, "Chrome on Android");
  });

  it("caps the device list, evicting the least recently seen", async () => {
    const { auth, state, dropped, pair } = harness();
    const first = await pair();
    state.now += 1000;
    const second = await pair();
    for (let i = 2; i < REMOTE_MAX_DEVICES; i++) {
      state.now += 1000;
      await pair();
    }
    state.now += 1000;
    auth.touch(first.device.id);
    state.now += 1000;
    await pair();
    const devices = auth.listDevices();
    assert.equal(devices.length, REMOTE_MAX_DEVICES);
    assert.notEqual(auth.authenticate(first.token), null);
    assert.equal(auth.authenticate(second.token), null);
    assert.deepEqual(dropped, [[second.device.id]]);
  });
});

describe("RemoteAuth device names", () => {
  it("cleans and caps the given name", async () => {
    const { pair } = harness();
    assert.equal(
      (await pair(ANDROID_CHROME, "  My\u0000 \u202ePhone\r\n ")).device.name,
      "My Phone",
    );
    assert.equal((await pair(ANDROID_CHROME, "x".repeat(200))).device.name.length, 60);
    assert.equal(Array.from((await pair(ANDROID_CHROME, "😀".repeat(100))).device.name).length, 60);
  });

  it("falls back to the User-Agent, then to Device", async () => {
    const { pair } = harness();
    assert.equal((await pair(IPHONE_SAFARI, " \t\u0007 ")).device.name, "Safari on iPhone");
    assert.equal((await pair("curl/8.0")).device.name, "Device");
    assert.equal((await pair("")).device.name, "Device");
    assert.equal((await pair(`${ANDROID_CHROME}${"z".repeat(500)}`)).device.userAgent.length, 300);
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
