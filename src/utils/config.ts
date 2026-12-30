import { existsSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { canonicalToolId } from "../tools.js";
import { parseToml } from "./toml-reader.js";

export function home(...segments: string[]): string {
  return join(homedir(), ...segments);
}

export function cwd(...segments: string[]): string {
  return join(process.cwd(), ...segments);
}

/** True when an env-var value is usable as an absolute directory override. */
function envDir(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  return isAbsolute(raw) ? raw : undefined;
}

/**
 * XDG base config directory: `$XDG_CONFIG_HOME` when set to an absolute path
 * (per the XDG spec relative values are ignored), else `~/.config`.
 */
export function xdgConfigHome(...segments: string[]): string {
  return join(envDir("XDG_CONFIG_HOME") ?? home(".config"), ...segments);
}

/** Claude Code config dir: `$CLAUDE_CONFIG_DIR` when set, else `~/.claude`. */
export function claudeConfigDir(...segments: string[]): string {
  return join(envDir("CLAUDE_CONFIG_DIR") ?? home(".claude"), ...segments);
}

/**
 * Claude Code global state file (user + local-scoped MCP, `projects` map).
 * Lives inside `$CLAUDE_CONFIG_DIR` when that is set, else `~/.claude.json`.
 */
export function claudeJsonPath(): string {
  const dir = envDir("CLAUDE_CONFIG_DIR");
  return dir ? join(dir, ".claude.json") : home(".claude.json");
}

/** Codex home: `$CODEX_HOME` when set, else `~/.codex`. */
export function codexHome(...segments: string[]): string {
  return join(envDir("CODEX_HOME") ?? home(".codex"), ...segments);
}

/** OpenCode global config dir (`$XDG_CONFIG_HOME/opencode`). */
export function opencodeConfigDir(...segments: string[]): string {
  return xdgConfigHome("opencode", ...segments);
}

/**
 * OpenCode global config file: the first existing of `opencode.json` /
 * `opencode.jsonc`, defaulting to `opencode.json` when neither exists.
 */
export function opencodeConfigPath(): string {
  const json = opencodeConfigDir("opencode.json");
  return [json, opencodeConfigDir("opencode.jsonc")].find((p) => existsSync(p)) ?? json;
}

export function findExistingPaths(candidates: string[]): string[] {
  return candidates.filter((p) => existsSync(p));
}

/**
 * Strip comments and trailing commas from JSONC text.
 * Uses a state machine to correctly skip string literals.
 */
function stripJsonComments(text: string): string {
  let result = "";
  /** Where the last comma sits in `result` while only blanks follow it, else -1. */
  let openComma = -1;
  let i = text.startsWith("\uFEFF") ? 1 : 0;
  let inString = false;

  while (i < text.length) {
    const ch = text.charAt(i);

    if (inString) {
      if (ch === "\\") {
        result += ch + text.charAt(i + 1);
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      result += ch;
      i++;
      continue;
    }

    // Block comment
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }

    // Single-line comment
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }

    // Drop a trailing comma before } or ]
    if ((ch === "}" || ch === "]") && openComma >= 0) {
      result = result.slice(0, openComma) + result.slice(openComma + 1);
    }
    if (ch === ",") openComma = result.length;
    else if (/\S/.test(ch)) openComma = -1;

    if (ch === '"') inString = true;
    result += ch;
    i++;
  }

  return result;
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- callers name the shape they expect
export function tryReadJson<T = unknown>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(stripJsonComments(readFileSync(filePath, "utf-8"))) as T;
  } catch {
    return null;
  }
}

/**
 * Parse JSON leniently (comments and trailing commas allowed). Throws on
 * genuinely malformed input. Used to validate editor content before writing.
 */
export function parseJsonLoose(text: string): unknown {
  return JSON.parse(stripJsonComments(text));
}

/**
 * Text of a config file that is about to be edited, or null when it is missing.
 * Throws when it cannot be read or is not UTF-8: writing such text back would
 * damage it.
 */
export function readTextForEdit(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  const bytes = readFileSync(filePath);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${filePath} is not a UTF-8 text file`);
  }
}

/** The value as an object; a missing one is `{}`. Throws on any other type. */
export function objectForEdit<T = unknown>(value: unknown, label: string): Record<string, T> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} is not a JSON object`);
  }
  return value as Record<string, T>;
}

/**
 * Read a JSON config that is about to be edited and written back. Only a
 * missing or blank file counts as `{}`; a broken one throws, so that an edit
 * can never replace it. Use `tryReadJson` only for reading.
 */
export function readJsonForEdit(filePath: string): Record<string, unknown> {
  const text = readTextForEdit(filePath);
  if (!text?.trim()) return {};
  let data: unknown;
  try {
    data = parseJsonLoose(text);
  } catch (err) {
    throw new Error(`${filePath} is not valid JSON: ${(err as Error).message}`, { cause: err });
  }
  if (data === null) throw new Error(`${filePath} is not a JSON object`);
  return objectForEdit(data, filePath);
}

/** False when a JSON or TOML file has a syntax error. Other files always count as readable. */
export function isReadableConfig(filePath: string): boolean {
  try {
    const text = readTextForEdit(filePath) ?? "";
    if (/\.jsonc?$/.test(filePath)) parseJsonLoose(text);
    if (filePath.endsWith(".toml")) parseToml(text);
    return true;
  } catch {
    return false;
  }
}

export function envPresent(name: string): boolean {
  return !!process.env[name];
}

/** Config file paths for each tool's MCP settings */
export function getMcpConfigPath(tool: string): string {
  switch (canonicalToolId(tool)) {
    case "claude":
      return claudeJsonPath();
    case "copilot":
      return process.env["COPILOT_HOME"]
        ? join(process.env["COPILOT_HOME"], "mcp-config.json")
        : home(".copilot", "mcp-config.json");
    case "cursor":
      return home(".cursor", "mcp.json");
    case "codex":
      return codexHome("config.toml");
    case "gemini":
      return home(".gemini", "settings.json");
    case "opencode":
      return opencodeConfigPath();
    default:
      return "";
  }
}

/** Backup a file before modifying it */
export function backupFile(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  const bakPath = `${filePath}.bak`;
  copyFileSync(filePath, bakPath);
  return bakPath;
}

/** Write JSON to file with pretty formatting */
export function writeJson(filePath: string, data: unknown): void {
  writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
}
