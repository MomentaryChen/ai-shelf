import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { base64UrlEncode } from "../../shared/remote-e2ee.js";
import { parsePairFragment } from "./hash.js";

const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const desktopKey = Uint8Array.from({ length: 33 }, (_, i) => (i === 0 ? 0x03 : 200 - i));
const S = base64UrlEncode(secret);
const DK = base64UrlEncode(desktopKey);

describe("parsePairFragment", () => {
  it("reads the secret and the desktop key and leaves an empty fragment", () => {
    const parsed = parsePairFragment(`#pair=${S}&dk=${DK}`);
    assert.equal(parsed.present, true);
    assert.equal(parsed.rest, "");
    assert.deepEqual(parsed.offer?.secret, secret);
    assert.deepEqual(parsed.offer?.desktopKey, desktopKey);
  });

  it("does not care about the order of the two entries", () => {
    const parsed = parsePairFragment(`#dk=${DK}&pair=${S}`);
    assert.deepEqual(parsed.offer?.secret, secret);
    assert.deepEqual(parsed.offer?.desktopKey, desktopKey);
  });

  it("returns nothing for an empty or unrelated fragment", () => {
    assert.deepEqual(parsePairFragment(""), { present: false, offer: null, rest: "" });
    assert.deepEqual(parsePairFragment("#"), { present: false, offer: null, rest: "" });
    assert.deepEqual(parsePairFragment("#section"), {
      present: false,
      offer: null,
      rest: "#section",
    });
    assert.deepEqual(parsePairFragment("#repair=1&dkx=2"), {
      present: false,
      offer: null,
      rest: "#repair=1&dkx=2",
    });
  });

  it("keeps the other fragment entries", () => {
    const parsed = parsePairFragment(`#a=1&pair=${S}&b=2&dk=${DK}`);
    assert.ok(parsed.offer);
    assert.equal(parsed.rest, "#a=1&b=2");
  });

  it("strips a malformed offer from the URL without returning it", () => {
    const bad = [
      `#pair=${S}`,
      `#dk=${DK}`,
      `#pair=&dk=${DK}`,
      `#pair=${S.slice(1)}&dk=${DK}`,
      `#pair=${S}x&dk=${DK}`,
      `#pair=${S}&dk=${DK.slice(2)}`,
      `#pair=${S}=&dk=${DK}`,
      `#pair=${S.replace(/.$/, "+")}&dk=${DK}`,
      `#pair=${"x".repeat(300)}&dk=${DK}`,
      // 33 bytes, but not a compressed point's first byte.
      `#pair=${S}&dk=${base64UrlEncode(desktopKey.map((b, i) => (i === 0 ? 0x04 : b)))}`,
      // The v1 fragment.
      "#pair=abc123",
    ];
    for (const hash of bad) {
      assert.deepEqual(parsePairFragment(hash), { present: true, offer: null, rest: "" }, hash);
    }
  });

  it("refuses a fragment that names two secrets or two keys", () => {
    const other = base64UrlEncode(secret.map((b) => b ^ 0xff));
    assert.deepEqual(parsePairFragment(`#pair=${S}&dk=${DK}&pair=${other}&keep=1`), {
      present: true,
      offer: null,
      rest: "#keep=1",
    });
    assert.equal(parsePairFragment(`#pair=${S}&dk=${DK}&dk=${DK}`).offer, null);
  });
});
