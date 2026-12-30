import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextSgrMouseMode, wheelReport } from "./wheel.js";

describe("wheelReport", () => {
  it("uses the SGR form when the program asked for it", () => {
    assert.equal(wheelReport("up", 10, 5, true), "\x1b[<64;10;5M");
    assert.equal(wheelReport("down", 300, 80, true), "\x1b[<65;300;80M");
  });

  it("has its own buttons for sideways", () => {
    assert.equal(wheelReport("left", 10, 5, true), "\x1b[<66;10;5M");
    assert.equal(wheelReport("right", 10, 5, true), "\x1b[<67;10;5M");
  });

  it("falls back to the one-byte form", () => {
    assert.equal(wheelReport("up", 1, 1, false), "\x1b[M`!!");
    assert.equal(wheelReport("down", 2, 3, false), '\x1b[Ma"#');
  });

  it("gives up when the one-byte form cannot hold the cell", () => {
    assert.equal(wheelReport("up", 224, 1, false), null);
  });

  it("clamps to the first cell", () => {
    assert.equal(wheelReport("up", 0, -3, true), "\x1b[<64;1;1M");
  });
});

describe("nextSgrMouseMode", () => {
  it("turns on and off with mode 1006 only", () => {
    assert.equal(nextSgrMouseMode(false, [1000, 1006], true), true);
    assert.equal(nextSgrMouseMode(true, [1006], false), false);
    assert.equal(nextSgrMouseMode(true, [1000], false), true);
    assert.equal(nextSgrMouseMode(false, [1049], true), false);
  });
});
