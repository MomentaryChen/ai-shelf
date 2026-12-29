import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePairHash } from "./hash.js";

describe("parsePairHash", () => {
  it("reads the code and leaves an empty fragment", () => {
    assert.deepEqual(parsePairHash("#pair=abc123"), { code: "abc123", rest: "" });
  });

  it("returns no code for an empty or unrelated fragment", () => {
    assert.deepEqual(parsePairHash(""), { code: null, rest: "" });
    assert.deepEqual(parsePairHash("#"), { code: null, rest: "" });
    assert.deepEqual(parsePairHash("#section"), { code: null, rest: "#section" });
  });

  it("keeps the other fragment entries", () => {
    assert.deepEqual(parsePairHash("#a=1&pair=xyz&b=2"), { code: "xyz", rest: "#a=1&b=2" });
  });

  it("decodes percent escapes", () => {
    assert.equal(parsePairHash("#pair=a%2Bb%3D").code, "a+b=");
  });

  it("strips a malformed entry from the URL without returning a code", () => {
    assert.deepEqual(parsePairHash("#pair=%E0%A4%A"), { code: null, rest: "" });
    assert.deepEqual(parsePairHash("#pair="), { code: null, rest: "" });
    assert.deepEqual(parsePairHash(`#pair=${"x".repeat(300)}`), { code: null, rest: "" });
  });

  it("uses the first code and drops repeats", () => {
    assert.deepEqual(parsePairHash("#pair=one&pair=two"), { code: "one", rest: "" });
  });

  it("does not match a key that only ends in pair", () => {
    assert.deepEqual(parsePairHash("#repair=1"), { code: null, rest: "#repair=1" });
  });
});
