import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeError } from "./error-details.js";

describe("describeError", () => {
  it("keeps the stack without repeating the message", () => {
    const { summary, details } = describeError(new TypeError("x is undefined"));
    assert.equal(summary, "TypeError: x is undefined");
    assert.equal(details.split("TypeError: x is undefined").length, 2);
    assert.match(details, /\n\s+at /);
  });

  it("adds the message when the stack does not have it", () => {
    const error = new Error("first");
    // The stack may be written only when first read.
    assert.match(error.stack ?? "", /first/);
    error.message = "second";
    assert.match(describeError(error).details, /^Error: second\nError: first/);
  });

  it("works without a message or a stack", () => {
    const error = new Error("");
    error.stack = undefined;
    assert.deepEqual(describeError(error), { summary: "Error", details: "Error" });
  });

  it("describes values that are not errors", () => {
    assert.equal(describeError("offline").summary, "offline");
    assert.equal(describeError(null).summary, "Thrown value: null");
    assert.equal(describeError(undefined).summary, "Thrown value: undefined");
    assert.equal(describeError("").summary, "Thrown value: ");
  });

  it("never throws itself", () => {
    assert.equal(describeError(Object.create(null)).summary, "Unknown error");
  });
});
