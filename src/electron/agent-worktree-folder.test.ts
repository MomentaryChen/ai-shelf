import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { promisify } from "node:util";
import { parseRevParseProbe } from "../shared/git-worktree.js";
import {
  lookupAgentWorktreeFolder,
  readTranscriptTail,
  type WorktreeProbe,
} from "./agent-worktree-folder.js";

const exec = promisify(execFile);
const SESSION = "11111111-2222-4333-8444-555555555555";
const root = mkdtempSync(join(tmpdir(), "aishelf-wt-folder-"));

after(() => rmSync(root, { recursive: true, force: true }));

function git(cwd: string, args: string[]): Promise<string> {
  return exec("git", ["-c", "user.email=t@example.com", "-c", "user.name=Test", ...args], {
    cwd,
    encoding: "utf8",
  }).then((r) => r.stdout);
}

async function probe(cwd: string): Promise<WorktreeProbe | null> {
  let stdout = "";
  try {
    stdout = await git(cwd, ["rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir"]);
  } catch {
    return null;
  }
  const parsed = parseRevParseProbe(stdout, cwd);
  if (!parsed) return null;
  return {
    toplevel: parsed.toplevel,
    mainRoot: parsed.mainRoot,
    isLinkedWorktree: parsed.isLinkedWorktree,
  };
}

describe("lookupAgentWorktreeFolder", () => {
  it("returns the linked worktree recorded on this session and ignores another session", async () => {
    const repo = join(root, "repo");
    const wt = join(root, "repo-wt");
    const projects = join(root, "projects");
    mkdirSync(join(projects, "main"), { recursive: true });
    mkdirSync(join(projects, "other"), { recursive: true });
    await git(root, ["init", "-b", "main", repo]);
    await git(repo, ["commit", "--allow-empty", "-m", "init"]);
    await git(repo, ["worktree", "add", "-b", "feat", wt]);

    writeFileSync(
      join(projects, "main", `${SESSION}.jsonl`),
      `${JSON.stringify({ type: "assistant", cwd: repo })}\n${JSON.stringify({ type: "assistant", cwd: wt })}\n`,
    );
    writeFileSync(
      join(projects, "other", "22222222-2222-4333-8444-555555555555.jsonl"),
      `${JSON.stringify({ type: "assistant", cwd: join(root, "elsewhere") })}\n`,
    );

    const path = await lookupAgentWorktreeFolder(
      { cwd: repo, agentSessionId: SESSION, projectsDir: projects, distro: null },
      (cwd) => probe(cwd),
    );
    assert.equal(path, wt);

    const missing = await lookupAgentWorktreeFolder(
      {
        cwd: repo,
        agentSessionId: "33333333-2222-4333-8444-555555555555",
        projectsDir: projects,
        distro: null,
      },
      (cwd) => probe(cwd),
    );
    assert.equal(missing, null);
  });

  it("reads a cwd that sits past the tail cut", async () => {
    const file = join(root, "tail.jsonl");
    const head = `${"x".repeat(80)}\n`;
    writeFileSync(file, head + `${JSON.stringify({ cwd: "/mnt/c/repo/.claude/worktrees/a" })}\n`);
    const text = await readTranscriptTail(file, 60);
    assert.match(text, /worktrees/);
  });
});
