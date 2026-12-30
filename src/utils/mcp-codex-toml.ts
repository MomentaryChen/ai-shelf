import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { backupFile, readTextForEdit } from "./config.js";
import { isTomlTable, parseToml, type TomlDocument, type TomlStatement } from "./toml-reader.js";

export type McpServerEntry = Record<string, unknown>;

const SERVERS_KEY = "mcp_servers";

interface CodexConfig {
  text: string;
  doc: TomlDocument;
  servers: Record<string, McpServerEntry>;
}

function parseCodexConfig(text: string): CodexConfig {
  const doc = parseToml(text);
  const table = Object.hasOwn(doc.root, SERVERS_KEY) ? doc.root[SERVERS_KEY] : {};
  if (!isTomlTable(table)) throw new Error(`"${SERVERS_KEY}" is not a table`);
  const servers = Object.fromEntries(
    Object.entries(table).filter((pair): pair is [string, McpServerEntry] => isTomlTable(pair[1])),
  );
  return { text, doc, servers };
}

/** Read a Codex `config.toml`; a missing file is an empty one. Throws when it is broken. */
function loadCodexConfig(configPath: string): CodexConfig {
  const text = readTextForEdit(configPath) ?? "";
  try {
    return parseCodexConfig(text);
  } catch (err) {
    throw new Error(`${configPath}: ${(err as Error).message}`, { cause: err });
  }
}

/** Parse the `[mcp_servers.NAME]` tables of Codex `config.toml`. Throws when it is broken. */
export function readCodexMcpServersStrict(configPath: string): Record<string, McpServerEntry> {
  return loadCodexConfig(configPath).servers;
}

/** Like the strict version, but a broken file has no servers. Never write based on this. */
export function readCodexMcpServers(configPath: string): Record<string, McpServerEntry> {
  try {
    return readCodexMcpServersStrict(configPath);
  } catch {
    return {};
  }
}

/** Back up and write the new text, after checking that it holds exactly these servers. */
function saveCodexConfig(
  configPath: string,
  text: string,
  expected: Record<string, McpServerEntry>,
): void {
  let written: unknown;
  try {
    written = parseCodexConfig(text).servers;
  } catch {
    /* reported below */
  }
  // Through JSON, so that only the values count.
  const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null));
  if (!isDeepStrictEqual(plain(written), plain(expected))) {
    throw new Error(`${configPath}: this change cannot be made safely, edit the file by hand`);
  }
  mkdirSync(dirname(configPath), { recursive: true });
  backupFile(configPath);
  writeFileSync(configPath, text, "utf-8");
}

function lineBreak(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** Append missing MCP servers to Codex `config.toml`. Skips names that already exist. */
export function appendCodexMcpServers(
  configPath: string,
  additions: Record<string, McpServerEntry>,
): string[] {
  const { text, servers } = loadCodexConfig(configPath);
  const added = Object.entries(additions)
    .filter(([name]) => !Object.hasOwn(servers, name))
    .map(([name, entry]): [string, McpServerEntry] => [name, adaptMcpForCodex(entry)]);
  if (added.length === 0) return [];

  const eol = lineBreak(text);
  let next = text;
  if (next.length > 0 && !next.endsWith("\n")) next += eol;
  if (next.length > 0 && !next.endsWith(eol + eol)) next += eol;
  next += added.map(([name, entry]) => formatCodexMcpServerBlock(name, entry, eol)).join(eol);

  saveCodexConfig(configPath, next, { ...servers, ...Object.fromEntries(added) });
  return added.map(([name]) => name);
}

function belongsToServer(path: string[], name: string): boolean {
  return path[0] === SERVERS_KEY && path[1] === name;
}

/**
 * The parts of the file that hold a server: each of its headers up to the last
 * key below it. Comments after that key may describe the next section, so they
 * are left out. Throws when the server is not written with `[mcp_servers.NAME]`.
 */
function findServerSections(statements: TomlStatement[], name: string): TomlStatement[] {
  const sections: TomlStatement[] = [];
  let inServer = false;
  for (const statement of statements) {
    const belongs = belongsToServer(statement.path, name);
    if (statement.kind !== "keyValue") {
      inServer = belongs;
      if (belongs) sections.push({ ...statement });
      continue;
    }
    const section = sections.at(-1);
    if (inServer && section) {
      section.end = statement.end;
      section.inexact ||= statement.inexact;
    } else if (belongs || (statement.path.length === 1 && statement.path[0] === SERVERS_KEY)) {
      throw new Error(
        `MCP server "${name}" is not in its own [${SERVERS_KEY}.${formatTomlKey(name)}] section, edit the file by hand`,
      );
    }
  }
  return sections;
}

/** Cut a section with the blank lines below it, so no gap is left. */
function cutSection(text: string, { start, end }: TomlStatement): string {
  return text.slice(0, start) + text.slice(end).replace(/^(?:[ \t]*\r?\n)+/, "");
}

/** Remove a server's `[mcp_servers.NAME]` sections. Returns false if absent. */
export function removeCodexMcpServer(configPath: string, name: string): boolean {
  const { text, doc, servers } = loadCodexConfig(configPath);
  if (!Object.hasOwn(servers, name)) return false;

  let next = text;
  for (const section of findServerSections(doc.statements, name).reverse()) {
    next = cutSection(next, section);
  }

  const expected = Object.fromEntries(Object.entries(servers).filter(([key]) => key !== name));
  saveCodexConfig(configPath, next, expected);
  return true;
}

/** Add a server to Codex config, or replace its sections where they are. */
export function upsertCodexMcpServer(
  configPath: string,
  name: string,
  rawEntry: McpServerEntry,
): void {
  const { text, doc, servers } = loadCodexConfig(configPath);
  if (!Object.hasOwn(servers, name)) {
    appendCodexMcpServers(configPath, { [name]: rawEntry });
    return;
  }

  const [first, ...others] = findServerSections(doc.statements, name);
  if (!first) throw new Error(`MCP server "${name}" not found`);
  if ([first, ...others].some((section) => section.inexact)) {
    throw new Error(
      `MCP server "${name}" has a date, inf, nan or very large number that would be lost, edit ${configPath} by hand`,
    );
  }
  const entry = adaptMcpForCodex(rawEntry);
  let next = text;
  for (const section of others.reverse()) next = cutSection(next, section);
  const block = formatCodexMcpServerBlock(name, entry, lineBreak(text));
  next = next.slice(0, first.start) + block + next.slice(first.end);
  saveCodexConfig(configPath, next, { ...servers, [name]: entry });
}

/**
 * Toggle the `enabled` flag of a Codex MCP server. Only that value (or one new
 * line) changes in the file. Returns false if the server is absent.
 */
export function setCodexMcpServerEnabled(
  configPath: string,
  name: string,
  enabled: boolean,
): boolean {
  const { text, doc, servers } = loadCodexConfig(configPath);
  const entry = Object.hasOwn(servers, name) ? servers[name] : undefined;
  if (!entry) return false;
  if ((entry["enabled"] ?? true) === enabled) return true;

  const own = doc.statements.filter((s) => belongsToServer(s.path, name));
  const flag = own.find(
    (s) => s.kind === "keyValue" && s.path.length === 3 && s.path[2] === "enabled",
  );
  const header = own.find((s) => s.kind === "table" && s.path.length === 2);
  let next: string;
  if (flag) {
    next = text.slice(0, flag.valueStart) + String(enabled) + text.slice(flag.valueEnd);
  } else if (header) {
    const eol = lineBreak(text);
    const before = text.slice(0, header.end);
    const gap = before.endsWith("\n") ? "" : eol;
    next = `${before}${gap}enabled = ${String(enabled)}${eol}${text.slice(header.end)}`;
  } else {
    throw new Error(
      `MCP server "${name}" has no [${SERVERS_KEY}.${formatTomlKey(name)}] section, edit ${configPath} by hand`,
    );
  }
  saveCodexConfig(configPath, next, { ...servers, [name]: { ...entry, enabled } });
  return true;
}

/** Normalize a JSON MCP entry for Codex TOML output. */
export function adaptMcpForCodex(entry: McpServerEntry): McpServerEntry {
  const out: McpServerEntry = {};
  for (const [key, value] of Object.entries(entry)) {
    // TOML has no null; a null setting means "not set".
    if (key === "type" || value === null || value === undefined) continue;
    out[key] = value;
  }
  if (out["enabled"] === undefined) out["enabled"] = true;
  return out;
}

/** Normalize a Codex MCP entry for JSON-based tools. */
export function adaptMcpFromCodex(entry: McpServerEntry): McpServerEntry {
  const out: McpServerEntry = { ...entry };
  delete out["enabled"];
  return out;
}

/** True when Codex config exists and can be read. */
export function validateCodexConfig(configPath: string): boolean {
  if (!existsSync(configPath)) return false;
  try {
    readCodexMcpServersStrict(configPath);
    return true;
  } catch {
    return false;
  }
}

/** Set or replace the top-level `model = "..."` in Codex `config.toml`. */
export function setCodexModel(configPath: string, model: string): void {
  const { text, doc, servers } = loadCodexConfig(configPath);
  const value = formatTomlValue(model);
  const current = doc.statements.find(
    (s) => s.kind === "keyValue" && s.path.length === 1 && s.path[0] === "model",
  );
  const top = text.startsWith("\uFEFF") ? 1 : 0;
  const next = current
    ? text.slice(0, current.valueStart) + value + text.slice(current.valueEnd)
    : `${text.slice(0, top)}model = ${value}${lineBreak(text)}${text.slice(top)}`;
  saveCodexConfig(configPath, next, servers);
}

/** The server as TOML sections, ending with a line break. */
function formatCodexMcpServerBlock(name: string, entry: McpServerEntry, eol: string): string {
  const header = `${SERVERS_KEY}.${formatTomlKey(name)}`;
  const { env, ...rest } = entry;
  const lines = [`[${header}]`];
  const envTable = isTomlTable(env) ? env : null;
  if (env !== undefined && !envTable) rest["env"] = env;

  for (const [key, value] of Object.entries(rest)) {
    lines.push(`${formatTomlKey(key)} = ${formatTomlValue(value)}`);
  }
  if (envTable) {
    lines.push("", `[${header}.env]`);
    for (const [key, value] of Object.entries(envTable)) {
      lines.push(`${formatTomlKey(key)} = ${formatTomlValue(value)}`);
    }
  }
  return lines.join(eol) + eol;
}

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : formatTomlString(key);
}

/** JSON escapes are valid in TOML, which also wants DEL escaped. */
function formatTomlString(value: string): string {
  return JSON.stringify(value).replaceAll("\x7f", "\\u007f");
}

function formatTomlValue(value: unknown): string {
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") return formatTomlString(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => formatTomlValue(item)).join(", ")}]`;
  }
  if (isTomlTable(value)) {
    const pairs = Object.entries(value).map(
      ([key, item]) => `${formatTomlKey(key)} = ${formatTomlValue(item)}`,
    );
    return pairs.length > 0 ? `{ ${pairs.join(", ")} }` : "{}";
  }
  throw new Error("TOML cannot store null values");
}
