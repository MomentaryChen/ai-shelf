/**
 * IPC for finishing the files in a change review: commit those paths, push
 * the branch, open a pull request. The sequence lives in `shared/git-ship`.
 */
import { execFile } from "node:child_process";
import { ipcMain } from "electron";
import {
  shipCommit,
  shipPullRequest,
  shipPush,
  type GitRunner,
  type ShipError,
  type ShipRun,
} from "../shared/git-ship.js";
import { isRemoteCwd } from "../shared/git-change-review.js";
import type { GitCwdTarget } from "../shared/git-worktree.js";
import { clearGitInfoCache, resolveTarget, runGit } from "./git-handlers.js";

const SHIP_TIMEOUT_MS = 120_000;

function toRun(r: { ok: boolean; stdout: string; stderr: string; missing: boolean }): ShipRun {
  return { ok: r.ok, stdout: r.stdout, stderr: r.stderr, missing: r.missing };
}

function gitRunner(target: GitCwdTarget): GitRunner {
  return (args, opts) =>
    runGit(target, args, SHIP_TIMEOUT_MS, { allowLocks: opts?.allowLocks }).then(toRun);
}

function runGh(target: GitCwdTarget, args: string[]): Promise<ShipRun> {
  const file = target.kind === "wsl" ? "wsl.exe" : "gh";
  const argv =
    target.kind === "wsl"
      ? ["-d", target.distro, "--cd", target.linuxPath, "-e", "gh", ...args]
      : args;
  const cwd = target.kind === "native" ? target.path : undefined;
  return new Promise((resolve) => {
    execFile(
      file,
      argv,
      {
        cwd,
        timeout: SHIP_TIMEOUT_MS,
        windowsHide: true,
        shell: false,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ ok: true, stdout, stderr, missing: false });
          return;
        }
        const code = (err as NodeJS.ErrnoException).code;
        resolve({
          ok: false,
          stdout,
          stderr: stderr.replace(/\0/gu, "").trim() || err.message,
          missing: code === "ENOENT",
        });
      },
    );
  });
}

type ShipReq = { ok: true; cwd: string; message?: unknown; paths?: unknown; base?: unknown };

function parseCwd(raw: unknown): ShipReq | ShipError {
  if (!raw || typeof raw !== "object") return { ok: false, code: "git-failed" };
  const { cwd, message, paths, base } = raw as Record<string, unknown>;
  if (typeof cwd !== "string" || !cwd.trim()) return { ok: false, code: "git-failed" };
  if (isRemoteCwd(cwd)) return { ok: false, code: "git-failed", error: "remote" };
  return { ok: true, cwd: cwd.trim(), message, paths, base };
}

async function targetFor(cwd: string): Promise<GitCwdTarget | ShipError> {
  const target = await resolveTarget(cwd);
  if (!target) return { ok: false, code: "git-failed", error: "unsupported cwd" };
  return target;
}

async function commit(raw: unknown) {
  const req = parseCwd(raw);
  if (!req.ok) return req;
  const target = await targetFor(req.cwd);
  if (!("kind" in target)) return target;
  const result = await shipCommit({ message: req.message, paths: req.paths }, gitRunner(target));
  if (result.ok) clearGitInfoCache();
  return result;
}

async function push(raw: unknown) {
  const req = parseCwd(raw);
  if (!req.ok) return req;
  const target = await targetFor(req.cwd);
  if (!("kind" in target)) return target;
  const result = await shipPush(gitRunner(target));
  if (result.ok) clearGitInfoCache();
  return result;
}

async function pullRequest(raw: unknown) {
  const req = parseCwd(raw);
  if (!req.ok) return req;
  const target = await targetFor(req.cwd);
  if (!("kind" in target)) return target;
  return shipPullRequest({ message: req.message, base: req.base }, gitRunner(target), (args) =>
    runGh(target, args),
  );
}

function guard<T>(fn: (raw: unknown) => Promise<T>) {
  return (_event: unknown, raw: unknown): Promise<T | ShipError> =>
    fn(raw).catch((err: unknown) => ({
      ok: false as const,
      code: "git-failed" as const,
      error: err instanceof Error ? err.message : String(err),
    }));
}

export function registerGitShipHandlers(): void {
  ipcMain.handle("git-ship-commit", guard(commit));
  ipcMain.handle("git-ship-push", guard(push));
  ipcMain.handle("git-ship-pr", guard(pullRequest));
}
