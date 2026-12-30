import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { MCP_SYNC_TOOL_IDS } from "../tools.js";
import {
  backupFile,
  getMcpConfigPath,
  objectForEdit,
  readJsonForEdit,
  tryReadJson,
  writeJson,
} from "./config.js";
import {
  adaptMcpForCodex,
  adaptMcpFromCodex,
  appendCodexMcpServers,
  readCodexMcpServers,
  readCodexMcpServersStrict,
  validateCodexConfig,
  type McpServerEntry,
} from "./mcp-codex-toml.js";
import {
  OPENCODE_MCP_KEY,
  adaptMcpForOpenCode,
  adaptMcpFromOpenCode,
  migrateOpenCodeLegacyMcp,
  openCodeMcpEntries,
  readOpenCodeMcpServers,
} from "./mcp-opencode.js";

export type McpServersMap = Record<string, McpServerEntry>;

export const SYNC_TOOLS = MCP_SYNC_TOOL_IDS;

function isCodexTool(tool: string): boolean {
  return tool === "codex";
}

function isOpenCodeTool(tool: string): boolean {
  return tool === "opencode";
}

/** Validate an MCP config file for a given tool (JSON or Codex TOML). */
export function validateMcpConfigPath(tool: string, configPath: string): boolean {
  if (!existsSync(configPath)) return false;
  if (isCodexTool(tool) || configPath.endsWith(".toml")) {
    return validateCodexConfig(configPath);
  }
  return tryReadJson(configPath) !== null;
}

/** Read MCP servers from a tool's config file. */
export function readMcpServers(tool: string): McpServersMap {
  const configPath = getMcpConfigPath(tool);
  if (!configPath || !existsSync(configPath)) return {};

  if (isCodexTool(tool)) {
    const servers = readCodexMcpServers(configPath);
    return Object.fromEntries(
      Object.entries(servers).map(([name, entry]) => [name, adaptMcpFromCodex(entry)]),
    );
  }

  if (isOpenCodeTool(tool)) {
    const servers = readOpenCodeMcpServers(configPath);
    return Object.fromEntries(
      Object.entries(servers).map(([name, entry]) => [name, adaptMcpFromOpenCode(entry)]),
    );
  }

  const data = tryReadJson<Record<string, unknown>>(configPath);
  if (!data) return {};
  const servers = data["mcpServers"];
  if (servers && typeof servers === "object") {
    return servers as McpServersMap;
  }
  return {};
}

/** Adapt an MCP entry for a target tool's config format. */
export function adaptMcpEntry(source: McpServerEntry, tool: string): McpServerEntry {
  if (isCodexTool(tool)) return adaptMcpForCodex(source);
  if (isOpenCodeTool(tool)) return adaptMcpForOpenCode(source);

  const adapted = { ...source };
  if (tool === "cursor" && !adapted["type"]) {
    adapted["type"] = adapted["url"] ? "streamableHttp" : "command";
  } else if (tool !== "cursor") {
    delete adapted["type"];
  }
  return adapted;
}

export interface McpSyncWriteResult {
  added: string[];
  skipped: string[];
  error?: string;
}

/** Write missing MCP servers into a tool's config. */
export function writeMcpServers(
  tool: string,
  serverNames: string[],
  allServers: McpServersMap,
): McpSyncWriteResult {
  const configPath = getMcpConfigPath(tool);
  if (!configPath) {
    return { added: [], skipped: [], error: "Unknown tool" };
  }

  const added: string[] = [];
  const skipped: string[] = [];

  try {
    if (isCodexTool(tool)) {
      const existing = readCodexMcpServersStrict(configPath);
      const additions: McpServersMap = {};

      for (const name of serverNames) {
        if (Object.hasOwn(existing, name)) {
          skipped.push(name);
          continue;
        }
        const source = allServers[name];
        if (!source) continue;
        additions[name] = adaptMcpEntry(source, tool);
      }

      const written = appendCodexMcpServers(configPath, additions);
      added.push(...written);
      return { added, skipped };
    }

    const data = readJsonForEdit(configPath);
    const section = (key: string) =>
      objectForEdit<McpServerEntry>(data[key], `"${key}" in ${configPath}`);
    const existing = section("mcpServers");

    if (isOpenCodeTool(tool)) {
      section(OPENCODE_MCP_KEY);
      // Fold any legacy `mcpServers` block (written by older versions) into `mcp`.
      const migrated = migrateOpenCodeLegacyMcp(data);
      const openCode = openCodeMcpEntries(data);
      for (const name of serverNames) {
        if (openCode[name]) {
          skipped.push(name);
          continue;
        }
        const source = allServers[name];
        if (!source) continue;
        openCode[name] = adaptMcpEntry(source, tool);
        added.push(name);
      }
      if (added.length > 0 || migrated) {
        backupFile(configPath);
        data[OPENCODE_MCP_KEY] = openCode;
        mkdirSync(dirname(configPath), { recursive: true });
        writeJson(configPath, data);
      }
      return { added, skipped };
    }

    for (const name of serverNames) {
      if (existing[name]) {
        skipped.push(name);
        continue;
      }
      const source = allServers[name];
      if (!source) continue;
      existing[name] = adaptMcpEntry(source, tool);
      added.push(name);
    }

    if (added.length > 0) {
      backupFile(configPath);
      data["mcpServers"] = existing;
      writeJson(configPath, data);
    }

    return { added, skipped };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { added: [], skipped: [], error: message };
  }
}

/**
 * Collect the union of all MCP servers across sync-enabled tools.
 * When `sourceTool` is set, that tool's entries win for content (source of truth).
 */
export function collectAllMcpServers(sourceTool?: string): McpServersMap {
  const allServers: McpServersMap = {};
  const preferred =
    sourceTool && (SYNC_TOOLS as readonly string[]).includes(sourceTool) ? sourceTool : undefined;
  const order = preferred
    ? [preferred, ...SYNC_TOOLS.filter((t) => t !== preferred)]
    : [...SYNC_TOOLS];

  for (const tool of order) {
    const servers = readMcpServers(tool);
    for (const [name, config] of Object.entries(servers)) {
      if (!allServers[name]) allServers[name] = config;
    }
  }
  return allServers;
}
