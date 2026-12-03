import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  agentCwdToWindowsPath,
  confirmedWorktreeDisplay,
  distroFromCwd,
  distroFromPtyShell,
  folderOpenChoices,
  gitTargetForCwd,
  lastCwdInTranscript,
  sameFolderPath,
  sameRepoRoot,
} from "./open-folder-targets.js";

describe("distro from the pane", () => {
  it("reads a tagged shell and a UNC cwd", () => {
    assert.equal(distroFromPtyShell("wsl:Ubuntu"), "Ubuntu");
    assert.equal(distroFromPtyShell("wsl.exe"), "");
    assert.equal(distroFromPtyShell("pwsh.exe"), null);
    assert.equal(distroFromPtyShell("wsl:bad name"), null);
    assert.equal(distroFromCwd("\\\\wsl$\\Ubuntu\\home\\me\\repo"), "Ubuntu");
    assert.equal(distroFromCwd("C:\\repo"), null);
  });
});

describe("agentCwdToWindowsPath", () => {
  it("keeps drive letters and maps /mnt to the drive", () => {
    assert.equal(
      agentCwdToWindowsPath("D:\\repo\\.claude\\worktrees\\a", null),
      "D:\\repo\\.claude\\worktrees\\a",
    );
    assert.equal(
      agentCwdToWindowsPath("/mnt/c/repo/.claude/worktrees/a", "Ubuntu"),
      "C:\\repo\\.claude\\worktrees\\a",
    );
  });

  it("maps a Linux home onto the distro UNC and refuses to guess", () => {
    assert.equal(
      agentCwdToWindowsPath("/home/me/repo/.claude/worktrees/a", "Ubuntu"),
      "\\\\wsl$\\Ubuntu\\home\\me\\repo\\.claude\\worktrees\\a",
    );
    assert.equal(agentCwdToWindowsPath("/home/me/repo", null), null);
    assert.equal(agentCwdToWindowsPath("/home/me/repo", ""), null);
  });
});

describe("same repo across Windows and WSL paths", () => {
  it("treats /mnt/c and a drive letter as one folder", () => {
    assert.equal(sameRepoRoot("/mnt/c/repo", "C:\\repo", "Ubuntu"), true);
    assert.equal(
      sameFolderPath("/home/me/repo/", "\\\\wsl$\\Ubuntu\\home\\me\\repo", "Ubuntu"),
      true,
    );
    assert.equal(sameRepoRoot("/home/me/repo", "C:\\repo", "Ubuntu"), false);
  });
});

describe("confirmedWorktreeDisplay", () => {
  it("returns the worktree Windows path only when it is linked to the pane repo", () => {
    assert.equal(
      confirmedWorktreeDisplay({
        paneMainRoot: "C:/repo",
        agentToplevel: "/mnt/c/repo/.claude/worktrees/a",
        agentMainRoot: "/mnt/c/repo",
        agentIsLinked: true,
        distro: "Ubuntu",
      }),
      "C:\\repo\\.claude\\worktrees\\a",
    );
    assert.equal(
      confirmedWorktreeDisplay({
        paneMainRoot: "/home/me/repo",
        agentToplevel: "/home/me/repo/.claude/worktrees/a",
        agentMainRoot: "/home/me/repo",
        agentIsLinked: true,
        distro: "Ubuntu",
      }),
      "\\\\wsl$\\Ubuntu\\home\\me\\repo\\.claude\\worktrees\\a",
    );
    assert.equal(
      confirmedWorktreeDisplay({
        paneMainRoot: "C:/repo",
        agentToplevel: "C:/repo",
        agentMainRoot: "C:/repo",
        agentIsLinked: false,
        distro: null,
      }),
      null,
    );
    assert.equal(
      confirmedWorktreeDisplay({
        paneMainRoot: "C:/repo",
        agentToplevel: "D:/other/.claude/worktrees/a",
        agentMainRoot: "D:/other",
        agentIsLinked: true,
        distro: null,
      }),
      null,
    );
  });
});

describe("folderOpenChoices", () => {
  it("stays a single folder until a distinct worktree is known", () => {
    assert.deepEqual(
      folderOpenChoices({
        paneCwd: "C:\\repo",
        agentWorktree: null,
        mainRoot: "C:\\repo",
        paneIsWorktree: false,
        distro: null,
      }),
      [{ role: "pane", path: "C:\\repo" }],
    );
  });

  it("offers the agent worktree ahead of the main checkout", () => {
    assert.deepEqual(
      folderOpenChoices({
        paneCwd: "C:\\repo",
        agentWorktree: "C:\\repo\\.claude\\worktrees\\a",
        mainRoot: "C:\\repo",
        paneIsWorktree: false,
        distro: null,
      }),
      [
        { role: "pane", path: "C:\\repo" },
        { role: "worktree", path: "C:\\repo\\.claude\\worktrees\\a" },
      ],
    );
  });

  it("offers the main checkout when the pane itself is the worktree", () => {
    assert.deepEqual(
      folderOpenChoices({
        paneCwd: "\\\\wsl$\\Ubuntu\\home\\me\\repo-wt",
        agentWorktree: null,
        mainRoot: "/home/me/repo",
        paneIsWorktree: true,
        distro: "Ubuntu",
      }),
      [
        { role: "pane", path: "\\\\wsl$\\Ubuntu\\home\\me\\repo-wt" },
        { role: "main", path: "\\\\wsl$\\Ubuntu\\home\\me\\repo" },
      ],
    );
  });
});

describe("gitTargetForCwd", () => {
  it("runs a Linux path inside the pane distro on Windows", () => {
    assert.deepEqual(gitTargetForCwd("/home/me/repo", "Ubuntu", "win32"), {
      kind: "wsl",
      distro: "Ubuntu",
      linuxPath: "/home/me/repo",
    });
    assert.equal(gitTargetForCwd("/home/me/repo", null, "win32"), null);
    assert.deepEqual(gitTargetForCwd("C:\\repo", "Ubuntu", "win32"), {
      kind: "native",
      path: "C:\\repo",
    });
  });
});

describe("lastCwdInTranscript", () => {
  it("keeps the last cwd and skips a torn first line", () => {
    const text = [
      'orn","cwd":"/stale"}',
      JSON.stringify({ type: "user", cwd: "C:\\repo" }),
      JSON.stringify({ type: "assistant", cwd: "/mnt/c/repo/.claude/worktrees/a" }),
    ].join("\n");
    assert.equal(lastCwdInTranscript(text), "/mnt/c/repo/.claude/worktrees/a");
    assert.equal(lastCwdInTranscript(""), null);
  });
});
