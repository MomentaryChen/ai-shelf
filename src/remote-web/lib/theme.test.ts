import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_THEME_CHOICE,
  PALETTE_CHROME,
  PALETTE_NAMES,
  THEME_CHOICES,
  parseThemeChoice,
  resolvePalette,
  type ThemeChoice,
} from "./theme.js";

describe("parseThemeChoice", () => {
  it("reads back every choice it can store", () => {
    for (const choice of THEME_CHOICES) assert.equal(parseThemeChoice(choice), choice);
  });

  it("keeps the warm dark look when nothing was chosen", () => {
    assert.equal(DEFAULT_THEME_CHOICE, "warm");
    assert.equal(parseThemeChoice(null), "warm");
    assert.equal(parseThemeChoice(undefined), "warm");
    assert.equal(parseThemeChoice(""), "warm");
  });

  it("falls back on values this version did not write", () => {
    for (const raw of ["dark", "light", "Warm", " system", "classic", "toString", "__proto__"]) {
      assert.equal(parseThemeChoice(raw), "warm", raw);
    }
  });
});

describe("resolvePalette", () => {
  it("uses a named palette whatever the system says", () => {
    for (const name of PALETTE_NAMES) {
      assert.equal(resolvePalette(name, true), name);
      assert.equal(resolvePalette(name, false), name);
    }
  });

  it("follows the system with the classic pair", () => {
    assert.equal(resolvePalette("system", true), "classic-light");
    assert.equal(resolvePalette("system", false), "classic-dark");
  });

  it("never returns something that is not a palette", () => {
    assert.equal(resolvePalette("sepia" as ThemeChoice, true), "warm");
  });
});

describe("PALETTE_CHROME", () => {
  it("describes every palette", () => {
    assert.deepEqual(Object.keys(PALETTE_CHROME).sort(), [...PALETTE_NAMES].sort());
    assert.equal(PALETTE_CHROME["classic-light"].scheme, "light");
    assert.equal(PALETTE_CHROME.warm.scheme, "dark");
    assert.equal(PALETTE_CHROME["classic-dark"].scheme, "dark");
  });
});
