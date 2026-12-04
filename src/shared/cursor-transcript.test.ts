import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CursorFullCollector,
  CursorLastAssistantCollector,
  cursorProjectSlug,
  cursorUserPrompt,
  parseCursorLine,
  resolveCursorProjectSlug,
} from "./cursor-transcript.js";

describe("cursor transcripts", () => {
  it("encodes a path the way the agent CLI names its project folder", () => {
    assert.equal(cursorProjectSlug("/home/me/ai-shelf"), "home-me-ai-shelf");
    assert.equal(cursorProjectSlug("C:\\repo\\ai-shelf"), "C-repo-ai-shelf");
  });

  it("resolves a slug only when one real directory fits", () => {
    const tree: Record<string, string[]> = {
      "/": ["home"],
      "/home": ["me"],
      "/home/me": ["ai-shelf"],
    };
    const list = (dir: string) => tree[dir] ?? [];
    assert.equal(
      resolveCursorProjectSlug("home-me-ai-shelf", list, {
        platform: "posix",
        caseInsensitive: false,
      }),
      "/home/me/ai-shelf",
    );

    tree["/home/me"] = ["ai-shelf", "ai"];
    tree["/home/me/ai"] = ["shelf"];
    assert.equal(
      resolveCursorProjectSlug("home-me-ai-shelf", list, {
        platform: "posix",
        caseInsensitive: false,
      }),
      null,
    );
  });

  it("resolves a Windows drive slug", () => {
    const tree: Record<string, string[]> = {
      "C:\\": ["repo"],
      "C:\\repo": ["ai-shelf"],
    };
    assert.equal(
      resolveCursorProjectSlug("C-repo-ai-shelf", (dir) => tree[dir] ?? [], {
        platform: "win32",
        caseInsensitive: true,
      }),
      "C:\\repo\\ai-shelf",
    );
  });

  it("keeps the typed prompt and drops harness text and tool calls", () => {
    assert.equal(cursorUserPrompt("<user_info>cwd</user_info>"), null);
    assert.equal(cursorUserPrompt("<user_query>\nFix the pane\n</user_query>"), "Fix the pane");

    const full = new CursorFullCollector();
    full.add(
      JSON.stringify({
        role: "user",
        message: { content: [{ type: "text", text: "<user_info>secret</user_info>" }] },
      }),
    );
    full.add(
      JSON.stringify({
        role: "user",
        message: { content: [{ type: "text", text: "<user_query>Fix the pane</user_query>" }] },
      }),
    );
    full.add(
      JSON.stringify({
        role: "assistant",
        message: {
          content: [
            { type: "text", text: "[REDACTED]" },
            { type: "text", text: "Looking at the status bar." },
            { type: "tool_use", name: "Shell", input: { command: "ls" } },
          ],
        },
      }),
    );
    full.add(JSON.stringify({ type: "turn_ended", status: "success" }));
    assert.equal(full.messageCount, 2);
    assert.equal(full.messages[1]?.text, "Looking at the status bar.");
    assert.equal(parseCursorLine("{not json"), null);
  });

  it("keeps the latest assistant reply and ignores the user prompt", () => {
    const col = new CursorLastAssistantCollector(8);
    col.add(
      JSON.stringify({
        role: "assistant",
        message: { content: [{ type: "text", text: "First pass." }] },
      }),
    );
    col.add(
      JSON.stringify({
        role: "user",
        message: { content: [{ type: "text", text: "<user_query>Again</user_query>" }] },
      }),
    );
    col.add(
      JSON.stringify({
        role: "assistant",
        message: { content: [{ type: "text", text: "  Done now.  " }] },
      }),
    );
    assert.equal(col.found, true);
    assert.equal(col.text, "Done now");
    assert.equal(col.truncated, true);
  });
});
