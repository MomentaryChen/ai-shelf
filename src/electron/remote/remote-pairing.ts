import { createHash, randomBytes as cryptoRandomBytes } from "node:crypto";
import {
  E2EE_COMMIT_BYTES,
  E2EE_INSECURE_SESSION_IDLE_MS,
  E2EE_PAIR_ID_BYTES,
  E2EE_PAIR_NONCE_BYTES,
  E2EE_PAIR_SECRET_BYTES,
  E2EE_PUBLIC_KEY_BYTES,
  E2EE_SAS_DIGITS,
  E2EE_SAS_MAX_ATTEMPTS,
  E2EE_TAG_BYTES,
  E2eeError,
  base64UrlDecodeExact,
  base64UrlEncode,
  constantTimeEqual,
  derivePairingKeys,
  pairDoneTag,
  pairSas,
  sasEquals,
  verifyPairCommit,
  verifyPairPollTag,
  verifyPairStartTag,
  type E2eeCrypto,
} from "../../shared/remote-e2ee.js";
import {
  REMOTE_PAIRING_RESULT_GRACE_MS,
  REMOTE_PAIRING_TTL_MS,
  REMOTE_SESSION_IDLE_MS,
  type RemotePairFailure,
  type RemotePairPollRequest,
  type RemotePairRevealRequest,
  type RemotePairStartRequest,
  type RemotePairingConfirmResult,
  type RemotePairingRequestInfo,
} from "../../shared/remote-protocol.js";
import { nodeE2eeCrypto } from "./e2ee-node.js";

export interface RemoteDeviceRecord {
  id: string;
  name: string;
  userAgent: string;
  /** sha256 hex of the session token; the token itself is never stored. */
  tokenHash: string;
  createdAt: number;
  /** Last time a socket of this device proved it holds the device key. */
  lastSeenAt: number;
  /** `P_pub`: 65 bytes, unpadded base64url. */
  devicePub: string;
  /** Paired over plain HTTP (R1): shown with a warning, shorter idle expiry. */
  insecureContext: boolean;
}

export interface RemoteAuthOptions {
  load: () => RemoteDeviceRecord[];
  save: (devices: RemoteDeviceRecord[]) => void;
  /** `D_pub`, 65 bytes. Read when an offer is made. */
  desktopPublicKey: () => Uint8Array;
  crypto?: E2eeCrypto;
  now?: () => number;
  randomBytes?: (size: number) => Buffer;
  /** Devices removed without `revoke`: idle for too long, or pushed out by newer ones. */
  onDropped?: (deviceIds: string[]) => void;
  /** A device started or stopped waiting for its code to be typed. */
  onPairingChanged?: () => void;
}

export interface RemotePairingOfferSecret {
  /** `S`, unpadded base64url. Goes into the QR code and nowhere else. */
  secret: string;
  /** `D_pub` compressed, unpadded base64url: the `dk` of the QR code. */
  desktopKey: string;
  expiresAt: number;
}

/** What the request's transport says about it; nothing the phone can choose. */
export interface RemotePairRequestInfo {
  userAgent: string;
  /** The request came in on a plain-HTTP host. */
  insecureContext: boolean;
}

export type RemotePairStartResult = { ok: true; nd: Uint8Array } | RemotePairFailure;

export type RemotePairRevealResult = { ok: true } | RemotePairFailure;

export type RemotePairPollResult =
  | { ok: true; status: "pending" }
  | { ok: true; status: "rejected" }
  | {
      ok: true;
      status: "paired";
      deviceId: string;
      tag2: Uint8Array;
      /** For the session cookie. */
      token: string;
      insecureContext: boolean;
    }
  | RemotePairFailure;

/** Requests that fail authentication allowed in any window, however many offers were made in it. */
export const REMOTE_PAIR_MAX_FAILURES_PER_WINDOW = 20;
export const REMOTE_PAIR_FAILURE_WINDOW_MS = 10 * 60_000;
/** `touch` persists a newer lastSeenAt at most this often per device. */
export const REMOTE_LAST_SEEN_SAVE_INTERVAL_MS = 60_000;
export const REMOTE_MAX_DEVICES = 20;
export const REMOTE_DEVICE_NAME_MAX_CHARS = 60;
export const REMOTE_USER_AGENT_MAX_CHARS = 300;

const TOKEN_BYTES = 32;
const DEVICE_ID_BYTES = 12;
// 32 bytes are 43 base64url characters; the slack only keeps the check from
// being tied to one exact encoding.
const TOKEN_MIN_CHARS = 32;
const TOKEN_MAX_CHARS = 64;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
const SAS_SHAPE = new RegExp(`^[0-9]{${String(E2EE_SAS_DIGITS)}}$`);

// Control characters plus the invisible and bidi-override characters that would let
// a device name misrepresent itself in the desktop device list.
const UNPRINTABLE = /[\p{Cc}\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function clean(value: string, maxChars: number): string {
  const text = value.replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim();
  // By code point, so the cut never lands inside a surrogate pair.
  return Array.from(text).slice(0, maxChars).join("").trim();
}

/** "Chrome on Android" and the like; null when the User-Agent says nothing useful. */
export function deviceNameFromUserAgent(userAgent: string): string | null {
  const ua = userAgent;
  let browser: string | null = null;
  if (/\bEdg(e|A|iOS)?\//.test(ua)) browser = "Edge";
  else if (/\b(OPR|OPT)\//.test(ua)) browser = "Opera";
  else if (/\bSamsungBrowser\//.test(ua)) browser = "Samsung Internet";
  else if (/\b(Firefox|FxiOS)\//.test(ua)) browser = "Firefox";
  else if (/\b(Chrome|CriOS)\//.test(ua)) browser = "Chrome";
  else if (/\bSafari\//.test(ua)) browser = "Safari";

  // Order matters: Android UAs say "Linux", iOS UAs say "like Mac OS X".
  let os: string | null = null;
  if (/\bAndroid\b/.test(ua)) os = "Android";
  else if (/\biPhone\b/.test(ua)) os = "iPhone";
  else if (/\biPad\b/.test(ua)) os = "iPad";
  else if (/\bWindows\b/.test(ua)) os = "Windows";
  else if (/\bCrOS\b/.test(ua)) os = "ChromeOS";
  else if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) os = "macOS";
  else if (/\bLinux\b/.test(ua)) os = "Linux";

  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os;
}

/** How long a device may stay away before it has to pair again. */
export function remoteDeviceIdleMs(device: { insecureContext: boolean }): number {
  return device.insecureContext ? E2EE_INSECURE_SESSION_IDLE_MS : REMOTE_SESSION_IDLE_MS;
}

interface PairingOffer {
  pairId: Uint8Array;
  authKey: Uint8Array;
  desktopPub: Uint8Array;
  expiresAt: number;
  /** Set by the first `start` whose tag verifies. */
  bound: {
    commit: Uint8Array;
    nd: Uint8Array;
    deviceName: string;
    userAgent: string;
    insecureContext: boolean;
  } | null;
  /** Set by the `reveal` that opens the commit. */
  revealed: { devicePub: Uint8Array; np: Uint8Array; sas: string; wrongEntries: number } | null;
  /**
   * Kept until `expiresAt` so the phone can ask as often as it needs to; a
   * `paired` one for `REMOTE_PAIRING_RESULT_GRACE_MS` longer.
   */
  outcome:
    | { kind: "rejected" }
    | { kind: "paired"; deviceId: string; token: string; tag2: Uint8Array }
    | null;
}

/**
 * Pairing (R3 in docs/design/remote-e2ee.md) and device sessions for remote
 * access. Owns the device list in memory after one `load()`; every change
 * goes out through `save()`.
 *
 * Pairing steps run one at a time: each awaits the crypto provider, and two
 * requests must not both find the offer unbound.
 */
export class RemoteAuth {
  private readonly save: (devices: RemoteDeviceRecord[]) => void;
  private readonly desktopPublicKey: () => Uint8Array;
  private readonly crypto: E2eeCrypto;
  private readonly now: () => number;
  private readonly randomBytes: (size: number) => Buffer;

  private readonly devices: RemoteDeviceRecord[];
  /** Device id → the lastSeenAt that the last `save` wrote. */
  private readonly persistedSeenAt = new Map<string, number>();

  private readonly onDropped: ((deviceIds: string[]) => void) | undefined;
  private readonly onPairingChanged: (() => void) | undefined;

  private offer: PairingOffer | null = null;
  private failureTimes: number[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(options: RemoteAuthOptions) {
    this.save = options.save;
    this.desktopPublicKey = options.desktopPublicKey;
    this.crypto = options.crypto ?? nodeE2eeCrypto;
    this.onDropped = options.onDropped;
    this.onPairingChanged = options.onPairingChanged;
    this.now = options.now ?? Date.now;
    this.randomBytes = options.randomBytes ?? cryptoRandomBytes;
    this.devices = options.load().map((device) => ({ ...device }));
    for (const device of this.devices) this.persistedSeenAt.set(device.id, device.lastSeenAt);
  }

  // ── Pairing ───────────────────────────────────────────────────────────────

  /** Replaces any earlier offer, whatever state it was in. */
  createPairingOffer(): Promise<RemotePairingOfferSecret> {
    return this.serial(async () => {
      const secret = new Uint8Array(this.randomBytes(E2EE_PAIR_SECRET_BYTES));
      const { pairId, authKey } = await derivePairingKeys(this.crypto, secret);
      const desktopPub = await this.crypto.validatePublicKey(this.desktopPublicKey());
      const compressed = await this.crypto.compressPublicKey(desktopPub);
      const wasWaiting = this.pendingPairing() !== null;
      const expiresAt = this.now() + REMOTE_PAIRING_TTL_MS;
      this.offer = {
        pairId,
        authKey,
        desktopPub,
        expiresAt,
        bound: null,
        revealed: null,
        outcome: null,
      };
      if (wasWaiting) this.onPairingChanged?.();
      return {
        secret: base64UrlEncode(secret),
        desktopKey: base64UrlEncode(compressed),
        expiresAt,
      };
    });
  }

  /**
   * The user closed the dialog or said no. A device that already sent its
   * commit is told `rejected` until the offer would have expired; a finished
   * pairing stays finished.
   */
  cancelPairing(): Promise<void> {
    return this.serial(() => {
      const offer = this.liveOffer();
      if (!offer || offer.outcome) return Promise.resolve();
      const wasWaiting = offer.revealed !== null;
      if (offer.bound) offer.outcome = { kind: "rejected" };
      else this.offer = null;
      if (wasWaiting) this.onPairingChanged?.();
      return Promise.resolve();
    });
  }

  /** Step 1: bind the offer to the first commit that comes with a valid tag. */
  pairStart(
    request: RemotePairStartRequest,
    info: RemotePairRequestInfo,
  ): Promise<RemotePairStartResult> {
    return this.serial(async () => {
      const pairId = base64UrlDecodeExact(request.pairId, E2EE_PAIR_ID_BYTES);
      const commit = base64UrlDecodeExact(request.commit, E2EE_COMMIT_BYTES);
      const tag = base64UrlDecodeExact(request.tag, E2EE_TAG_BYTES);
      if (!pairId || !commit || !tag) return { ok: false, error: "bad_request" };
      const offer = this.offerFor(pairId);
      const authentic =
        offer !== null &&
        (await verifyPairStartTag(
          this.crypto,
          offer.authKey,
          { pairId, commit, deviceName: request.deviceName, desktopPub: offer.desktopPub },
          tag,
        ));
      // `S` is 256 random bits, so wrong tags cannot find it. They must not be
      // able to burn the offer or block the right phone either: anyone who can
      // reach this port could then keep the owner from pairing.
      if (!offer || !authentic) return this.failure();
      if (offer.outcome?.kind === "rejected") return { ok: false, error: "rejected" };
      if (offer.bound) {
        // The same request again gets the same answer; another commit waits its turn.
        if (!constantTimeEqual(offer.bound.commit, commit)) return { ok: false, error: "busy" };
        return { ok: true, nd: offer.bound.nd.slice() };
      }
      const userAgent = clean(info.userAgent, REMOTE_USER_AGENT_MAX_CHARS);
      offer.bound = {
        commit,
        nd: new Uint8Array(this.randomBytes(E2EE_PAIR_NONCE_BYTES)),
        deviceName:
          clean(request.deviceName, REMOTE_DEVICE_NAME_MAX_CHARS) ||
          deviceNameFromUserAgent(userAgent) ||
          "Device",
        userAgent,
        insecureContext: info.insecureContext,
      };
      return { ok: true, nd: offer.bound.nd.slice() };
    });
  }

  /** Step 3: the phone opens its commit; from here the user is asked for the code. */
  pairReveal(
    request: RemotePairRevealRequest,
    info: Pick<RemotePairRequestInfo, "insecureContext">,
  ): Promise<RemotePairRevealResult> {
    return this.serial(async () => {
      const pairId = base64UrlDecodeExact(request.pairId, E2EE_PAIR_ID_BYTES);
      const devicePub = base64UrlDecodeExact(request.devicePub, E2EE_PUBLIC_KEY_BYTES);
      const np = base64UrlDecodeExact(request.np, E2EE_PAIR_NONCE_BYTES);
      if (!pairId || !devicePub || !np) return { ok: false, error: "bad_request" };

      const offer = this.offerFor(pairId);
      const bound = offer?.bound;
      if (!offer || !bound) return this.failure();
      if (!(await verifyPairCommit(this.crypto, bound.commit, devicePub, np))) {
        return this.failure();
      }
      // Only the holder of the commit's opening gets past here.
      if (offer.outcome?.kind === "rejected") return { ok: false, error: "rejected" };
      if (offer.revealed) return { ok: true };

      let sas: string;
      try {
        await this.crypto.validatePublicKey(devicePub);
        sas = await pairSas(this.crypto, offer.authKey, {
          devicePub,
          desktopPub: offer.desktopPub,
          np,
          nd: bound.nd,
        });
      } catch (err) {
        // The committed key is not a point on the curve: this offer can never finish.
        if (err instanceof E2eeError) return { ok: false, error: "bad_request" };
        throw err;
      }
      bound.insecureContext ||= info.insecureContext;
      offer.revealed = { devicePub, np, sas, wrongEntries: 0 };
      this.onPairingChanged?.();
      return { ok: true };
    });
  }

  /**
   * Step 5: has the user typed the code yet? Safe to repeat until the offer
   * expires, and for a finished pairing a little past that: the device exists
   * from the moment the code is typed, so a phone whose next poll lands after
   * the expiry must still be able to collect it. The same tag is required.
   */
  pairPoll(request: RemotePairPollRequest): Promise<RemotePairPollResult> {
    return this.serial(async () => {
      const pairId = base64UrlDecodeExact(request.pairId, E2EE_PAIR_ID_BYTES);
      const tag = base64UrlDecodeExact(request.tag, E2EE_TAG_BYTES);
      if (!pairId || !tag) return { ok: false, error: "bad_request" };

      const offer = this.offerFor(pairId, true);
      const revealed = offer?.revealed;
      // Before the reveal there is no device key to check the tag against.
      if (!offer || !offer.bound || !revealed) return this.failure();
      const authentic = await verifyPairPollTag(
        this.crypto,
        offer.authKey,
        { pairId, devicePub: revealed.devicePub },
        tag,
      );
      if (!authentic) return this.failure();
      if (!offer.outcome) return { ok: true, status: "pending" };
      if (offer.outcome.kind === "rejected") return { ok: true, status: "rejected" };
      return {
        ok: true,
        status: "paired",
        deviceId: offer.outcome.deviceId,
        tag2: offer.outcome.tag2.slice(),
        token: offer.outcome.token,
        insecureContext: offer.bound.insecureContext,
      };
    });
  }

  /** The device waiting for its code, for the desktop dialog. Never the code itself. */
  pendingPairing(): RemotePairingRequestInfo | null {
    const offer = this.liveOffer();
    if (!offer?.bound || !offer.revealed || offer.outcome) return null;
    return {
      deviceName: offer.bound.deviceName,
      userAgent: deviceNameFromUserAgent(offer.bound.userAgent) ?? "",
      attemptsLeft: E2EE_SAS_MAX_ATTEMPTS - offer.revealed.wrongEntries,
      insecureContext: offer.bound.insecureContext,
    };
  }

  /**
   * Step 4: the user typed the six digits the phone shows. The device record
   * is created here, once; the phone picks the result up with `pairPoll`.
   */
  confirmPairing(typed: unknown): Promise<RemotePairingConfirmResult> {
    return this.serial(async () => {
      const offer = this.liveOffer();
      const bound = offer?.bound;
      const revealed = offer?.revealed;
      if (!offer || !bound || !revealed || offer.outcome) return { result: "none" };
      const attemptsLeft = E2EE_SAS_MAX_ATTEMPTS - revealed.wrongEntries;
      if (typeof typed !== "string" || !SAS_SHAPE.test(typed)) {
        return { result: "bad_input", attemptsLeft };
      }
      if (!sasEquals(revealed.sas, typed)) {
        revealed.wrongEntries += 1;
        if (revealed.wrongEntries >= E2EE_SAS_MAX_ATTEMPTS) {
          offer.outcome = { kind: "rejected" };
          this.onPairingChanged?.();
          return { result: "rejected" };
        }
        this.onPairingChanged?.();
        return { result: "wrong", attemptsLeft: attemptsLeft - 1 };
      }

      const deviceId = this.randomBytes(DEVICE_ID_BYTES).toString("base64url");
      const tag2 = await pairDoneTag(this.crypto, offer.authKey, {
        pairId: offer.pairId,
        devicePub: revealed.devicePub,
        desktopPub: offer.desktopPub,
        deviceId,
      });
      const token = this.randomBytes(TOKEN_BYTES).toString("base64url");
      offer.outcome = { kind: "paired", deviceId, token, tag2 };
      this.addDevice({
        id: deviceId,
        name: bound.deviceName,
        userAgent: bound.userAgent,
        tokenHash: sha256(token).toString("hex"),
        createdAt: this.now(),
        lastSeenAt: this.now(),
        devicePub: base64UrlEncode(revealed.devicePub),
        insecureContext: bound.insecureContext,
      });
      this.onPairingChanged?.();
      return { result: "paired" };
    });
  }

  // ── Devices ───────────────────────────────────────────────────────────────

  /**
   * Null for unknown, revoked or idle-expired tokens. The cookie proves very
   * little (R6), so this does not count as the device having been seen.
   */
  authenticate(token: string): RemoteDeviceRecord | null {
    if (typeof token !== "string") return null;
    if (token.length < TOKEN_MIN_CHARS || token.length > TOKEN_MAX_CHARS) return null;
    if (!TOKEN_PATTERN.test(token)) return null;

    if (this.dropExpired(this.now())) this.persist();
    // Looking up by digest is safe to do with ordinary comparison: the caller
    // cannot steer a sha256 output towards a stored one prefix by prefix.
    const tokenHash = sha256(token).toString("hex");
    const device = this.devices.find((d) => d.tokenHash === tokenHash);
    return device ? { ...device } : null;
  }

  /**
   * A socket of this device just proved it holds the device key (its first
   * frame decrypted, or it answered a beat). Without this a device would idle
   * out while connected.
   */
  touch(deviceId: string): void {
    const device = this.devices.find((d) => d.id === deviceId);
    if (!device) return;
    const now = this.now();
    device.lastSeenAt = now;
    const persisted = this.persistedSeenAt.get(deviceId);
    if (persisted === undefined || now - persisted >= REMOTE_LAST_SEEN_SAVE_INTERVAL_MS) {
      this.persist();
    }
  }

  revoke(deviceId: string): boolean {
    const index = this.devices.findIndex((d) => d.id === deviceId);
    if (index === -1) return false;
    this.devices.splice(index, 1);
    this.persist();
    return true;
  }

  /** The desktop key changed: nothing paired to the old one can connect. Returns the ids. */
  revokeAll(): string[] {
    const ids = this.devices.map((d) => d.id);
    if (ids.length === 0) return ids;
    this.devices.length = 0;
    this.persist();
    return ids;
  }

  listDevices(): RemoteDeviceRecord[] {
    if (this.dropExpired(this.now())) this.persist();
    return this.devices.map((device) => ({ ...device }));
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private serial<T>(step: () => Promise<T>): Promise<T> {
    const result = this.queue.then(step);
    this.queue = result.then(ignore, ignore);
    return result;
  }

  /**
   * The offer on screen, or null once it has expired. With `collecting`, an
   * expired offer that ended in a pairing is still returned during its grace
   * period; nothing but `pairPoll` may ask for that.
   */
  private liveOffer(collecting = false): PairingOffer | null {
    const offer = this.offer;
    if (!offer) return null;
    const now = this.now();
    if (now < offer.expiresAt) return offer;
    if (offer.outcome?.kind === "paired") {
      if (now < offer.expiresAt + REMOTE_PAIRING_RESULT_GRACE_MS) return collecting ? offer : null;
    }
    this.offer = null;
    if (offer.revealed && !offer.outcome) this.onPairingChanged?.();
    return null;
  }

  private offerFor(pairId: Uint8Array, collecting = false): PairingOffer | null {
    const offer = this.liveOffer(collecting);
    return offer && constantTimeEqual(offer.pairId, pairId) ? offer : null;
  }

  /** A request that did not authenticate. The count only tells a noisy client to back off. */
  private failure(): RemotePairFailure {
    const now = this.now();
    this.failureTimes = this.failureTimes.filter((at) => now - at < REMOTE_PAIR_FAILURE_WINDOW_MS);
    if (this.failureTimes.length >= REMOTE_PAIR_MAX_FAILURES_PER_WINDOW) {
      return { ok: false, error: "rate_limited" };
    }
    this.failureTimes.push(now);
    return { ok: false, error: "invalid_code" };
  }

  private addDevice(device: RemoteDeviceRecord): void {
    this.dropExpired(this.now());
    this.devices.push(device);
    const evicted: string[] = [];
    while (this.devices.length > REMOTE_MAX_DEVICES) {
      let oldest = 0;
      for (let i = 1; i < this.devices.length; i++) {
        if (this.devices[i].lastSeenAt < this.devices[oldest].lastSeenAt) oldest = i;
      }
      evicted.push(this.devices[oldest].id);
      this.devices.splice(oldest, 1);
    }
    this.persist();
    if (evicted.length > 0) this.onDropped?.(evicted);
  }

  private dropExpired(now: number): boolean {
    const dropped: string[] = [];
    for (let i = this.devices.length - 1; i >= 0; i--) {
      if (now - this.devices[i].lastSeenAt > remoteDeviceIdleMs(this.devices[i])) {
        dropped.push(this.devices[i].id);
        this.devices.splice(i, 1);
      }
    }
    // Their sockets were let in once, at upgrade; the owner cuts them.
    if (dropped.length > 0) this.onDropped?.(dropped);
    return dropped.length > 0;
  }

  private persist(): void {
    this.save(this.devices.map((device) => ({ ...device })));
    this.persistedSeenAt.clear();
    for (const device of this.devices) this.persistedSeenAt.set(device.id, device.lastSeenAt);
  }
}

function ignore(): void {
  // Keeps the queue's tail from rejecting; each caller sees its own result.
}
