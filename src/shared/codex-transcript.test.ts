import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CodexFullCollector,
  CodexHeadCollector,
  CodexLastAssistantCollector,
  codexSessionIdFromName,
  parseCodexLine,
} from "./codex-transcript.js";

const id = "aaaaaaaa-0000-4000-8000-000000000001";

describe("codex transcripts", () => {
  it("reads a session id from a rollout file name", () => {
    assert.equal(codexSessionIdFromName(`rollout-2026-12-01T10-11-12-${id}.jsonl`), id);
    assert.equal(codexSessionIdFromName("notes.jsonl"), null);
  });

  it("reads wrapped session meta and a user message", () => {
    const meta = parseCodexLine(
      JSON.stringify({
        timestamp: "2026-12-01T00:00:00.000Z",
        type: "session_meta",
        payload: {
          meta: { id, cwd: "/work/acme", timestamp: "2026-12-01T00:00:00.000Z" },
          git: { branch: "feat/x" },
        },
      }),
    );
    assert.equal(meta?.kind, "meta");
    if (meta?.kind !== "meta") return;
    assert.equal(meta.cwd, "/work/acme");
    assert.equal(meta.gitBranch, "feat/x");

    const user = parseCodexLine(
      JSON.stringify({
        timestamp: "2026-12-01T00:01:00.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Fix the invoice export" }],
        },
      }),
    );
    assert.equal(user?.kind, "message");
    if (user?.kind !== "message") return;
    assert.equal(user.role, "user");
    assert.equal(user.text, "Fix the invoice export");
  });

  it("accepts the older flat session_meta payload", () => {
    const meta = parseCodexLine(
      JSON.stringify({
        timestamp: "2026-12-01T00:00:00.000Z",
        type: "session_meta",
        payload: { id, cwd: "/work/flat", timestamp: "2026-12-01T00:00:00.000Z" },
      }),
    );
    assert.equal(meta?.kind, "meta");
    if (meta?.kind !== "meta") return;
    assert.equal(meta.cwd, "/work/flat");
    assert.equal(meta.gitBranch, null);
  });

  it("keeps one copy when a response item and an event repeat the same text", () => {
    const full = new CodexFullCollector();
    const lines = [
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Hello" }],
        },
      }),
      JSON.stringify({
        type: "event_msg",
        payload: { type: "user_message", message: "Hello" },
      }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Hi" }],
        },
      }),
      JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "shell" } }),
    ];
    for (const line of lines) full.add(line);
    assert.equal(full.messageCount, 2);
    assert.deepEqual(
      full.messages.map((m) => m.text),
      ["Hello", "Hi"],
    );
  });

  it("keeps the latest assistant reply and cuts it at the cap", () => {
    const col = new CodexLastAssistantCollector(4);
    const lines = [
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "First." }],
        },
      }),
      JSON.stringify({
        type: "event_msg",
        payload: { type: "agent_message", message: "First." },
      }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "  Later reply  " }],
        },
      }),
    ];
    for (const line of lines) col.add(line);
    assert.equal(col.found, true);
    assert.equal(col.text, "Late");
    assert.equal(col.truncated, true);
  });

  it("takes the title and cwd from the head of a rollout", () => {
    const head = new CodexHeadCollector();
    head.add(
      JSON.stringify({
        type: "session_meta",
        payload: { meta: { cwd: "/work/acme" }, git: { branch: "main" } },
      }),
    );
    head.add(
      JSON.stringify({
        type: "event_msg",
        payload: { type: "user_message", message: "Ship the week sheet" },
      }),
    );
    assert.equal(head.done, true);
    assert.equal(head.title, "Ship the week sheet");
    assert.equal(head.cwd, "/work/acme");
    assert.equal(head.gitBranch, "main");
  });
});
