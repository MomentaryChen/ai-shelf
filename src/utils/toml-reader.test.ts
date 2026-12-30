import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseToml } from "./toml-reader.js";

describe("parseToml", () => {
  it("reads every kind of string", () => {
    const text = [
      String.raw`basic = "C:\\dir\\f \"q\" \u4e2d # no comment" # comment`,
      String.raw`literal = 'C:\dir\f # "x"'`,
      'multi = """',
      "line 1",
      "[not.a.table]",
      String.raw`joined \ `.trimEnd(),
      '    here ""quoted"""""',
      "raw = '''",
      String.raw`C:\new`,
      "it''s'''",
    ].join("\n");
    assert.deepEqual(parseToml(text).root, {
      basic: 'C:\\dir\\f "q" 中 # no comment',
      literal: 'C:\\dir\\f # "x"',
      multi: 'line 1\n[not.a.table]\njoined here ""quoted""',
      raw: "C:\\new\nit''s",
    });
  });

  it("reads arrays over several lines, with comments and a trailing comma", () => {
    const text = "args = [ # first ]\n  \"a, ]\", # second\r\n  [1, 2],\n\n  '#',\n]\nnext = 1\n";
    assert.deepEqual(parseToml(text).root, { args: ["a, ]", [1, 2], "#"], next: 1 });
  });

  it("reads inline tables, dotted keys, sub-tables and arrays of tables", () => {
    const text = [
      'a = { "x y" = 1, b.c = [true, { d = "}" }] }',
      'q."r.s".t = 0x1F',
      "[t.u]",
      "n = -1_000.5",
      "[[list]]",
      "v = 1",
      "[[list]]",
      "[list.sub]",
      "v = 2",
    ].join("\n");
    assert.deepEqual(parseToml(text).root, {
      a: { "x y": 1, b: { c: [true, { d: "}" }] } },
      q: { "r.s": { t: 31 } },
      t: { u: { n: -1000.5 } },
      list: [{ v: 1 }, { sub: { v: 2 } }],
    });
  });

  it("marks values that have no exact JS form", () => {
    const text = "d = 2024-01-02 03:04:05Z\nn = nan\nbig = [9007199254740993]\nok = 1 # c\n";
    const { statements } = parseToml(text);
    assert.deepEqual(
      statements.map((s) => s.inexact),
      [true, true, true, false],
    );
  });

  it("reports the line of an error", () => {
    const broken = [
      "a = [1\nb = 2",
      'a = 1\nb = "x',
      "a = 1\n[mcp servers]",
      "a = 1\na = 2",
      "[a]\n[a]",
      "a = {}\n[a.b]",
      "a = 1\nb = yes",
      "a = 1\nb",
      'a = "\\q"',
      'a = 1\nb = """x',
      "a = 1 b = 2",
    ];
    for (const text of broken)
      assert.throws(() => parseToml(text), /^Error: TOML error on line \d/);
    assert.throws(() => parseToml("a = 1\n\nb = yes"), /line 3/);
  });
});
