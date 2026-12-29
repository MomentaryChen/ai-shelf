import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  NO_MODIFIERS,
  applyStickyModifiers,
  barKeySequence,
  controlCharacter,
  hasModifier,
  toggleModifier,
} from "./keys.js";

const CTRL = { ctrl: true, alt: false };
const ALT = { ctrl: false, alt: true };
const CTRL_ALT = { ctrl: true, alt: true };

describe("barKeySequence", () => {
  it("sends the plain keys", () => {
    assert.equal(barKeySequence("enter"), "\r");
    assert.equal(barKeySequence("esc"), "\x1b");
    assert.equal(barKeySequence("tab"), "\t");
    assert.equal(barKeySequence("shift-tab"), "\x1b[Z");
    assert.equal(barKeySequence("ctrl-c"), "\x03");
    assert.equal(barKeySequence("/"), "/");
    assert.equal(barKeySequence("-"), "-");
    assert.equal(barKeySequence("|"), "|");
    assert.equal(barKeySequence("~"), "~");
  });

  it("sends cursor keys in normal mode", () => {
    assert.equal(barKeySequence("up"), "\x1b[A");
    assert.equal(barKeySequence("down"), "\x1b[B");
    assert.equal(barKeySequence("right"), "\x1b[C");
    assert.equal(barKeySequence("left"), "\x1b[D");
    assert.equal(barKeySequence("home"), "\x1b[H");
    assert.equal(barKeySequence("end"), "\x1b[F");
    assert.equal(barKeySequence("pgup"), "\x1b[5~");
    assert.equal(barKeySequence("pgdn"), "\x1b[6~");
  });

  it("switches cursor keys to SS3 in application cursor mode", () => {
    const ctx = { applicationCursor: true };
    assert.equal(barKeySequence("up", NO_MODIFIERS, ctx), "\x1bOA");
    assert.equal(barKeySequence("home", NO_MODIFIERS, ctx), "\x1bOH");
    assert.equal(barKeySequence("pgup", NO_MODIFIERS, ctx), "\x1b[5~");
  });

  it("encodes modifiers on cursor keys, ignoring application mode", () => {
    assert.equal(barKeySequence("left", CTRL), "\x1b[1;5D");
    assert.equal(barKeySequence("right", ALT), "\x1b[1;3C");
    assert.equal(barKeySequence("up", CTRL_ALT), "\x1b[1;7A");
    assert.equal(barKeySequence("end", CTRL, { applicationCursor: true }), "\x1b[1;5F");
    assert.equal(barKeySequence("pgdn", CTRL), "\x1b[6;5~");
  });

  it("applies modifiers to the character keys", () => {
    assert.equal(barKeySequence("/", CTRL), "\x1f");
    assert.equal(barKeySequence("-", ALT), "\x1b-");
    assert.equal(barKeySequence("|", CTRL), "\x1c");
    assert.equal(barKeySequence("tab", ALT), "\x1b\t");
    assert.equal(barKeySequence("esc", ALT), "\x1b\x1b");
  });
});

describe("controlCharacter", () => {
  it("maps letters in either case", () => {
    assert.equal(controlCharacter("c"), "\x03");
    assert.equal(controlCharacter("C"), "\x03");
    assert.equal(controlCharacter("a"), "\x01");
    assert.equal(controlCharacter("z"), "\x1a");
  });

  it("maps the punctuation aliases", () => {
    assert.equal(controlCharacter("["), "\x1b");
    assert.equal(controlCharacter(" "), "\x00");
    assert.equal(controlCharacter("\\"), "\x1c");
    assert.equal(controlCharacter("]"), "\x1d");
    assert.equal(controlCharacter("_"), "\x1f");
    assert.equal(controlCharacter("?"), "\x7f");
  });

  it("returns null when Ctrl means nothing", () => {
    assert.equal(controlCharacter("1"), null);
    assert.equal(controlCharacter("é"), null);
    assert.equal(controlCharacter("ab"), null);
    assert.equal(controlCharacter(""), null);
  });
});

describe("sticky modifiers", () => {
  it("toggles on and off", () => {
    const armed = toggleModifier(NO_MODIFIERS, "ctrl");
    assert.deepEqual(armed, { ctrl: true, alt: false });
    assert.equal(hasModifier(armed), true);
    assert.deepEqual(toggleModifier(armed, "ctrl"), NO_MODIFIERS);
    assert.deepEqual(toggleModifier(armed, "alt"), { ctrl: true, alt: true });
    assert.equal(hasModifier(NO_MODIFIERS), false);
  });

  it("leaves input alone when nothing is armed", () => {
    assert.deepEqual(applyStickyModifiers("c", NO_MODIFIERS), { data: "c", consumed: false });
  });

  it("turns the next typed key into its control character", () => {
    assert.deepEqual(applyStickyModifiers("c", CTRL), { data: "\x03", consumed: true });
    assert.deepEqual(applyStickyModifiers("D", CTRL), { data: "\x04", consumed: true });
  });

  it("prefixes ESC for Alt", () => {
    assert.deepEqual(applyStickyModifiers("b", ALT), { data: "\x1bb", consumed: true });
    assert.deepEqual(applyStickyModifiers("c", CTRL_ALT), { data: "\x1b\x03", consumed: true });
  });

  it("is used up even when Ctrl has no mapping for the key", () => {
    assert.deepEqual(applyStickyModifiers("1", CTRL), { data: "1", consumed: true });
    assert.deepEqual(applyStickyModifiers("\r", CTRL), { data: "\r", consumed: true });
  });

  it("modifies only the first character of a committed word", () => {
    assert.deepEqual(applyStickyModifiers("cat", CTRL), { data: "\x03at", consumed: true });
    assert.deepEqual(applyStickyModifiers("😀x", ALT), { data: "\x1b😀x", consumed: true });
  });

  it("passes escape sequences through and stays armed", () => {
    assert.deepEqual(applyStickyModifiers("\x1b[A", CTRL), { data: "\x1b[A", consumed: false });
  });

  it("applies Alt to a lone Escape", () => {
    assert.deepEqual(applyStickyModifiers("\x1b", ALT), { data: "\x1b\x1b", consumed: true });
  });

  it("ignores empty input", () => {
    assert.deepEqual(applyStickyModifiers("", CTRL), { data: "", consumed: false });
  });
});

describe("Enter on the bar", () => {
  it("sends a carriage return, with ESC in front for Alt", () => {
    assert.equal(barKeySequence("enter", CTRL), "\r");
    assert.equal(barKeySequence("enter", ALT), "\x1b\r");
    assert.equal(barKeySequence("enter", NO_MODIFIERS, { applicationCursor: true }), "\r");
  });
});
