import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { RemoteDeviceRecord } from "./remote-pairing.js";

export interface RemoteAccessPrefs {
  enabled: boolean;
  baseUrl: string | null;
  /** Also serve the local network over plain HTTP. */
  lan: boolean;
  devices: RemoteDeviceRecord[];
}

const MAX_URL_CHARS = 2048;
const MAX_ID_CHARS = 100;
const MAX_NAME_CHARS = 200;
const MAX_USER_AGENT_CHARS = 1000;
const MAX_DEVICE_ROWS = 200;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const DEV_HTTP_HOSTS = new Set(["localhost", "127.0.0.1"]);

function defaults(): RemoteAccessPrefs {
  return { enabled: false, baseUrl: null, lan: false, devices: [] };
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
  return {
    id: r.id,
    name: r.name,
    userAgent: r.userAgent,
    tokenHash: r.tokenHash,
    createdAt: r.createdAt,
    lastSeenAt: r.lastSeenAt,
  };
}

/** Defaults on a missing or corrupt file; malformed device rows are dropped. */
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
  return {
    // Strictly `true`: a damaged file must never switch remote access on.
    enabled: raw.enabled === true,
    baseUrl: normalizeRemoteBaseUrl(raw.baseUrl),
    // Strictly `true`, like `enabled`: this one drops the encryption.
    lan: raw.lan === true,
    devices,
  };
}

/** Atomic: a crash mid-write leaves the previous file, not a truncated one. */
export function writeRemoteAccessPrefs(filePath: string, prefs: RemoteAccessPrefs): void {
  const body: RemoteAccessPrefs = {
    enabled: prefs.enabled,
    baseUrl: normalizeRemoteBaseUrl(prefs.baseUrl),
    lan: prefs.lan,
    devices: prefs.devices.map((d) => ({
      id: d.id,
      name: d.name,
      userAgent: d.userAgent,
      tokenHash: d.tokenHash,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
    })),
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
