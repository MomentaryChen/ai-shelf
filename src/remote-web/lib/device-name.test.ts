import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deviceNameFromUserAgent } from "./device-name.js";

describe("deviceNameFromUserAgent", () => {
  it("names Chrome on Android", () => {
    assert.equal(
      deviceNameFromUserAgent(
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
      ),
      "Chrome on Android",
    );
  });

  it("tells Samsung Internet and Edge from Chrome", () => {
    assert.equal(
      deviceNameFromUserAgent(
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
      ),
      "Samsung Internet on Android",
    );
    assert.equal(
      deviceNameFromUserAgent(
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36 EdgA/140.0.0.0",
      ),
      "Edge on Android",
    );
  });

  it("names Safari and Chrome on iPhone", () => {
    assert.equal(
      deviceNameFromUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      ),
      "Safari on iPhone",
    );
    assert.equal(
      deviceNameFromUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1",
      ),
      "Chrome on iPhone",
    );
  });

  it("names a desktop browser", () => {
    assert.equal(
      deviceNameFromUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
      ),
      "Firefox on Windows",
    );
  });

  it("returns an empty name for an unknown agent", () => {
    assert.equal(deviceNameFromUserAgent("curl/8.0"), "");
    assert.equal(deviceNameFromUserAgent(""), "");
  });
});
