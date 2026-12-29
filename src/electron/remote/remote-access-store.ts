import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  E2EE_PUBLIC_KEY_BYTES,
  base64UrlDecode,
  base64UrlDecodeExact,
  base64UrlEncode,
  hasPublicKeyShape,
  type E2eeKeyPair,
} from "../../shared/remote-e2ee.js";
import { nodeGenerateKeyPair, nodePrivateKeyFromRaw, nodePrivateKeyToRaw } from "./e2ee-node.js";
import type { RemoteDeviceRecord } from "./remote-pairing.js";

/** The desktop identity key `D` as it sits in the file. */
export interface RemoteStoredIdentity {
  /**
   * Unpadded base64url. With `wrapped` false, the 32-byte private scalar;
   * with `wrapped` true, that scalar as the OS keystore encrypted it.
   */
  key: string;
  wrapped: boolean;
}

export interface RemoteAccessPrefs {
  enabled: boolean;
  baseUrl: string | null;
  /** Also serve the local network over plain HTTP. */
  lan: boolean;
  /** Null until remote access is first used. */
  identity: RemoteStoredIdentity | null;
  devices: RemoteDeviceRecord[];
  /** Ids of paired devices the user disconnected; refused until allowed again. */
  held: string[];
}

/**
 * The OS keystore (Electron `safeStorage`), behind a seam so this file runs
 * without Electron. `available` is false when there is no real keystore, and
 * the key is then stored as it is: the file is already readable by this user
 * only, and a fake wrapping would promise more than that.
 */
export interface RemoteKeyProtector {
  available(): boolean;
  wrap(plain: Uint8Array): Uint8Array;
  /** Throws when the blob cannot be decrypted. */
  unwrap(wrapped: Uint8Array): Uint8Array;
}

const MAX_URL_CHARS = 2048;
const MAX_ID_CHARS = 100;
const MAX_NAME_CHARS = 200;
const MAX_USER_AGENT_CHARS = 1000;
const MAX_DEVICE_ROWS = 200;
const MAX_IDENTITY_CHARS = 4096;
const PRIVATE_KEY_BYTES = 32;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const DEV_HTTP_HOSTS = new Set(["localhost", "127.0.0.1"]);

function defaults(): RemoteAccessPrefs {
  return { enabled: false, baseUrl: null, lan: false, identity: null, devices: [], held: [] };
}

/**
 * `https://host[:port]` (or plain http for localhost / 127.0.0.1 during
 * development) reduced to its origin. Anything else is null.
 */
export function normalizeRemoteBaseUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_URL_CHARS) return null;
  // `new URL("https:host")` parses, so the authority slashes are checked here.
  if (!/^https?:\/\/[^/\\]/i.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  if (url.hostname === "") return null;
  if (url.protocol === "http:") {
    if (!DEV_HTTP_HOSTS.has(url.hostname)) return null;
  } else if (url.protocol !== "https:") {
    return null;
  }
  return url.origin;
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseDevice(row: unknown): RemoteDeviceRecord | null {
  if (typeof row !== "object" || row === null || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  if (typeof r.id !== "string" || r.id.length === 0 || r.id.length > MAX_ID_CHARS) return null;
  if (typeof r.name !== "string" || r.name.length === 0 || r.name.length > MAX_NAME_CHARS) {
    return null;
  }
  if (typeof r.userAgent !== "string" || r.userAgent.length > MAX_USER_AGENT_CHARS) return null;
  if (typeof r.tokenHash !== "string" || !SHA256_HEX.test(r.tokenHash)) return null;
  if (!isTimestamp(r.createdAt) || !isTimestamp(r.lastSeenAt)) return null;
  // Devices paired before protocol v2 have no key and cannot open a session.
  if (typeof r.devicePub !== "string") return null;
  if (!hasPublicKeyShape(base64UrlDecodeExact(r.devicePub, E2EE_PUBLIC_KEY_BYTES))) return null;
  // Strictly a boolean: a damaged row must not turn into a longer-lived device.
  if (typeof r.insecureContext !== "boolean") return null;
  return {
    id: r.id,
    name: r.name,
    userAgent: r.userAgent,
    tokenHash: r.tokenHash,
    createdAt: r.createdAt,
    lastSeenAt: r.lastSeenAt,
    devicePub: r.devicePub,
    insecureContext: r.insecureContext,
  };
}

function parseIdentity(value: unknown): RemoteStoredIdentity | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.key !== "string" || r.key.length === 0 || r.key.length > MAX_IDENTITY_CHARS) {
    return null;
  }
  if (typeof r.wrapped !== "boolean") return null;
  return { key: r.key, wrapped: r.wrapped };
}

/**
 * Defaults on a missing or corrupt file; malformed device rows are dropped. A
 * device is paired to one desktop key, so without a stored key there are none.
 */
export function readRemoteAccessPrefs(filePath: string): RemoteAccessPrefs {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return defaults();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return defaults();
  const raw = parsed as Record<string, unknown>;

  const devices: RemoteDeviceRecord[] = [];
  const ids = new Set<string>();
  const hashes = new Set<string>();
  if (Array.isArray(raw.devices)) {
    for (const row of raw.devices.slice(0, MAX_DEVICE_ROWS)) {
      const device = parseDevice(row);
      if (!device || ids.has(device.id) || hashes.has(device.tokenHash)) continue;
      ids.add(device.id);
      hashes.add(device.tokenHash);
      devices.push(device);
    }
  }
  const identity = parseIdentity(raw.identity);
  return {
    // Strictly `true`: a damaged file must never switch remote access on.
    enabled: raw.enabled === true,
    baseUrl: normalizeRemoteBaseUrl(raw.baseUrl),
    // Strictly `true`, like `enabled`: this one serves the page without TLS.
    lan: raw.lan === true,
    identity,
    devices: identity ? devices : [],
    // An id that is not a paired device means nothing; keeping it would only grow the file.
    held:
      identity && Array.isArray(raw.held)
        ? [...new Set(raw.held.filter((id): id is string => typeof id === "string" && ids.has(id)))]
        : [],
  };
}

/** Atomic: a crash mid-write leaves the previous file, not a truncated one. */
export function writeRemoteAccessPrefs(filePath: string, prefs: RemoteAccessPrefs): void {
  const body: RemoteAccessPrefs = {
    enabled: prefs.enabled,
    baseUrl: normalizeRemoteBaseUrl(prefs.baseUrl),
    lan: prefs.lan,
    identity: prefs.identity ? { key: prefs.identity.key, wrapped: prefs.identity.wrapped } : null,
    devices: prefs.devices.map((d) => ({
      id: d.id,
      name: d.name,
      userAgent: d.userAgent,
      tokenHash: d.tokenHash,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      devicePub: d.devicePub,
      insecureContext: d.insecureContext,
    })),
    held: [...prefs.held],
  };
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${String(process.pid)}.tmp`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(body, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(tempPath, filePath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

// ── Desktop identity key (R8) ───────────────────────────────────────────────

function storeIdentity(
  keyPair: E2eeKeyPair,
  protector: RemoteKeyProtector | null,
): RemoteStoredIdentity {
  const scalar = nodePrivateKeyToRaw(keyPair.privateKey);
  try {
    if (protector?.available()) {
      try {
        return { key: base64UrlEncode(protector.wrap(scalar)), wrapped: true };
      } catch {
        // The keystore said yes and then failed; fall through to the plain form.
      }
    }
    return { key: base64UrlEncode(scalar), wrapped: false };
  } finally {
    scalar.fill(0);
  }
}

function readIdentity(
  stored: RemoteStoredIdentity,
  protector: RemoteKeyProtector | null,
): E2eeKeyPair | null {
  let scalar: Uint8Array | null = null;
  try {
    if (stored.wrapped) {
      if (!protector?.available()) return null;
      scalar = protector.unwrap(base64UrlDecode(stored.key));
    } else {
      scalar = base64UrlDecodeExact(stored.key, PRIVATE_KEY_BYTES);
    }
    return scalar ? nodePrivateKeyFromRaw(scalar) : null;
  } catch {
    return null;
  } finally {
    scalar?.fill(0);
  }
}

export interface RemoteIdentityLoad {
  identity: E2eeKeyPair;
  /** `prefs` was changed and has to be written. */
  changed: boolean;
  /** A new key was made, so `prefs.devices` was emptied. */
  regenerated: boolean;
}

/**
 * The desktop key from `prefs`, made on first use. A stored key that cannot
 * be read (the keystore lost its secret, the file was damaged) is replaced,
 * and every device goes with it: they were paired to the old key. Changes
 * `prefs` in place; the caller writes it.
 */
export function loadRemoteIdentity(
  prefs: RemoteAccessPrefs,
  protector: RemoteKeyProtector | null,
): RemoteIdentityLoad {
  if (prefs.identity) {
    const identity = readIdentity(prefs.identity, protector);
    if (identity) {
      // A keystore that appeared since the key was stored: start using it.
      if (!prefs.identity.wrapped && protector?.available()) {
        const stored = storeIdentity(identity, protector);
        if (stored.wrapped) {
          prefs.identity = stored;
          return { identity, changed: true, regenerated: false };
        }
      }
      return { identity, changed: false, regenerated: false };
    }
  }
  return { identity: resetRemoteIdentity(prefs, protector), changed: true, regenerated: true };
}

/** A new desktop key; every paired device is dropped. Changes `prefs` in place. */
export function resetRemoteIdentity(
  prefs: RemoteAccessPrefs,
  protector: RemoteKeyProtector | null,
): E2eeKeyPair {
  const identity = nodeGenerateKeyPair();
  prefs.identity = storeIdentity(identity, protector);
  prefs.devices = [];
  prefs.held = [];
  return identity;
}
