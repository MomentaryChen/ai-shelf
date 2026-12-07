import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { externalNavigationDecision } from "./external-navigation-policy.js";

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
