import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { externalNavigationDecision, isOAuthNavigationUrl } from "./external-navigation-policy.js";

describe("externalNavigationDecision", () => {
  it("keeps an expired usage session inside the hidden probe window", () => {
    assert.equal(
      externalNavigationDecision({
        usageProbe: true,
        oauthAllowed: false,
      }),
      "stay",
    );
    assert.equal(
      externalNavigationDecision({
        usageProbe: true,
        oauthAllowed: true,
      }),
      "stay",
    );
  });

  it("still allows app OAuth and sends other links out", () => {
    assert.equal(externalNavigationDecision({ usageProbe: false, oauthAllowed: true }), "allow");
    assert.equal(
      externalNavigationDecision({ usageProbe: false, oauthAllowed: false }),
      "open-external",
    );
  });
});

describe("isOAuthNavigationUrl", () => {
  const hosts = {
    appOrigin: "http://localhost:47832",
    firebaseAuthDomain: "demo-app.firebaseapp.com",
  };
  const allowed = (url: string, over: Partial<typeof hosts> = {}) =>
    isOAuthNavigationUrl(url, { ...hosts, ...over });

  it("allows the hosts Google sign-in visits", () => {
    for (const url of [
      "http://localhost:47832/index.html#auth-google",
      "https://demo-app.firebaseapp.com/__/auth/handler?x=1",
      "https://accounts.google.com/o/oauth2/auth",
      "https://google.com/",
      "https://www.googleapis.com/x",
      "https://ssl.gstatic.com/x",
    ]) {
      assert.equal(allowed(url), true, url);
    }
  });

  it("allows only this project's Firebase domain", () => {
    assert.equal(allowed("https://other.firebaseapp.com/__/auth/handler"), false);
    assert.equal(allowed("https://x.demo-app.firebaseapp.com/"), false);
    assert.equal(allowed("https://demo-app.firebaseapp.com:8443/"), false);
    assert.equal(
      isOAuthNavigationUrl("https://demo-app.firebaseapp.com/", {
        ...hosts,
        firebaseAuthDomain: undefined,
      }),
      false,
    );
    const custom = { firebaseAuthDomain: "Auth.Example.com" };
    assert.equal(allowed("https://auth.example.com/__/auth/handler", custom), true);
  });

  it("allows only the app's own local origin", () => {
    assert.equal(allowed("http://localhost:3000/"), false);
    assert.equal(allowed("http://localhost/"), false);
    assert.equal(allowed("http://127.0.0.1:47832/"), false);
    const notStarted = { ...hosts, appOrigin: null };
    assert.equal(isOAuthNavigationUrl("http://localhost:47832/", notStarted), false);
  });

  it("refuses plain http, lookalikes and non-web URLs", () => {
    for (const url of [
      "http://accounts.google.com/",
      "http://demo-app.firebaseapp.com/",
      "https://evilgoogle.com/",
      "https://accounts.google.com.evil.example/",
      "https://accounts.google.com@evil.example/",
      "file:///etc/passwd",
      "data:text/html,x",
      "not a url",
    ]) {
      assert.equal(allowed(url), false, url);
    }
  });
});
