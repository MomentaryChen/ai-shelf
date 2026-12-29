import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getMessages, htmlLang, pickLocale } from "./i18n.js";

describe("pickLocale", () => {
  it("picks Chinese for any zh tag", () => {
    assert.equal(pickLocale(["zh-TW", "en-US"]), "zh");
    assert.equal(pickLocale(["zh-Hant-HK"]), "zh");
    assert.equal(pickLocale(["zh"]), "zh");
  });

  it("follows the preference order", () => {
    assert.equal(pickLocale(["en-GB", "zh-TW"]), "en");
    assert.equal(pickLocale(["ja-JP", "zh-TW", "en"]), "zh");
  });

  it("falls back to English", () => {
    assert.equal(pickLocale([]), "en");
    assert.equal(pickLocale(["fr-FR", "de"]), "en");
  });

  it("does not mistake other tags that start with the same letters", () => {
    assert.equal(pickLocale(["zha"]), "en");
  });
});

describe("messages", () => {
  it("has every string in both languages", () => {
    const en = getMessages("en");
    const zh = getMessages("zh");
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
    for (const [key, value] of Object.entries(zh)) {
      if (typeof value === "string") assert.ok(value.length > 0, key);
    }
  });

  it("formats counts and exit codes", () => {
    const en = getMessages("en");
    assert.equal(en.listWaiting(1), "1 terminal needs your input");
    assert.equal(en.listWaiting(3), "3 terminals need your input");
    assert.equal(en.processExited(null), "Process exited");
    assert.equal(en.processExited(1), "Process exited (code 1)");
    assert.match(getMessages("zh").processExited(0), /0/);
  });

  it("tags Chinese as Traditional", () => {
    assert.equal(htmlLang("zh"), "zh-Hant");
    assert.equal(htmlLang("en"), "en");
  });
});
