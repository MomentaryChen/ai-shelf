/**
 * The phone's side of pairing (R3 in docs/design/remote-e2ee.md): commit,
 * reveal, show the six digits, poll until the user has typed them on the
 * desktop, verify the desktop's answer, and only then store the keys.
 *
 * No DOM in here: the HTTP calls, the clock and the key store come in as
 * arguments, so the whole flow runs against a fake server in tests.
 */
import {
  E2EE_PAIR_NONCE_BYTES,
  E2EE_PAIR_POLL_INTERVAL_MS,
  E2EE_TAG_BYTES,
  base64UrlDecodeExact,
  base64UrlEncode,
  derivePairingKeys,
  isE2eeDeviceId,
  monotonicNow,
  pairCommit,
  pairPollTag,
  pairSas,
  pairStartTag,
  verifyPairDoneTag,
  type E2eeCrypto,
} from "../shared/remote-e2ee.js";
import {
  REMOTE_PAIRING_RESULT_GRACE_MS,
  REMOTE_PAIRING_TTL_MS,
  REMOTE_PAIR_DEVICE_NAME_MAX_CHARS,
  REMOTE_PAIR_POLL_PATH,
  REMOTE_PAIR_REVEAL_PATH,
  REMOTE_PAIR_START_PATH,
  REMOTE_PROTOCOL_VERSION,
  type RemotePairPollRequest,
  type RemotePairRevealRequest,
  type RemotePairStartRequest,
} from "../shared/remote-protocol.js";
import type { E2eeProviderKind } from "./lib/e2ee-provider.js";
import type { PairOffer } from "./lib/hash.js";
import type { DeviceIdentity, DeviceKeyStore } from "./lib/keystore.js";

export type PairFailure =
  /** The fragment was not a whole offer, or its desktop key is not a point on the curve. */
  | "invalid_link"
  /** The desktop has no live offer for this code: too old, used, replaced, or never its own. */
  | "expired"
  /** The user cancelled on the desktop or typed the wrong digits too often. */
  | "rejected"
  | "rate_limited"
  /** Another device got to this offer first. */
  | "busy"
  /** The desktop's final answer does not match the key in the QR code. Nothing was stored. */
  | "wrong_desktop"
  | "network"
  /** The desktop speaks another protocol version: this page is stale. */
  | "outdated"
  | "disabled"
  /** The browser would not store the key. */
  | "storage"
  | "failed";

export type PairingProgress =
  | { step: "starting" }
  /** Show these six digits; the user types them on the desktop. */
  | { step: "code"; code: string };

export type PairingOutcome =
  | { ok: true; identity: DeviceIdentity }
  | { ok: false; reason: PairFailure }
  /** `signal.aborted` was set; nothing was stored. */
  | { ok: false; reason: "cancelled" };

/** Status and parsed JSON body of one POST, or null when no answer came back. */
export type PairHttpResult = { status: number; body: unknown } | null;

export interface PairTransport {
  post(path: string, body: unknown): Promise<PairHttpResult>;
}

export interface PairingOptions {
  crypto: E2eeCrypto;
  kind: E2eeProviderKind;
  offer: PairOffer;
  /** Shown in the desktop's dialog and device list. Cut to what the desktop accepts. */
  deviceName: string;
  transport: PairTransport;
  keyStore: Pick<DeviceKeyStore, "probe" | "save">;
  onProgress: (progress: PairingProgress) => void;
  /** Set `aborted` to stop; checked between steps. */
  signal?: { aborted: boolean };
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  /** `start` and `reveal` are tried this often when no answer comes back. */
  requestAttempts?: number;
}

type Answer =
  | { kind: "ok"; body: Record<string, unknown> }
  | { kind: "error"; reason: PairFailure }
  | { kind: "network" };

const SERVER_ERRORS: Record<string, PairFailure> = {
  invalid_code: "expired",
  rejected: "rejected",
  rate_limited: "rate_limited",
  busy: "busy",
  unsupported_version: "outdated",
  disabled: "disabled",
  bad_request: "failed",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function classify(result: PairHttpResult): Answer {
  // A gateway error means the app is not behind the proxy right now.
  if (!result || result.status >= 500) return { kind: "network" };
  const { status, body } = result;
  if (status >= 200 && status < 300 && isRecord(body) && body.ok === true) {
    return { kind: "ok", body };
  }
  if (
    isRecord(body) &&
    typeof body.error === "string" &&
    Object.hasOwn(SERVER_ERRORS, body.error)
  ) {
    return { kind: "error", reason: SERVER_ERRORS[body.error] ?? "failed" };
  }
  if (status === 429) return { kind: "error", reason: "rate_limited" };
  return { kind: "error", reason: "failed" };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The name as it will be sent: the start tag covers it byte for byte. */
export function pairDeviceName(name: string): string {
  // By code point, so the cut never lands inside a surrogate pair.
  let out = "";
  for (const char of name.trim()) {
    if (out.length + char.length > REMOTE_PAIR_DEVICE_NAME_MAX_CHARS) break;
    out += char;
  }
  return out;
}

/**
 * Run one pairing from the scanned offer to stored keys. Resolves once, with
 * the identity or the reason it failed; it never throws for an expected failure.
 */
export async function runPairing(options: PairingOptions): Promise<PairingOutcome> {
  const { crypto, offer, transport, keyStore } = options;
  const now = options.now ?? monotonicNow;
  const sleep = options.sleep ?? defaultSleep;
  const pollIntervalMs = options.pollIntervalMs ?? E2EE_PAIR_POLL_INTERVAL_MS;
  const requestAttempts = options.requestAttempts ?? 3;
  const cancelled = (): boolean => options.signal?.aborted === true;
  const fail = (reason: PairFailure): PairingOutcome => ({ ok: false, reason });
  const stop: PairingOutcome = { ok: false, reason: "cancelled" };

  /** `start` and `reveal` answer the same request the same way, so asking again is safe. */
  async function request(path: string, body: unknown): Promise<Answer> {
    let answer: Answer = { kind: "network" };
    for (let attempt = 0; attempt < requestAttempts; attempt++) {
      if (attempt > 0) await sleep(pollIntervalMs);
      if (cancelled()) return answer;
      answer = classify(await transport.post(path, body));
      if (answer.kind !== "network") return answer;
    }
    return answer;
  }

  options.onProgress({ step: "starting" });

  // ── What the QR code said ────────────────────────────────────────────────
  let desktopPub: Uint8Array;
  let pairId: Uint8Array;
  let authKey: Uint8Array;
  try {
    desktopPub = await crypto.decompressPublicKey(offer.desktopKey);
    ({ pairId, authKey } = await derivePairingKeys(crypto, offer.secret));
  } catch {
    return fail("invalid_link");
  }

  // The desktop creates the device the moment the user types the code, so a
  // browser that cannot keep the key has to be found out before that.
  if (!(await keyStore.probe())) return fail("storage");
  if (cancelled()) return stop;

  // ── 1–2. Commit to a fresh device key ────────────────────────────────────
  const deviceKey = await crypto.generateKeyPair();
  const devicePub = deviceKey.publicKey;
  const np = await crypto.randomBytes(E2EE_PAIR_NONCE_BYTES);
  const commit = await pairCommit(crypto, devicePub, np);
  const deviceName = pairDeviceName(options.deviceName);
  const pairIdText = base64UrlEncode(pairId);
  const startBody: RemotePairStartRequest = {
    v: REMOTE_PROTOCOL_VERSION,
    pairId: pairIdText,
    commit: base64UrlEncode(commit),
    deviceName,
    tag: base64UrlEncode(
      await pairStartTag(crypto, authKey, { pairId, commit, deviceName, desktopPub }),
    ),
  };
  const started = await request(REMOTE_PAIR_START_PATH, startBody);
  if (cancelled()) return stop;
  if (started.kind === "network") return fail("network");
  if (started.kind === "error") return fail(started.reason);
  const nd = base64UrlDecodeExact(started.body.nd, E2EE_PAIR_NONCE_BYTES);
  if (!nd) return fail("failed");
  // The offer cannot outlive this, whenever in its two minutes it was scanned;
  // a result made in its last moments waits on the desktop a little longer.
  const deadline = now() + REMOTE_PAIRING_TTL_MS + REMOTE_PAIRING_RESULT_GRACE_MS;

  // ── 3. Reveal, and work out the code ─────────────────────────────────────
  const revealBody: RemotePairRevealRequest = {
    pairId: pairIdText,
    devicePub: base64UrlEncode(devicePub),
    np: base64UrlEncode(np),
  };
  const revealed = await request(REMOTE_PAIR_REVEAL_PATH, revealBody);
  if (cancelled()) return stop;
  if (revealed.kind === "network") return fail("network");
  if (revealed.kind === "error") return fail(revealed.reason);
  const code = await pairSas(crypto, authKey, { devicePub, desktopPub, np, nd });

  // ── 4. The user reads it off this screen and types it on the desktop ─────
  options.onProgress({ step: "code", code });

  // ── 5. Poll ──────────────────────────────────────────────────────────────
  const pollBody: RemotePairPollRequest = {
    pairId: pairIdText,
    tag: base64UrlEncode(await pairPollTag(crypto, authKey, { pairId, devicePub })),
  };
  let unreachable = false;
  for (;;) {
    await sleep(pollIntervalMs);
    if (cancelled()) return stop;
    // Past the offer's life with no answer: say which of the two it was.
    if (now() > deadline) return fail(unreachable ? "network" : "expired");

    const answer = classify(await transport.post(REMOTE_PAIR_POLL_PATH, pollBody));
    // Once the desktop has made the device, walking away would only orphan it there.
    const paired = answer.kind === "ok" && answer.body.status === "paired";
    if (cancelled() && !paired) return stop;
    if (answer.kind === "network") {
      // The phone may have dozed off or changed networks; the result waits on the desktop.
      unreachable = true;
      continue;
    }
    unreachable = false;
    if (answer.kind === "error") return fail(answer.reason);
    const { status } = answer.body;
    if (status === "pending") continue;
    if (status === "rejected") return fail("rejected");
    if (status !== "paired") return fail("failed");

    // ── 6. Believe nothing until tag2 says this is the QR code's desktop ───
    const { deviceId } = answer.body;
    const tag2 = base64UrlDecodeExact(answer.body.tag2, E2EE_TAG_BYTES);
    if (!isE2eeDeviceId(deviceId) || !tag2) return fail("wrong_desktop");
    const genuine = await verifyPairDoneTag(
      crypto,
      authKey,
      { pairId, devicePub, desktopPub, deviceId },
      tag2,
    );
    // `deviceKey` is simply dropped: it was never stored and is never used again.
    if (!genuine) return fail("wrong_desktop");

    const identity: DeviceIdentity = {
      kind: options.kind,
      crypto,
      deviceId,
      deviceKey: deviceKey.privateKey,
      devicePub,
      desktopPub,
    };
    try {
      await keyStore.save(identity);
    } catch {
      return fail("storage");
    }
    return { ok: true, identity };
  }
}
