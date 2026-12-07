import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { cursorProjectSlug } from "../shared/cursor-transcript.js";
import { CursorConversationProvider } from "./cursor-conversation-provider.js";

const scratch = mkdtempSync(join(tmpdir(), "ai-shelf-cursor-repo-"));
const projects = mkdtempSync(join(tmpdir(), "ai-shelf-cursor-projects-"));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  rmSync(projects, { recursive: true, force: true });
});

const repo = join(scratch, "client-repo");
mkdirSync(repo, { recursive: true });
const id = "bbbbbbbb-0000-4000-8000-000000000002";
const slug = cursorProjectSlug(repo);
const sessionDir = join(projects, slug, "agent-transcripts", id);
mkdirSync(sessionDir, { recursive: true });
mkdirSync(join(sessionDir, "subagents"), { recursive: true });

writeFileSync(
  join(sessionDir, `${id}.jsonl`),
  [
    JSON.stringify({
      role: "user",
      message: {
        content: [{ type: "text", text: "<user_info>cwd should stay hidden</user_info>" }],
      },
    }),
    JSON.stringify({
      role: "user",
      message: {
        content: [{ type: "text", text: "<user_query>\nAdd the week sheet\n</user_query>" }],
      },
    }),
    JSON.stringify({
      role: "assistant",
      message: { content: [{ type: "text", text: "The sheet lists repositories." }] },
    }),
  ].join("\n") + "\n",
);
writeFileSync(
  join(sessionDir, "subagents", "cccccccc-0000-4000-8000-000000000003.jsonl"),
  JSON.stringify({
    role: "user",
    message: { content: [{ type: "text", text: "<user_query>subagent</user_query>" }] },
  }) + "\n",
);

describe("CursorConversationProvider", () => {
  const provider = new CursorConversationProvider(() => projects);

  it("lists the agent transcript, skips subagents, and can resume it", async () => {
    const list = await provider.listSessions();
    assert.equal(list.length, 1);
    const row = list[0]!;
    assert.equal(row.provider, "cursor");
    assert.equal(row.tool, "agent");
    assert.equal(row.sessionId, id);
    assert.equal(row.title, "Add the week sheet");
    assert.equal(row.cwd, repo);
    assert.equal(row.startedAt, null);
    assert.equal(row.resumeSupported, true);
    assert.equal(row.resumable, true);

    const detail = await provider.readSession(id);
    assert.equal(detail?.messages.length, 2);
    assert.equal(detail?.messages[0]?.text, "Add the week sheet");

    const found = await provider.searchSessions("lists repositories", {
      limit: 5,
      shouldStop: () => false,
    });
    assert.equal(found.hits.length, 1);
    assert.equal(found.hits[0]?.matchCount, 1);

    assert.deepEqual(await provider.readLastAssistant(id, { maxChars: 10 }), {
      text: "The sheet ",
      truncated: true,
    });
    assert.equal(await provider.readLastAssistant("not-a-session"), null);
  });
});
