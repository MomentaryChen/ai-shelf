import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { cursorProjectSlug } from "../shared/cursor-transcript.js";
import { codexTranscriptExists, cursorTranscriptExists } from "./agent-session.js";

const scratch = mkdtempSync(join(tmpdir(), "ai-shelf-session-files-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const codexId = "aaaaaaaa-0000-4000-8000-000000000001";
const cursorId = "bbbbbbbb-0000-4000-8000-000000000002";
const work = join(scratch, "client-repo");
const codexHome = join(scratch, "codex-home");
const projects = join(scratch, "cursor-projects");
mkdirSync(work, { recursive: true });

const day = join(codexHome, "sessions", "2026", "12", "01");
mkdirSync(day, { recursive: true });
writeFileSync(
  join(day, `rollout-2026-12-01T10-00-00-${codexId}.jsonl`),
  `${JSON.stringify({
    timestamp: "2026-12-01T10:00:00.000Z",
    type: "session_meta",
    payload: { meta: { id: codexId, cwd: work }, git: { branch: "main" } },
  })}\n`,
);

const otherId = "cccccccc-0000-4000-8000-000000000003";
writeFileSync(
  join(day, `rollout-2026-12-01T11-00-00-${otherId}.jsonl`),
  `${JSON.stringify({
    timestamp: "2026-12-01T11:00:00.000Z",
    type: "session_meta",
    payload: { meta: { id: otherId, cwd: null } },
  })}\n`,
);

const slug = cursorProjectSlug(work);
const sessionDir = join(projects, slug, "agent-transcripts", cursorId);
mkdirSync(sessionDir, { recursive: true });
writeFileSync(join(sessionDir, `${cursorId}.jsonl`), "{}\n");

describe("codexTranscriptExists", () => {
  it("matches the rollout whose saved folder is this pane", () => {
    assert.equal(codexTranscriptExists(codexHome, work, codexId), true);
    assert.equal(codexTranscriptExists(codexHome, join(scratch, "missing"), codexId), false);
    assert.equal(codexTranscriptExists(codexHome, work, otherId), false);
    assert.equal(codexTranscriptExists(codexHome, work, "not-a-uuid"), false);
  });
});

describe("cursorTranscriptExists", () => {
  it("matches the agent transcript for this folder only", () => {
    assert.equal(cursorTranscriptExists(projects, work, cursorId), true);
    assert.equal(cursorTranscriptExists(projects, join(scratch, "other-repo"), cursorId), false);
    assert.equal(cursorTranscriptExists(projects, work, codexId), false);
  });
});
