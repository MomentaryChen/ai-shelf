import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isProviderLoginUrl,
  isUsageAuthUnavailable,
  isUsageAuthUnavailableMessage,
  rejectIfUsageAuthFailed,
  UsageAuthUnavailableError,
  usageQueryFailureFields,
} from "./auth-unavailable.js";

describe("isProviderLoginUrl", () => {
  it("recognizes provider login pages", () => {
    assert.equal(isProviderLoginUrl("https://claude.ai/login"), true);
    assert.equal(isProviderLoginUrl("https://claude.ai/login/"), true);
    assert.equal(isProviderLoginUrl("https://accounts.anthropic.com/login"), true);
    assert.equal(isProviderLoginUrl("https://authenticator.cursor.sh/"), true);
    assert.equal(isProviderLoginUrl("https://cursor.com/api/auth/login"), true);
  });

  it("leaves usage and token endpoints alone", () => {
    assert.equal(isProviderLoginUrl("https://claude.ai/settings/usage"), false);
    assert.equal(isProviderLoginUrl("https://claude.ai/api/organizations/abc/usage"), false);
    assert.equal(
      isProviderLoginUrl("https://cursor.com/api/dashboard/get-filtered-usage-events"),
      false,
    );
    assert.equal(isProviderLoginUrl("https://oauth2.googleapis.com/token"), false);
    assert.equal(isProviderLoginUrl("not a url"), false);
  });
});

describe("usage auth failures", () => {
  it("matches expired tokens and sessions", () => {
    assert.equal(isUsageAuthUnavailableMessage("HTTP 401"), true);
    assert.equal(isUsageAuthUnavailableMessage("Unauthorized"), true);
    assert.equal(isUsageAuthUnavailableMessage("Claude session expired or invalid."), true);
    assert.equal(isUsageAuthUnavailableMessage("Bad credentials"), true);
    assert.equal(isUsageAuthUnavailableMessage("invalid_grant"), true);
    assert.equal(isUsageAuthUnavailable(new UsageAuthUnavailableError()), true);
  });

  it("does not treat ordinary failures as an expired credential", () => {
    assert.equal(isUsageAuthUnavailableMessage("Timed out loading claude.ai"), false);
    assert.equal(isUsageAuthUnavailableMessage("Forbidden"), false);
    assert.equal(isUsageAuthUnavailableMessage("HTTP 403"), false);
    assert.equal(
      isUsageAuthUnavailableMessage("No Gemini quota data available for this project"),
      false,
    );
    assert.equal(isUsageAuthUnavailable(new Error("ECONNRESET")), false);
  });

  it("turns an auth failure into a cost-page note", () => {
    assert.deepEqual(usageQueryFailureFields(new UsageAuthUnavailableError()), {
      status: "error",
      error: "usage_auth_unavailable",
      statusKey: "usage.status.unavailable",
      messageKey: "usage.auth.unavailable",
    });
    assert.deepEqual(usageQueryFailureFields(new Error("socket hang up")), {
      status: "error",
      error: "socket hang up",
    });
  });

  it("rejects a followed login redirect and a 401 without opening anything", () => {
    assert.throws(
      () => rejectIfUsageAuthFailed({ ok: true, status: 200, url: "https://claude.ai/login" }),
      UsageAuthUnavailableError,
    );
    assert.throws(
      () => rejectIfUsageAuthFailed({ ok: false, status: 401, statusText: "Unauthorized" }, "nope"),
      UsageAuthUnavailableError,
    );
    assert.doesNotThrow(() =>
      rejectIfUsageAuthFailed(
        { ok: true, status: 200, url: "https://claude.ai/api/organizations/abc/usage" },
        "ok",
      ),
    );
    assert.doesNotThrow(() =>
      rejectIfUsageAuthFailed(
        { ok: false, status: 503, statusText: "Service Unavailable" },
        "down",
      ),
    );
  });
});
