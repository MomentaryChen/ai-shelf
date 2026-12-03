import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  HANDOFF_MAX_CHARS,
  appendHandoffToPrompt,
  composeDiffHandoff,
  composeTextHandoff,
  handoffAssistantAvailable,
  handoffDestinationBlocked,
  sharesTranscript,
  type HandoffDiffFile,
} from "./pane-handoff.js";

const labels = {
  intro: "Changes since another pane opened.",
  place: "Baseline 12:00 · abc1234",
  truncatedLabel: "(diff cut short)",
  pathsOnlyIntro: "Paths only:",
};

function file(path: string, patch: string | null, patchTruncated = false): HandoffDiffFile {
  return { path, status: "M", patch, patchTruncated };
}

describe("composeDiffHandoff", () => {
  it("includes patches and marks a cut diff", () => {
    const composed = composeDiffHandoff({
      ...labels,
      files: [
        file("src/a.ts", "@@ -1 +1 @@\n-a\n+b", true),
        file("src/b.ts", "@@ -1 +1 @@\n-c\n+d"),
      ],
    });
    assert.equal(composed.pathsOnly.length, 0);
    assert.equal(composed.patchTruncated, true);
    assert.match(composed.text, /Changes since another pane opened/);
    assert.match(composed.text, /Baseline 12:00/);
    assert.match(composed.text, /M src\/a\.ts\n\(diff cut short\)/);
    assert.match(composed.text, /M src\/b\.ts\n@@ -1 \+1 @@/);
  });

  it("lists files that have no patch, and drops later patches once the cap is hit", () => {
    const composed = composeDiffHandoff({
      ...labels,
      maxChars: 180,
      files: [
        file("src/keep.ts", "patch-keep"),
        file("src/drop.ts", "x".repeat(400)),
        file("vendor/lib", null),
      ],
    });
    assert.match(composed.text, /M src\/keep\.ts\npatch-keep/);
    assert.equal(composed.text.includes("x".repeat(50)), false);
    assert.deepEqual(composed.pathsOnly, ["src/drop.ts", "vendor/lib"]);
    assert.match(composed.text, /Paths only:\nM src\/drop\.ts\nM vendor\/lib/);
    assert.ok(composed.text.length <= 180);
  });

  it("falls back to the header when even that exceeds the cap", () => {
    const composed = composeDiffHandoff({
      ...labels,
      intro: "i".repeat(50),
      maxChars: 10,
      files: [file("a.ts", "patch")],
    });
    assert.equal(composed.text.length, 10);
    assert.deepEqual(composed.pathsOnly, ["a.ts"]);
    assert.equal(composed.patchTruncated, false);
  });

  it("stays within the default cap for a modest bundle", () => {
    const composed = composeDiffHandoff({ ...labels, files: [file("a.ts", "ok")] });
    assert.ok(composed.text.length < HANDOFF_MAX_CHARS);
  });
});

describe("composeTextHandoff", () => {
  it("joins the intro and the body", () => {
    const composed = composeTextHandoff({
      intro: "Last reply.",
      body: "Use the cache.",
      truncatedNote: "(cut)",
    });
    assert.equal(composed.truncated, false);
    assert.equal(composed.text, "Last reply.\n\nUse the cache.");
  });

  it("cuts the body and appends the note when the prompt is past the cap", () => {
    const composed = composeTextHandoff({
      intro: "Last reply.",
      body: "abcdefghij",
      truncatedNote: "(cut)",
      maxChars: 20,
    });
    assert.equal(composed.truncated, true);
    assert.ok(composed.text.endsWith("(cut)"));
    assert.ok(composed.text.length <= 24);
    assert.equal(composed.text.includes("abcdefghij"), false);
  });
});

describe("appendHandoffToPrompt", () => {
  it("returns whichever side is present", () => {
    assert.equal(appendHandoffToPrompt("", "  next  "), "next");
    assert.equal(appendHandoffToPrompt("keep\n", "  "), "keep");
  });

  it("places the handoff under the saved prompt", () => {
    assert.equal(
      appendHandoffToPrompt("Review this.\n", "\nThe diff.\n"),
      "Review this.\n\nThe diff.",
    );
  });
});

describe("handoff routing", () => {
  it("reads an assistant reply only from a pinned Claude pane", () => {
    assert.equal(handoffAssistantAvailable({ tool: "claude", agentSessionId: "abc" }), true);
    assert.equal(handoffAssistantAvailable({ tool: "claude" }), false);
    assert.equal(handoffAssistantAvailable({ tool: "codex", agentSessionId: "abc" }), false);
    assert.equal(handoffAssistantAvailable({ tool: "cursor", agentSessionId: "abc" }), false);
  });

  it("blocks a running destination and a pane that shares the source transcript", () => {
    assert.equal(handoffDestinationBlocked("running"), true);
    assert.equal(handoffDestinationBlocked("waiting_input"), false);
    assert.equal(handoffDestinationBlocked("idle"), false);
    assert.equal(handoffDestinationBlocked(undefined), false);
    assert.equal(sharesTranscript("same", "same"), true);
    assert.equal(sharesTranscript("same", "other"), false);
    assert.equal(sharesTranscript(undefined, "other"), false);
  });
});
