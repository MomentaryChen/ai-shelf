/**
 * Last inventory scan, stored under the app data directory so the next launch
 * can paint it before any CLI runs.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AuthStatus, ProviderEntry } from "./types.js";
import type { ExecutableStamp, FileStamp, ToolFingerprint } from "./fingerprint.js";

export type StoredTool = {
  fingerprint: ToolFingerprint;
  entry: ProviderEntry;
};

export type InventorySnapshot = {
  version: 1;
  tools: StoredTool[];
};

const AUTH: readonly AuthStatus[] = ["ok", "missing", "expired", "unknown"];

function isAuthStatus(value: unknown): value is AuthStatus {
  return typeof value === "string" && (AUTH as readonly string[]).includes(value);
}

function numOrNull(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function parseFileStamp(value: unknown): FileStamp | null {
  if (!value || typeof value !== "object") return null;
  const rec = value as Record<string, unknown>;
  if (typeof rec.path !== "string") return null;
  const mtimeMs = numOrNull(rec.mtimeMs);
  const size = numOrNull(rec.size);
  if (mtimeMs === undefined || size === undefined) return null;
  return { path: rec.path, mtimeMs, size };
}

function parseExecutable(value: unknown): ExecutableStamp | null {
  if (!value || typeof value !== "object") return null;
  const rec = value as Record<string, unknown>;
  if (typeof rec.command !== "string") return null;
  if (rec.path !== null && typeof rec.path !== "string") return null;
  const path = rec.path;
  const mtimeMs = numOrNull(rec.mtimeMs);
  const size = numOrNull(rec.size);
  if (mtimeMs === undefined || size === undefined) return null;
  return { command: rec.command, path, mtimeMs, size };
}

function parseFingerprint(value: unknown): ToolFingerprint | null {
  if (!value || typeof value !== "object") return null;
  const rec = value as Record<string, unknown>;
  if (typeof rec.tool !== "string") return null;
  const executable = parseExecutable(rec.executable);
  if (!executable) return null;
  if (!Array.isArray(rec.configs)) return null;
  const configs: FileStamp[] = [];
  for (const item of rec.configs) {
    const stamp = parseFileStamp(item);
    if (!stamp) return null;
    configs.push(stamp);
  }
  configs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const authEnv = Array.isArray(rec.authEnv)
    ? rec.authEnv.filter((name): name is string => typeof name === "string")
    : [];
  return { tool: rec.tool, executable, configs, authEnv: [...authEnv].sort() };
}

function parseEntry(value: unknown): ProviderEntry | null {
  if (!value || typeof value !== "object") return null;
  const rec = value as Record<string, unknown>;
  if (typeof rec.tool !== "string") return null;
  if (typeof rec.available !== "boolean") return null;
  if (!isAuthStatus(rec.auth)) return null;
  if (!Array.isArray(rec.skills)) return null;
  if (!rec.config || typeof rec.config !== "object") return null;
  const config = rec.config as Record<string, unknown>;
  if (!Array.isArray(config.paths) || !Array.isArray(config.instructionFiles)) return null;
  if (!rec.mcp || typeof rec.mcp !== "object") return null;
  const mcp = rec.mcp as Record<string, unknown>;
  if (!Array.isArray(mcp.configPaths) || !Array.isArray(mcp.servers)) return null;
  return value as ProviderEntry;
}

export function parseInventorySnapshot(raw: unknown): InventorySnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.version !== 1 || !Array.isArray(rec.tools)) return null;
  const tools: StoredTool[] = [];
  for (const item of rec.tools) {
    if (!item || typeof item !== "object") continue;
    const recItem = item as Record<string, unknown>;
    const fingerprint = parseFingerprint(recItem.fingerprint);
    const entry = parseEntry(recItem.entry);
    if (!fingerprint || !entry) continue;
    tools.push({ fingerprint, entry });
  }
  if (tools.length === 0) return null;
  return { version: 1, tools };
}

export function readInventorySnapshotFile(file: string): InventorySnapshot | null {
  try {
    return parseInventorySnapshot(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

export function writeInventorySnapshotFile(file: string, snapshot: InventorySnapshot): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.tmp`;
  writeFileSync(tmp, JSON.stringify(snapshot), "utf8");
  renameSync(tmp, file);
}
