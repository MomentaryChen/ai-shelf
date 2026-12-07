import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { CodexConversationProvider } from "./codex-conversation-provider.js";

const root = mkdtempSync(join(tmpdir(), "ai-shelf-codex-"));
after(() => rmSync(root, { recursive: true, force: true }));

const id = "aaaaaaaa-0000-4000-8000-000000000001";
const day = join(root, "sessions", "2026", "12", "01");
mkdirSync(day, { recursive: true });

writeFileSync(
  join(day, `rollout-2026-12-01T10-00-00-${id}.jsonl`),
  [
    JSON.stringify({
      timestamp: "2026-12-01T10:00:00.000Z",
      type: "session_meta",
      payload: { meta: { id, cwd: "/work/acme" }, git: { branch: "feat/x" } },
    }),
    JSON.stringify({
      timestamp: "2026-12-01T10:01:00.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Fix the invoice export" }],
      },
    }),
    JSON.stringify({
      timestamp: "2026-12-01T10:01:00.000Z",
      type: "event_msg",
      payload: { type: "user_message", message: "Fix the invoice export" },
    }),
    JSON.stringify({
      timestamp: "2026-12-01T10:02:00.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "The exporter totals by client." }],
      },
    }),
  ].join("\n") + "\n",
);

describe("CodexConversationProvider", () => {
  const provider = new CodexConversationProvider(() => root);

  it("lists, reads and searches a rollout, and is not resumable when the folder is gone", async () => {
    const list = await provider.listSessions();
    assert.equal(list.length, 1);
    const row = list[0]!;
    assert.equal(row.provider, "codex");
    assert.equal(row.tool, "codex");
    assert.equal(row.sessionId, id);
    assert.equal(row.cwd, "/work/acme");
    assert.equal(row.gitBranch, "feat/x");
    assert.equal(row.title, "Fix the invoice export");
    assert.equal(row.resumeSupported, true);
    assert.equal(row.resumable, false);

    const detail = await provider.readSession(id);
    assert.equal(detail?.messages.length, 2);
    assert.equal(detail?.summary.messageCount, 2);

    const found = await provider.searchSessions("totals by client", {
      limit: 10,
      shouldStop: () => false,
    });
    assert.equal(found.hits.length, 1);
    assert.equal(found.hits[0]?.role, "assistant");
    assert.equal(found.hits[0]?.matchCount, 1);

    assert.deepEqual(await provider.readLastAssistant(id), {
      text: "The exporter totals by client.",
      truncated: false,
    });
    assert.equal(await provider.readLastAssistant("not-a-session"), null);
  });
});
