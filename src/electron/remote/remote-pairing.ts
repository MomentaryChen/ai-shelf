import { createHash, randomBytes as cryptoRandomBytes, timingSafeEqual } from "node:crypto";
import {
  REMOTE_PAIRING_TTL_MS,
  REMOTE_SESSION_IDLE_MS,
  type RemotePairError,
} from "../../shared/remote-protocol.js";

export interface RemoteDeviceRecord {
  id: string;
  name: string;
  userAgent: string;
  /** sha256 hex of the session token; the token itself is never stored. */
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface RemoteAuthOptions {
  load: () => RemoteDeviceRecord[];
  save: (devices: RemoteDeviceRecord[]) => void;
  now?: () => number;
  randomBytes?: (size: number) => Buffer;
}

export type RemoteRedeemResult =
  | { ok: true; token: string; device: RemoteDeviceRecord }
  | { ok: false; error: RemotePairError };

/** Wrong guesses one pairing code survives. */
export const REMOTE_PAIR_MAX_FAILURES_PER_CODE = 5;
/** Wrong guesses allowed in any window, however many codes were created in it. */
export const REMOTE_PAIR_MAX_FAILURES_PER_WINDOW = 20;
export const REMOTE_PAIR_FAILURE_WINDOW_MS = 10 * 60_000;
/** `authenticate` persists a newer lastSeenAt at most this often per device. */
export const REMOTE_LAST_SEEN_SAVE_INTERVAL_MS = 60_000;
export const REMOTE_MAX_DEVICES = 20;
export const REMOTE_DEVICE_NAME_MAX_CHARS = 60;
export const REMOTE_USER_AGENT_MAX_CHARS = 300;

const SECRET_BYTES = 32;
const DEVICE_ID_BYTES = 12;
// 32 bytes are 43 base64url characters; the slack only keeps the check from
// being tied to one exact encoding.
const TOKEN_MIN_CHARS = 32;
const TOKEN_MAX_CHARS = 64;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
const CODE_MAX_CHARS = 256;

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

/**
 * Pairing codes and device sessions for remote access. Owns the device list in
 * memory after one `load()`; every change goes out through `save()`.
 */
export class RemoteAuth {
  private readonly save: (devices: RemoteDeviceRecord[]) => void;
  private readonly now: () => number;
  private readonly randomBytes: (size: number) => Buffer;

  private readonly devices: RemoteDeviceRecord[];
  /** Device id → the lastSeenAt that the last `save` wrote. */
  private readonly persistedSeenAt = new Map<string, number>();

  private pairing: { codeHash: Buffer; expiresAt: number; failures: number } | null = null;
  /** Set when a code died of wrong guesses; cleared by the next code. */
  private locked = false;
  private failureTimes: number[] = [];

  constructor(options: RemoteAuthOptions) {
    this.save = options.save;
    this.now = options.now ?? Date.now;
    this.randomBytes = options.randomBytes ?? cryptoRandomBytes;
    this.devices = options.load().map((device) => ({ ...device }));
    for (const device of this.devices) this.persistedSeenAt.set(device.id, device.lastSeenAt);
  }

  /** Replaces any earlier unused code. */
  createPairingCode(): { code: string; expiresAt: number } {
    const code = this.randomBytes(SECRET_BYTES).toString("base64url");
    const expiresAt = this.now() + REMOTE_PAIRING_TTL_MS;
    this.pairing = { codeHash: sha256(code), expiresAt, failures: 0 };
    this.locked = false;
    return { code, expiresAt };
  }

  cancelPairingCode(): void {
    this.pairing = null;
  }

  redeemPairingCode(
    code: string,
    info: { deviceName?: string; userAgent: string },
  ): RemoteRedeemResult {
    const now = this.now();
    this.failureTimes = this.failureTimes.filter((at) => now - at < REMOTE_PAIR_FAILURE_WINDOW_MS);
    // Refused attempts are not evaluated, so they are not recorded either;
    // otherwise a client that keeps retrying would hold the limiter shut forever.
    if (this.locked || this.failureTimes.length >= REMOTE_PAIR_MAX_FAILURES_PER_WINDOW) {
      return { ok: false, error: "rate_limited" };
    }

    if (this.pairing && now >= this.pairing.expiresAt) this.pairing = null;
    const pairing = this.pairing;
    if (!pairing) {
      this.failureTimes.push(now);
      return { ok: false, error: "invalid_code" };
    }

    const plausible = typeof code === "string" && code.length > 0 && code.length <= CODE_MAX_CHARS;
    // Hashing both sides gives timingSafeEqual equal-length inputs whatever was sent.
    const matches = timingSafeEqual(sha256(plausible ? code : ""), pairing.codeHash) && plausible;
    if (!matches) {
      this.failureTimes.push(now);
      pairing.failures += 1;
      if (pairing.failures >= REMOTE_PAIR_MAX_FAILURES_PER_CODE) {
        this.pairing = null;
        this.locked = true;
      }
      return { ok: false, error: "invalid_code" };
    }

    this.pairing = null;
    const token = this.randomBytes(SECRET_BYTES).toString("base64url");
    const userAgent = clean(info.userAgent, REMOTE_USER_AGENT_MAX_CHARS);
    const name =
      clean(
        typeof info.deviceName === "string" ? info.deviceName : "",
        REMOTE_DEVICE_NAME_MAX_CHARS,
      ) ||
      deviceNameFromUserAgent(userAgent) ||
      "Device";
    const device: RemoteDeviceRecord = {
      id: this.randomBytes(DEVICE_ID_BYTES).toString("base64url"),
      name,
      userAgent,
      tokenHash: sha256(token).toString("hex"),
      createdAt: now,
      lastSeenAt: now,
    };
    this.dropExpired(now);
    this.devices.push(device);
    while (this.devices.length > REMOTE_MAX_DEVICES) {
      let oldest = 0;
      for (let i = 1; i < this.devices.length; i++) {
        if (this.devices[i].lastSeenAt < this.devices[oldest].lastSeenAt) oldest = i;
      }
      this.devices.splice(oldest, 1);
    }
    this.persist();
    return { ok: true, token, device: { ...device } };
  }

  /** Null for unknown, revoked or idle-expired tokens. Updates lastSeenAt. */
  authenticate(token: string): RemoteDeviceRecord | null {
    if (typeof token !== "string") return null;
    if (token.length < TOKEN_MIN_CHARS || token.length > TOKEN_MAX_CHARS) return null;
    if (!TOKEN_PATTERN.test(token)) return null;

    const now = this.now();
    const expired = this.dropExpired(now);
    // Looking up by digest is safe to do with ordinary comparison: the caller
    // cannot steer a sha256 output towards a stored one prefix by prefix.
    const tokenHash = sha256(token).toString("hex");
    const device = this.devices.find((d) => d.tokenHash === tokenHash);
    if (device) device.lastSeenAt = now;

    const persisted = device ? this.persistedSeenAt.get(device.id) : undefined;
    const seenIsStale =
      device !== undefined &&
      (persisted === undefined || Math.abs(now - persisted) >= REMOTE_LAST_SEEN_SAVE_INTERVAL_MS);
    if (expired || seenIsStale) this.persist();
    return device ? { ...device } : null;
  }

  revoke(deviceId: string): boolean {
    const index = this.devices.findIndex((d) => d.id === deviceId);
    if (index === -1) return false;
    this.devices.splice(index, 1);
    this.persist();
    return true;
  }

  listDevices(): RemoteDeviceRecord[] {
    if (this.dropExpired(this.now())) this.persist();
    return this.devices.map((device) => ({ ...device }));
  }

  private dropExpired(now: number): boolean {
    let dropped = false;
    for (let i = this.devices.length - 1; i >= 0; i--) {
      if (now - this.devices[i].lastSeenAt > REMOTE_SESSION_IDLE_MS) {
        this.devices.splice(i, 1);
        dropped = true;
      }
    }
    return dropped;
  }

  private persist(): void {
    this.save(this.devices.map((device) => ({ ...device })));
    this.persistedSeenAt.clear();
    for (const device of this.devices) this.persistedSeenAt.set(device.id, device.lastSeenAt);
  }
}
