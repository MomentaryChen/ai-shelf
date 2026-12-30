/**
 * A small TOML reader that also reports where each header and key sits in the
 * text, so one value can be changed without rewriting the rest of the file.
 * It throws on anything it does not understand.
 */

export type TomlTable = Record<string, unknown>;

export interface TomlStatement {
  kind: "table" | "arrayTable" | "keyValue";
  /** Full path from the top of the file. */
  path: string[];
  /** Whole lines, including the comment and line break at the end. */
  start: number;
  end: number;
  /** Position of the value (key/value statements only). */
  valueStart: number;
  valueEnd: number;
  /** The value has no exact JS form: a date, inf, nan or a very large integer. */
  inexact: boolean;
}

export interface TomlDocument {
  root: TomlTable;
  statements: TomlStatement[];
}

const BARE_KEY = /[A-Za-z0-9_-]+/y;
const DATE_OR_TIME =
  /(?:\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:[Zz]|[+-]\d\d:\d\d)?)?|\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(?![^\s,\]}#])/y;
const PLAIN_VALUE = /[^\s,\]}#]+/y;
const INTEGER =
  /^(?:[+-]?(?:0|[1-9](?:_?\d)*)|0x[\dA-Fa-f](?:_?[\dA-Fa-f])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$/;
const FLOAT = /^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?$/;
const SIMPLE_ESCAPES: Record<string, string> = {
  b: "\b",
  t: "\t",
  n: "\n",
  f: "\f",
  r: "\r",
  e: "\x1b",
  '"': '"',
  "\\": "\\",
};
const HEX_ESCAPE_LENGTH: Record<string, number> = { x: 2, u: 4, U: 8 };

export function isTomlTable(value: unknown): value is TomlTable {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Set a key as plain data, even when it is called `__proto__`. */
function setOwn(table: TomlTable, key: string, value: unknown): void {
  Object.defineProperty(table, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

export function parseToml(text: string): TomlDocument {
  const root: TomlTable = {};
  const statements: TomlStatement[] = [];
  /** Inline tables cannot be extended later. */
  const closed = new Set<unknown>();
  /** Tables that already have their own `[header]`. */
  const headed = new Set<unknown>();
  /** Arrays made by `[[header]]`. */
  const tableArrays = new Set<unknown>();
  let pos = text.startsWith("\uFEFF") ? 1 : 0;
  let inexact = false;

  function fail(message: string, at = pos): never {
    const line = text.slice(0, at).split("\n").length;
    throw new Error(`TOML error on line ${String(line)}: ${message}`);
  }

  function match(pattern: RegExp): string | undefined {
    pattern.lastIndex = pos;
    const found = pattern.exec(text)?.[0];
    if (found !== undefined) pos += found.length;
    return found;
  }

  function skipSpaces(): void {
    match(/[ \t]*/y);
  }

  /** Skip spaces, line breaks and comments. */
  function skipBlank(): void {
    match(/(?:[ \t\r\n]|#[^\n]*)*/y);
  }

  function expect(token: string): void {
    if (!text.startsWith(token, pos)) fail(`expected ${token}`);
    pos += token.length;
  }

  function readEscape(): string {
    const at = pos;
    const code = text.charAt(pos + 1);
    pos += 2;
    const simple = SIMPLE_ESCAPES[code];
    if (simple !== undefined) return simple;
    const length = HEX_ESCAPE_LENGTH[code];
    const hex = length ? text.slice(pos, pos + length) : "";
    const point = parseInt(hex, 16);
    const valid = /^[\dA-Fa-f]+$/.test(hex) && hex.length === length;
    if (!valid || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) {
      fail("unknown escape in a string", at);
    }
    pos += hex.length;
    return String.fromCodePoint(point);
  }

  function readMultilineString(quote: string): string {
    const at = pos;
    const fence = quote.repeat(3);
    pos += 3;
    match(/\r?\n/y); // a line break right after the opening quotes is not content
    let value = "";
    while (!text.startsWith(fence, pos)) {
      if (pos >= text.length) fail("string is not closed", at);
      if (quote === '"' && text[pos] === "\\") {
        // A backslash at the end of a line joins it with the next text.
        if (match(/\\[ \t]*\r?\n\s*/y) === undefined) value += readEscape();
      } else {
        value += text.charAt(pos++);
      }
    }
    pos += 3;
    // Up to two quotes may sit right before the closing three.
    for (let extra = 0; extra < 2 && text[pos] === quote; extra++) {
      value += quote;
      pos++;
    }
    return value;
  }

  function readString(): string {
    const at = pos;
    const quote = text.charAt(pos++);
    let value = "";
    while (text[pos] !== quote) {
      if (pos >= text.length || text[pos] === "\n") fail("string is not closed", at);
      if (quote === '"' && text[pos] === "\\") value += readEscape();
      else value += text.charAt(pos++);
    }
    pos++;
    return value;
  }

  function readKeyPath(): string[] {
    const path: string[] = [];
    for (;;) {
      skipSpaces();
      const quoted = text[pos] === '"' || text[pos] === "'";
      path.push(quoted ? readString() : (match(BARE_KEY) ?? fail("expected a key")));
      skipSpaces();
      if (text[pos] !== ".") return path;
      pos++;
    }
  }

  /** Follow a path of tables, creating the missing ones. */
  function openTable(from: TomlTable, path: string[]): TomlTable {
    let table = from;
    for (const key of path) {
      if (!Object.hasOwn(table, key)) setOwn(table, key, {});
      let next = table[key];
      if (tableArrays.has(next)) next = (next as unknown[]).at(-1);
      if (!isTomlTable(next) || closed.has(next)) fail(`"${key}" is already defined`);
      table = next;
    }
    return table;
  }

  function assign(table: TomlTable, path: string[], value: unknown): void {
    const parent = openTable(table, path.slice(0, -1));
    const key = path.at(-1) ?? "";
    if (Object.hasOwn(parent, key)) fail(`"${key}" is already defined`);
    setOwn(parent, key, value);
  }

  function readArray(): unknown[] {
    const items: unknown[] = [];
    pos++;
    for (;;) {
      skipBlank();
      if (text[pos] === "]") break;
      items.push(readValue());
      skipBlank();
      if (text[pos] === "]") break;
      expect(",");
    }
    pos++;
    return items;
  }

  function readInlineTable(): TomlTable {
    const table: TomlTable = {};
    pos++;
    for (;;) {
      skipBlank();
      if (text[pos] === "}") break;
      const path = readKeyPath();
      expect("=");
      skipSpaces();
      assign(table, path, readValue());
      skipBlank();
      if (text[pos] === "}") break;
      expect(",");
    }
    pos++;
    closed.add(table);
    return table;
  }

  function readValue(): unknown {
    const ch = text.charAt(pos);
    if (ch === '"' || ch === "'") {
      return text.startsWith(ch.repeat(3), pos) ? readMultilineString(ch) : readString();
    }
    if (ch === "[") return readArray();
    if (ch === "{") return readInlineTable();

    const date = match(DATE_OR_TIME);
    if (date !== undefined) {
      inexact = true;
      return date;
    }
    const at = pos;
    const raw = match(PLAIN_VALUE) ?? fail("expected a value");
    if (raw === "true") return true;
    if (raw === "false") return false;
    if (/^[+-]?(?:inf|nan)$/.test(raw)) {
      inexact = true;
      return raw;
    }
    const isInteger = INTEGER.test(raw);
    if (!isInteger && !FLOAT.test(raw)) fail("cannot read the value", at);
    const value = Number(raw.replace(/_/g, ""));
    if (!Number.isFinite(value) || (isInteger && !Number.isSafeInteger(value))) inexact = true;
    return value;
  }

  let tablePath: string[] = [];
  let table = root;

  while (pos < text.length) {
    const start = pos;
    skipSpaces();
    let statement: TomlStatement | null = null;

    if (text[pos] === "[") {
      const isArray = text[pos + 1] === "[";
      pos += isArray ? 2 : 1;
      tablePath = readKeyPath();
      expect(isArray ? "]]" : "]");
      if (isArray) {
        const parent = openTable(root, tablePath.slice(0, -1));
        const key = tablePath.at(-1) ?? "";
        if (!Object.hasOwn(parent, key)) {
          setOwn(parent, key, []);
          tableArrays.add(parent[key]);
        }
        const list = parent[key];
        if (!tableArrays.has(list)) fail(`"${key}" is already defined`);
        table = {};
        (list as unknown[]).push(table);
      } else {
        table = openTable(root, tablePath);
      }
      if (headed.has(table)) fail(`[${tablePath.join(".")}] is defined twice`);
      headed.add(table);
      const kind = isArray ? "arrayTable" : "table";
      statement = { kind, path: tablePath, start, end: 0, valueStart: 0, valueEnd: 0, inexact };
    } else if (pos < text.length && !/[#\r\n]/.test(text.charAt(pos))) {
      const keyPath = readKeyPath();
      expect("=");
      skipSpaces();
      const valueStart = pos;
      inexact = false;
      const value = readValue();
      const path = [...tablePath, ...keyPath];
      statement = { kind: "keyValue", path, start, end: 0, valueStart, valueEnd: pos, inexact };
      assign(table, keyPath, value);
      inexact = false;
    }

    skipSpaces();
    match(/#[^\n]*/y);
    if (pos < text.length && match(/\r?\n/y) === undefined) fail("unexpected text after a value");
    if (statement) statements.push({ ...statement, end: pos });
  }

  return { root, statements };
}
