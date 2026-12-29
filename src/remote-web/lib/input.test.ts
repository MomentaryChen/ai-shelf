import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { REMOTE_MAX_INPUT_CHARS } from "../../shared/remote-protocol.js";
import { isTerminalReply, splitInput } from "./input.js";

describe("splitInput", () => {
  it("returns short input as one frame", () => {
    assert.deepEqual(splitInput("ls\r"), ["ls\r"]);
  });

  it("returns nothing for empty input", () => {
    assert.deepEqual(splitInput(""), []);
  });

  it("cuts a long paste into frames within the limit", () => {
    const data = "a".repeat(REMOTE_MAX_INPUT_CHARS * 2 + 10);
    const frames = splitInput(data);
    assert.equal(frames.length, 3);
    assert.ok(frames.every((f) => f.length > 0 && f.length <= REMOTE_MAX_INPUT_CHARS));
    assert.equal(frames.join(""), data);
  });

  it("keeps a surrogate pair in one frame", () => {
    const frames = splitInput("ab😀cd", 3);
    assert.deepEqual(frames, ["ab", "😀c", "d"]);
    assert.equal(frames.join(""), "ab😀cd");
  });

  it("makes progress on a run of surrogate pairs", () => {
    const data = "😀".repeat(5);
    const frames = splitInput(data, 3);
    assert.equal(frames.join(""), data);
    assert.ok(frames.every((f) => f.length <= 3));
  });
});

describe("isTerminalReply", () => {
  it("recognises reports xterm sends on its own", () => {
    for (const reply of [
      "\x1b[?1;2c",
      "\x1b[>0;276;0c",
      "\x1b[12;40R",
      "\x1b[0n",
      "\x1b[?2026;2$y",
      "\x1b[8;24;80t",
      "\x1b[I",
      "\x1b[O",
      "\x1b]10;rgb:ffff/ffff/ffff\x1b\\",
      "\x1b]11;rgb:0000/0000/0000\x07",
      "\x1bP1$r0m\x1b\\",
    ]) {
      assert.equal(isTerminalReply(reply), true, JSON.stringify(reply));
    }
  });

  it("lets typed keys through", () => {
    for (const typed of [
      "a",
      "\r",
      "\x1b",
      "\x03",
      "\x1b[A",
      "\x1bOA",
      "\x1b[Z",
      "\x1b[5~",
      "\x1b[1;5C",
      "\x1b[H",
      "\x1bb",
      "\x1b[200~pasted\x1b[201~",
      "\x1b[<0;10;5M",
    ]) {
      assert.equal(isTerminalReply(typed), false, JSON.stringify(typed));
    }
  });
});
