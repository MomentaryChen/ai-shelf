import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPromptOptimizationMessage } from "./task-optimize.js";

const prompt = "Review {{file}} on {{branch}} and list bugs.";
const notes = "Three rounds. Keep the placeholders. Prefer short sentences.";

describe("buildPromptOptimizationMessage", () => {
  it("asks for rounds and keeps both texts literal", () => {
    const message = buildPromptOptimizationMessage({ prompt, optimizePrompt: notes, locale: "en" });
    assert.ok(message);
    assert.match(message, /Each round/);
    assert.match(message, /Do not edit any files/);
    assert.match(message, /do not carry out the task prompt/);
    assert.ok(message.includes(notes));
    assert.ok(message.includes(prompt));
    assert.ok(message.includes("{{file}}"));
    assert.ok(message.includes("{{branch}}"));
  });

  it("uses Traditional Chinese framing", () => {
    const message = buildPromptOptimizationMessage({ prompt, optimizePrompt: notes, locale: "zh" });
    assert.ok(message);
    assert.match(message, /每一輪/);
    assert.match(message, /不要修改任何檔案/);
    assert.match(message, /不要真的去執行/);
    assert.ok(message.includes(notes));
    assert.ok(message.includes(prompt));
  });

  it("returns null when either side is blank", () => {
    assert.equal(
      buildPromptOptimizationMessage({ prompt: "  ", optimizePrompt: notes, locale: "en" }),
      null,
    );
    assert.equal(
      buildPromptOptimizationMessage({ prompt, optimizePrompt: "\n", locale: "zh" }),
      null,
    );
  });
});
