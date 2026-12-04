import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  parseNulPaths,
  parsePrUrl,
  prTitleBody,
  shipCommit,
  shipPullRequest,
  shipPush,
  stagedOutside,
  type ShipRun,
} from "./git-ship.js";

function run(args: string[], cwd?: string): Promise<ShipRun> {
  return new Promise((resolve) => {
    execFile(
      "git",
      cwd ? ["-C", cwd, ...args] : args,
      {
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Ship Test",
          GIT_AUTHOR_EMAIL: "ship-test@example.com",
          GIT_COMMITTER_NAME: "Ship Test",
          GIT_COMMITTER_EMAIL: "ship-test@example.com",
        },
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ ok: true, stdout, stderr, missing: false });
          return;
        }
        resolve({
          ok: false,
          stdout,
          stderr: stderr || err.message,
          missing: (err as NodeJS.ErrnoException).code === "ENOENT",
        });
      },
    );
  });
}

describe("git ship helpers", () => {
  it("keeps staged paths that are outside the review", () => {
    assert.deepEqual(stagedOutside(["a.ts", "b.ts"], ["a.ts"]), ["b.ts"]);
    assert.deepEqual(parseNulPaths("a.ts\0b.ts\0"), ["a.ts", "b.ts"]);
  });

  it("uses the first line as the pull request title", () => {
    assert.deepEqual(prTitleBody("Fix the pane\n\nMore detail.", "feat/x"), {
      title: "Fix the pane",
      body: "More detail.",
    });
    assert.equal(prTitleBody("   ", "feat/x").title, "feat/x");
    assert.equal(
      parsePrUrl("https://github.com/acme/app/pull/12\n"),
      "https://github.com/acme/app/pull/12",
    );
  });
});

describe("shipCommit against a real repo", () => {
  it("commits only the reviewed path and refuses a dirty index", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ai-shelf-ship-"));
    try {
      const git = (args: string[], _opts?: { allowLocks?: boolean }) => run(args, dir);
      await git(["init"]);
      writeFileSync(join(dir, "a.txt"), "one\n");
      await git(["add", "a.txt"]);
      await git(["commit", "-m", "init"]);
      writeFileSync(join(dir, "a.txt"), "two\n");
      writeFileSync(join(dir, "b.txt"), "other\n");

      const committed = await shipCommit({ message: "  Update a  ", paths: ["a.txt"] }, git);
      assert.equal(committed.ok, true);
      if (!committed.ok) return;
      assert.match(committed.commit, /^[0-9a-f]+$/u);
      const show = await git(["show", "--name-only", "--pretty=format:", "HEAD"]);
      assert.equal(show.stdout.trim(), "a.txt");
      assert.equal((await git(["status", "--porcelain"])).stdout.includes("b.txt"), true);

      writeFileSync(join(dir, "a.txt"), "three\n");
      await git(["add", "b.txt"]);
      const blocked = await shipCommit({ message: "nope", paths: ["a.txt"] }, git);
      assert.equal(blocked.ok, false);
      if (blocked.ok) return;
      assert.equal(blocked.code, "index-dirty");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pushes without --force and reports an existing pull request", async () => {
    const calls: string[][] = [];
    const git = async (args: string[]): Promise<ShipRun> => {
      calls.push(args);
      if (args[0] === "symbolic-ref")
        return { ok: true, stdout: "feat/x\n", stderr: "", missing: false };
      if (args[0] === "rev-parse")
        return { ok: false, stdout: "", stderr: "no upstream", missing: false };
      if (args[0] === "push") {
        assert.equal(args.includes("--force"), false);
        assert.equal(args.includes("--force-with-lease"), false);
        return { ok: true, stdout: "", stderr: "pushed", missing: false };
      }
      if (args[0] === "show-ref") return { ok: true, stdout: "", stderr: "", missing: false };
      return { ok: false, stdout: "", stderr: "unexpected", missing: false };
    };
    const pushed = await shipPush(git);
    assert.deepEqual(pushed, { ok: true, summary: "pushed" });
    assert.deepEqual(calls.at(-1), ["push", "-u", "origin", "HEAD"]);

    const pr = await shipPullRequest(
      { message: "Title line\nBody", base: "develop" },
      git,
      async (args) => {
        if (args[1] === "view")
          return {
            ok: true,
            stdout: "https://github.com/acme/app/pull/4\n",
            stderr: "",
            missing: false,
          };
        return { ok: false, stdout: "", stderr: "should not create", missing: false };
      },
    );
    assert.deepEqual(pr, { ok: true, url: "https://github.com/acme/app/pull/4", created: false });
  });
});
