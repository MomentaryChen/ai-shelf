import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseCreateChatOutput } from "./cursor-create-chat.js";

describe("parseCreateChatOutput", () => {
  it("reads the first UUID and lowercases it", () => {
    assert.equal(
      parseCreateChatOutput("Created chat AAAAAAAA-0000-4000-8000-000000000001\n"),
      "aaaaaaaa-0000-4000-8000-000000000001",
    );
  });

  it("returns null when the CLI did not print an id", () => {
    assert.equal(parseCreateChatOutput("command not found: agent\n"), null);
    assert.equal(parseCreateChatOutput(""), null);
  });
});
