import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { LocalUsageNotFoundError } from "../local-sqlite.js";
import { fetchCodexConversationUsage, fetchCursorConversationUsage } from "./conversation-local.js";

const root = mkdtempSync(join(tmpdir(), "aishelf-conv-usage-"));
after(() => rmSync(root, { recursive: true, force: true }));

const CODEX_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CURSOR_ID = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";

describe("fetchCodexConversationUsage", () => {
  it("turns a rollout into a local cost snapshot", async () => {
    const home = join(root, "codex");
    const dir = join(home, "sessions", "2026", "12", "07");
    mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 1000,
            cached_input_tokens: 0,
            output_tokens: 100,
            total_tokens: 1100,
          },
        },
      },
    });
    const meta = JSON.stringify({ type: "session_meta", payload: { model: "gpt-5.3-codex" } });
    writeFileSync(join(dir, `rollout-2026-12-07T00-00-00-${CODEX_ID}.jsonl`), `${meta}\n${line}\n`);
    const result = await fetchCodexConversationUsage(30, home);
    assert.ok((result.totalCostUsd ?? 0) > 0);
    assert.equal(result.totalInputTokens, 1000);
    assert.equal(result.totalOutputTokens, 100);
  });

  it("throws when the home has no rollouts", async () => {
    await assert.rejects(
      () => fetchCodexConversationUsage(7, join(root, "empty-codex")),
      LocalUsageNotFoundError,
    );
  });
});

describe("fetchCursorConversationUsage", () => {
  it("prices a chat store when the transcript has no usage", async () => {
    const cursorRoot = join(root, "cursor");
    const storeDir = join(cursorRoot, "chats", "bucket", CURSOR_ID);
    mkdirSync(storeDir, { recursive: true });
    const db = new DatabaseSync(join(storeDir, "store.db"));
    db.exec("CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB)");
    db.prepare("INSERT INTO blobs (id, data) VALUES (?, ?)").run(
      "a",
      Buffer.from(
        JSON.stringify({
          id: "gen-1",
          model: "composer-2.5",
          usage: { inputTokens: 1000, outputTokens: 100 },
        }),
      ),
    );
    db.close();
    const result = await fetchCursorConversationUsage(30, cursorRoot);
    assert.equal(result.totalCostUsd, 0.00075);
    assert.equal(result.totalInputTokens, 1000);
    assert.equal(result.totalOutputTokens, 100);
  });
});
