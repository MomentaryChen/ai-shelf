import { isDeepStrictEqual } from "node:util";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  backupFile,
  getMcpConfigPath,
  objectForEdit,
  readJsonForEdit,
  writeJson,
} from "./config.js";
import {
  adaptMcpFromCodex,
  readCodexMcpServersStrict,
  removeCodexMcpServer,
  setCodexMcpServerEnabled,
  upsertCodexMcpServer,
  type McpServerEntry,
} from "./mcp-codex-toml.js";
import {
  OPENCODE_MCP_KEY,
  adaptMcpForOpenCode,
  adaptMcpFromOpenCode,
  isOpenCodeMcpEnabled,
  migrateOpenCodeLegacyMcp,
} from "./mcp-opencode.js";

/**
 * Server-level CRUD on a tool's MCP config — add / replace / delete / toggle.
 * Complements mcp-sync.ts (which only copies missing servers across tools).
 *
 * JSON tools: enabled servers live under `mcpServers`; disabled ones are moved
 * into a sidecar `mcpServersDisabled` object so the tool stops loading them
 * while the definition is preserved and reversible.
 * Codex (TOML): native `enabled` flag on each `[mcp_servers.*]` block.
 * OpenCode: servers live under `mcp` with a native `enabled` flag; legacy
 * `mcpServers` / `mcpServersDisabled` blocks are migrated into `mcp` on write.
 */

const DISABLED_KEY = "mcpServersDisabled";

export type McpConfigFormat = "json" | "toml" | "unknown";

export interface McpServerRecord {
  name: string;
  entry: McpServerEntry;
  enabled: boolean;
}

export interface McpListResult {
  tool: string;
  configPath: string;
  format: McpConfigFormat;
  /** True when structured (add/delete/toggle) editing is supported for this tool. */
  supported: boolean;
  servers: McpServerRecord[];
  error?: string;
}

export interface McpEditResult {
  success: boolean;
  error?: string;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function formatFor(tool: string, configPath: string): McpConfigFormat {
  if (!configPath) return "unknown";
  if (tool === "codex" || configPath.endsWith(".toml")) return "toml";
  if (configPath.endsWith(".json") || configPath.endsWith(".jsonc")) return "json";
  return "unknown";
}

/** Remove a key from a config map. Uses `delete` so the key is gone from the saved file. */
function dropKey(map: Record<string, unknown>, key: string): void {
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- server names are only known at run time
  delete map[key];
}

function readJsonMaps(
  configPath: string,
  tool = "",
): {
  data: Record<string, unknown>;
  enabled: Record<string, McpServerEntry>;
  disabled: Record<string, McpServerEntry>;
} {
  const data = readJsonForEdit(configPath);
  const section = (key: string) =>
    objectForEdit<McpServerEntry>(data[key], `"${key}" in ${configPath}`);
  const enabled = section("mcpServers");
  const disabled = section(DISABLED_KEY);
  if (tool === "opencode") {
    section(OPENCODE_MCP_KEY);
    return readOpenCodeMaps(data);
  }
  return { data, enabled, disabled };
}

/**
 * OpenCode: split `mcp` (plus migrated legacy blocks) into canonical
 * enabled/disabled maps keyed off OpenCode's native `enabled` flag.
 */
function readOpenCodeMaps(data: Record<string, unknown>): {
  data: Record<string, unknown>;
  enabled: Record<string, McpServerEntry>;
  disabled: Record<string, McpServerEntry>;
} {
  const legacyDisabled = data[DISABLED_KEY] as Record<string, McpServerEntry> | undefined;
  migrateOpenCodeLegacyMcp(data);
  // Values come from the user's file, so an entry can be anything.
  const mcp: Record<string, unknown> = {
    ...((data[OPENCODE_MCP_KEY] as Record<string, unknown> | null | undefined) ?? {}),
  };
  if (legacyDisabled && typeof legacyDisabled === "object") {
    for (const [name, entry] of Object.entries(legacyDisabled)) {
      if (!(name in mcp)) mcp[name] = adaptMcpForOpenCode(entry, false);
    }
  }
  dropKey(data, DISABLED_KEY);

  const enabled: Record<string, McpServerEntry> = {};
  const disabled: Record<string, McpServerEntry> = {};
  for (const [name, entry] of Object.entries(mcp)) {
    if (!entry || typeof entry !== "object") continue;
    const server = entry as McpServerEntry;
    if (isOpenCodeMcpEnabled(server)) enabled[name] = adaptMcpFromOpenCode(server);
    else disabled[name] = adaptMcpFromOpenCode(server);
  }
  return { data, enabled, disabled };
}

/**
 * The new `mcp` section. The maps hold only the fields every tool shares, so servers
 * that did not change are taken from the file as they are, and a changed one keeps
 * the fields the maps do not have.
 */
function openCodeSection(
  current: unknown,
  enabled: Record<string, McpServerEntry>,
  disabled: Record<string, McpServerEntry>,
): Record<string, unknown> {
  const before = (current ?? {}) as Record<string, unknown>;
  const names = new Set([before, enabled, disabled].flatMap((map) => Object.keys(map)));
  const out: Record<string, unknown> = {};
  for (const name of names) {
    const old = before[name];
    const isEntry = !!old && typeof old === "object";
    const entry = enabled[name] ?? disabled[name];
    if (!entry) {
      // Deleted, unless it never was a server entry.
      if (!isEntry) out[name] = old;
      continue;
    }
    const next = adaptMcpForOpenCode(entry, name in enabled);
    if (isEntry) out[name] = updateOpenCodeEntry(old as McpServerEntry, entry, next);
    else out[name] = next;
  }
  return out;
}

function updateOpenCodeEntry(
  old: McpServerEntry,
  entry: McpServerEntry,
  next: McpServerEntry,
): McpServerEntry {
  // Another kind of server, or a Claude-style entry: nothing of the old one fits.
  if (old["type"] !== next["type"] || typeof old["command"] === "string") return next;
  if (isDeepStrictEqual(adaptMcpFromOpenCode(old), entry)) {
    const unchanged = isOpenCodeMcpEnabled(old) === next["enabled"];
    return unchanged ? old : { ...old, enabled: next["enabled"] };
  }
  const extra = { ...old };
  for (const key of ["command", "environment", "url", "headers", "timeout"]) dropKey(extra, key);
  return { ...extra, ...next };
}

function writeJsonMaps(
  configPath: string,
  data: Record<string, unknown>,
  enabled: Record<string, McpServerEntry>,
  disabled: Record<string, McpServerEntry>,
  tool = "",
): void {
  if (tool === "opencode") {
    data[OPENCODE_MCP_KEY] = openCodeSection(data[OPENCODE_MCP_KEY], enabled, disabled);
    delete data["mcpServers"];
    dropKey(data, DISABLED_KEY);
  } else {
    data["mcpServers"] = enabled;
    if (Object.keys(disabled).length > 0) data[DISABLED_KEY] = disabled;
    else dropKey(data, DISABLED_KEY);
  }
  if (existsSync(configPath)) backupFile(configPath);
  mkdirSync(dirname(configPath), { recursive: true });
  writeJson(configPath, data);
}

/** List every MCP server (enabled and disabled) for a tool. */
export function listMcpServersDetailed(tool: string): McpListResult {
  const configPath = getMcpConfigPath(tool);
  const format = formatFor(tool, configPath);
  if (!configPath) {
    return { tool, configPath: "", format, supported: false, servers: [] };
  }

  try {
    if (format === "toml") {
      const raw = readCodexMcpServersStrict(configPath);
      const servers = Object.entries(raw).map(([name, entry]) => ({
        name,
        entry: adaptMcpFromCodex(entry),
        enabled: entry["enabled"] !== false,
      }));
      return { tool, configPath, format, supported: true, servers };
    }

    if (format === "json") {
      const { enabled, disabled } = readJsonMaps(configPath, tool);
      const servers: McpServerRecord[] = [
        ...Object.entries(enabled).map(([name, entry]) => ({ name, entry, enabled: true })),
        ...Object.entries(disabled).map(([name, entry]) => ({ name, entry, enabled: false })),
      ];
      return { tool, configPath, format, supported: true, servers };
    }

    return { tool, configPath, format, supported: false, servers: [] };
  } catch (err) {
    return { tool, configPath, format, supported: false, servers: [], error: errMsg(err) };
  }
}

/** Add a new MCP server or replace an existing one. */
export function upsertMcpServer(
  tool: string,
  name: string,
  entry: McpServerEntry,
  enabled = true,
): McpEditResult {
  const configPath = getMcpConfigPath(tool);
  if (!configPath) return { success: false, error: "Unknown tool" };
  if (!name || !name.trim()) return { success: false, error: "Server name is required" };
  // The entry arrives over IPC, so check it despite its type.
  const received: unknown = entry;
  if (!received || typeof received !== "object" || Array.isArray(received)) {
    return { success: false, error: "Server config must be a JSON object" };
  }

  const serverName = name.trim();
  try {
    const format = formatFor(tool, configPath);
    if (format === "toml") {
      upsertCodexMcpServer(configPath, serverName, { ...entry, enabled });
      return { success: true };
    }
    if (format !== "json") return { success: false, error: "Unsupported config format" };

    const { data, enabled: enabledMap, disabled: disabledMap } = readJsonMaps(configPath, tool);
    dropKey(enabledMap, serverName);
    dropKey(disabledMap, serverName);
    if (enabled) enabledMap[serverName] = entry;
    else disabledMap[serverName] = entry;
    writeJsonMaps(configPath, data, enabledMap, disabledMap, tool);
    return { success: true };
  } catch (err) {
    return { success: false, error: errMsg(err) };
  }
}

/** Delete an MCP server from a tool's config. */
export function deleteMcpServer(tool: string, name: string): McpEditResult {
  const configPath = getMcpConfigPath(tool);
  if (!configPath) return { success: false, error: "Unknown tool" };
  if (!existsSync(configPath)) return { success: false, error: "Config file not found" };

  try {
    const format = formatFor(tool, configPath);
    if (format === "toml") {
      const removed = removeCodexMcpServer(configPath, name);
      return removed ? { success: true } : { success: false, error: `Server "${name}" not found` };
    }
    if (format !== "json") return { success: false, error: "Unsupported config format" };

    const { data, enabled: enabledMap, disabled: disabledMap } = readJsonMaps(configPath, tool);
    if (!(name in enabledMap) && !(name in disabledMap)) {
      return { success: false, error: `Server "${name}" not found` };
    }
    dropKey(enabledMap, name);
    dropKey(disabledMap, name);
    writeJsonMaps(configPath, data, enabledMap, disabledMap, tool);
    return { success: true };
  } catch (err) {
    return { success: false, error: errMsg(err) };
  }
}

/** Enable or disable an MCP server without deleting its definition. */
export function setMcpServerEnabled(tool: string, name: string, enabled: boolean): McpEditResult {
  const configPath = getMcpConfigPath(tool);
  if (!configPath) return { success: false, error: "Unknown tool" };
  if (!existsSync(configPath)) return { success: false, error: "Config file not found" };

  try {
    const format = formatFor(tool, configPath);
    if (format === "toml") {
      const ok = setCodexMcpServerEnabled(configPath, name, enabled);
      return ok ? { success: true } : { success: false, error: `Server "${name}" not found` };
    }
    if (format !== "json") return { success: false, error: "Unsupported config format" };

    const { data, enabled: enabledMap, disabled: disabledMap } = readJsonMaps(configPath, tool);
    const entry = enabledMap[name] ?? disabledMap[name];
    if (!entry) return { success: false, error: `Server "${name}" not found` };
    dropKey(enabledMap, name);
    dropKey(disabledMap, name);
    if (enabled) enabledMap[name] = entry;
    else disabledMap[name] = entry;
    writeJsonMaps(configPath, data, enabledMap, disabledMap, tool);
    return { success: true };
  } catch (err) {
    return { success: false, error: errMsg(err) };
  }
}
