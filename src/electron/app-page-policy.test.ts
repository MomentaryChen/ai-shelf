import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isAppPageSender, isAppPageUrl, senderOriginLabel } from "./app-page-policy.js";

const ORIGIN = "http://localhost:47832";
const isAppPage = (url: string) => isAppPageUrl(url, ORIGIN);

describe("isAppPageUrl", () => {
  it("accepts every window route and the sign-in return path", () => {
    for (const path of [
      "/index.html",
      "/index.html#chat",
      "/index.html#settings",
      "/index.html#popout",
      "/index.html#auth-google",
      "/index.html?x=1#chat",
      "/",
      "/__/auth/handler?code=1",
    ]) {
      assert.equal(isAppPage(ORIGIN + path), true, path);
    }
  });

  it("refuses other origins, lookalikes and opaque pages", () => {
    for (const url of [
      "https://accounts.google.com/",
      "https://demo.firebaseapp.com/__/auth/handler",
      "http://localhost:3000/index.html",
      "http://127.0.0.1:47832/index.html",
      "https://localhost:47832/index.html",
      "http://localhost:47832@evil.example/index.html",
      "http://localhost:478321/index.html",
      "file:///app/index.html",
      "about:blank",
      "about:srcdoc",
      "data:text/html,x",
      "",
    ]) {
      assert.equal(isAppPage(url), false, url);
    }
  });

  it("refuses other files on the app origin", () => {
    assert.equal(isAppPage(`${ORIGIN}/assets/index.js`), false);
    assert.equal(isAppPage(`${ORIGIN}/index.html.evil`), false);
  });

  it("refuses everything while the renderer server is down", () => {
    assert.equal(isAppPageUrl(`${ORIGIN}/index.html`, null), false);
    assert.equal(isAppPageUrl("about:blank", null), false);
  });
});

describe("isAppPageSender", () => {
  const url = `${ORIGIN}/index.html`;

  it("accepts the top frame of an app page only", () => {
    assert.equal(isAppPageSender({ url, parent: null }, isAppPage), true);
    assert.equal(isAppPageSender({ url, parent: {} }, isAppPage), false);
    assert.equal(
      isAppPageSender({ url: "https://accounts.google.com/", parent: null }, isAppPage),
      false,
    );
  });

  it("refuses a frame that is gone", () => {
    assert.equal(isAppPageSender(null, isAppPage), false);
    assert.equal(isAppPageSender(undefined, isAppPage), false);
  });
});

describe("senderOriginLabel", () => {
  it("never includes the path, query or hash", () => {
    assert.equal(
      senderOriginLabel({ url: "https://x.example/cb?code=secret#id_token=secret", parent: null }),
      "https://x.example",
    );
    assert.equal(
      senderOriginLabel({ url: "https://x.example/a", parent: {} }),
      "https://x.example (subframe)",
    );
    assert.equal(senderOriginLabel(null), "(frame gone)");
    assert.equal(senderOriginLabel({ url: "", parent: null }), "(unknown)");
  });
});
