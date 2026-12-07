import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickLogicalLine, wrappedBufferCell } from "./output-search-locate.js";

describe("pickLogicalLine", () => {
  const lines = ["older", "hello world", "hello world", "tail"];

  it("uses the aligned index when xterm dropped the older PTY lines", () => {
    const index = pickLogicalLine(lines, {
      line: 5,
      lineText: "hello world",
      lineCount: 8,
    });
    // 8 pty lines, 4 still visible → 4 dropped, so pty line 5 is view line 1.
    assert.equal(index, 1);
  });

  it("falls back to the closest copy of the same line", () => {
    const index = pickLogicalLine(lines, {
      line: 0,
      lineText: "hello world  ",
      lineCount: 4,
    });
    assert.equal(index, 1);
  });

  it("returns -1 when the line is gone", () => {
    assert.equal(
      pickLogicalLine(lines, { line: 0, lineText: "missing", lineCount: 4 }),
      -1,
    );
  });
});

describe("wrappedBufferCell", () => {
  it("keeps a short match on the first row", () => {
    assert.deepEqual(wrappedBufferCell(4, 80, 1), { rowOffset: 0, col: 4 });
  });

  it("steps into the next wrapped row and clamps past the end", () => {
    assert.deepEqual(wrappedBufferCell(90, 80, 2), { rowOffset: 1, col: 10 });
    assert.deepEqual(wrappedBufferCell(200, 80, 2), { rowOffset: 1, col: 79 });
  });
});
