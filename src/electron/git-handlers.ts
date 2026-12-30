import { ipcMain } from "electron";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import {
  classifyGitCwd,
  deriveWorktreePath,
  isSafeRefArg,
  parsePorcelainDirty,
  parseRevParseProbe,
  toNativeDisplayPath,
  type GitCwdInfo,
  type GitCwdTarget,
  type GitRevParseProbe,
  type GitWorktreeAddResult,
} from "../shared/git-worktree.js";
import { isValidAgentSessionId } from "../shared/agent-session-resume.js";
import { distroFromPtyShell, gitTargetForCwd } from "../shared/open-folder-targets.js";
import { claudeConfigDirForEnv } from "./agent-session.js";
import { lookupAgentWorktreeFolder } from "./agent-worktree-folder.js";
import { registerChangeReviewHandlers } from "./git-change-review.js";
import { registerGitShipHandlers } from "./git-ship.js";
import { wslIdentity, wslProjectsDir } from "./wsl-claude-session.js";
import { listRunningWslDistros } from "./wsl-exec.js";

export const PROBE_TIMEOUT_MS = 2_500;
const DIRTY_TIMEOUT_MS = 1_500;
const WORKTREE_ADD_TIMEOUT_MS = 120_000;
/** Probes for the same cwd within this window share one result. */
const INFO_CACHE_MS = 2_000;
const WSL_RUNNING_CACHE_MS = 30_000;

export type GitRun = {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** git (or wsl.exe) could not be started. */
  missing: boolean;
  /** Killed by the timeout. */
  timedOut?: boolean;
};

/**
 * Run git without a shell. Background probes pass `--no-optional-locks` so
 * they never take `index.lock` out from under an agent running git in a pane.
 */
export function runGit(
  target: GitCwdTarget,
  args: string[],
  timeoutMs: number,
  opts?: {
    allowLocks?: boolean;
    /** Use this index file instead of the repo's (`GIT_INDEX_FILE`); a Linux path for WSL. */
    indexFile?: string;
    maxBuffer?: number;
  },
): Promise<GitRun> {
  const gitArgs = [
    ...(opts?.allowLocks ? [] : ["--no-optional-locks"]),
    "-C",
    target.kind === "wsl" ? target.linuxPath : target.path,
    ...args,
  ];
  const file = target.kind === "wsl" ? "wsl.exe" : "git";
  // Env vars do not cross wsl.exe, so a WSL index override goes through `env`.
  const wslGit = opts?.indexFile ? ["env", `GIT_INDEX_FILE=${opts.indexFile}`, "git"] : ["git"];
  const argv = target.kind === "wsl" ? ["-d", target.distro, "-e", ...wslGit, ...gitArgs] : gitArgs;
  const indexEnv =
    opts?.indexFile && target.kind === "native" ? { GIT_INDEX_FILE: opts.indexFile } : {};
  return new Promise((resolve) => {
    execFile(
      file,
      argv,
      {
        timeout: timeoutMs,
        windowsHide: true,
        shell: false,
        encoding: "utf8",
        maxBuffer: opts?.maxBuffer ?? 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...indexEnv },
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
          timedOut: (err as { killed?: boolean }).killed === true,
        });
      },
    );
  });
}

let wslRunning: { at: number; names: Promise<string[]> } | null = null;

/** Never boot a stopped distro just to draw a status bar segment. */
async function runningWslDistros(): Promise<string[]> {
  const now = Date.now();
  if (!wslRunning || now - wslRunning.at > WSL_RUNNING_CACHE_MS) {
    wslRunning = { at: now, names: listRunningWslDistros() };
  }
  return wslRunning.names;
}

async function isWslDistroRunning(distro: string): Promise<boolean> {
  const names = await runningWslDistros();
  return names.some((n) => n.toLowerCase() === distro.toLowerCase());
}

export async function resolveTarget(cwd: unknown): Promise<GitCwdTarget | null> {
  if (typeof cwd !== "string") return null;
  const target = classifyGitCwd(cwd, platform());
  if (!target) return null;
  if (target.kind === "wsl" && !(await isWslDistroRunning(target.distro))) return null;
  return target;
}

export async function probeRepo(target: GitCwdTarget): Promise<GitRevParseProbe | null> {
  const r = await runGit(
    target,
    ["rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir"],
    PROBE_TIMEOUT_MS,
  );
  if (!r.ok) return null;
  return parseRevParseProbe(r.stdout, target.kind === "wsl" ? target.linuxPath : target.path);
}

async function readHead(
  target: GitCwdTarget,
): Promise<{ branch: string; detached: boolean } | null> {
  const sym = await runGit(
    target,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    PROBE_TIMEOUT_MS,
  );
  const name = sym.stdout.trim();
  if (sym.ok && name) return { branch: name, detached: false };
  const sha = await runGit(target, ["rev-parse", "--short", "HEAD"], PROBE_TIMEOUT_MS);
  const short = sha.stdout.trim();
  if (sha.ok && short) return { branch: short, detached: true };
  return null;
}

async function readDirty(target: GitCwdTarget): Promise<boolean | null> {
  const r = await runGit(target, ["status", "--porcelain", "-uno"], DIRTY_TIMEOUT_MS);
  return r.ok ? parsePorcelainDirty(r.stdout) : null;
}

async function computeGitInfo(cwd: unknown): Promise<GitCwdInfo | null> {
  const target = await resolveTarget(cwd);
  if (!target) return null;
  const probe = await probeRepo(target);
  if (!probe) return null;
  const [head, dirty] = await Promise.all([readHead(target), readDirty(target)]);
  if (!head) return null;
  return {
    branch: head.branch,
    detached: head.detached,
    isLinkedWorktree: probe.isLinkedWorktree,
    dirty,
    toplevel: toNativeDisplayPath(probe.toplevel),
    mainRoot: toNativeDisplayPath(probe.mainRoot),
    wsl: target.kind === "wsl",
  };
}

const infoCache = new Map<string, { at: number; result: Promise<GitCwdInfo | null> }>();

/** Drop cached branch / dirty answers after a command changed the working tree. */
export function clearGitInfoCache(): void {
  infoCache.clear();
}

function getGitInfo(cwd: unknown): Promise<GitCwdInfo | null> {
  if (typeof cwd !== "string" || !cwd.trim()) return Promise.resolve(null);
  const key = cwd.trim();
  const now = Date.now();
  const hit = infoCache.get(key);
  if (hit && now - hit.at < INFO_CACHE_MS) return hit.result;
  const result = computeGitInfo(key).catch(() => null);
  infoCache.set(key, { at: now, result });
  if (infoCache.size > 200) {
    for (const [k, v] of infoCache) {
      if (now - v.at >= INFO_CACHE_MS) infoCache.delete(k);
    }
  }
  return result;
}

function gitError(r: GitRun): GitWorktreeAddResult {
  if (r.missing) return { ok: false, code: "git-missing" };
  return { ok: false, code: "git-failed", error: r.stderr || r.stdout.trim() };
}

/**
 * `git worktree add` next to the main checkout. Never deletes, never forces:
 * an existing target path or branch is reported back instead.
 */
async function addWorktree(req: unknown): Promise<GitWorktreeAddResult> {
  if (!req || typeof req !== "object") return { ok: false, code: "not-repo" };
  const { cwd, branch, base, useExisting } = req as Record<string, unknown>;
  if (typeof cwd !== "string" || !cwd.trim()) return { ok: false, code: "not-repo" };
  const target = classifyGitCwd(cwd, platform());
  // WSL panes: the new pane's cwd would be a \\wsl$ UNC path, which the
  // Windows shells cannot start in — keep this native-only.
  if (!target || target.kind !== "native") return { ok: false, code: "unsupported-cwd" };

  const branchName = typeof branch === "string" ? branch.trim() : "";
  if (!isSafeRefArg(branchName)) return { ok: false, code: "invalid-branch" };
  const checked = await runGit(
    target,
    ["check-ref-format", "--branch", branchName],
    PROBE_TIMEOUT_MS,
  );
  if (checked.missing) return { ok: false, code: "git-missing" };
  if (!checked.ok) return { ok: false, code: "invalid-branch" };

  const probe = await probeRepo(target);
  if (!probe) return { ok: false, code: "not-repo" };

  const path = deriveWorktreePath(probe.mainRoot, branchName);
  if (existsSync(path)) return { ok: false, code: "path-exists", path };

  const exists = await runGit(
    target,
    ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`],
    PROBE_TIMEOUT_MS,
  );
  const branchExists = exists.ok;

  let args: string[];
  if (branchExists) {
    if (useExisting !== true) return { ok: false, code: "branch-exists", path };
    args = ["worktree", "add", path, branchName];
  } else {
    args = ["worktree", "add", "-b", branchName, path];
    const baseRef = typeof base === "string" ? base.trim() : "";
    if (baseRef) {
      if (!isSafeRefArg(baseRef)) return { ok: false, code: "invalid-base" };
      const verified = await runGit(
        target,
        ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`],
        PROBE_TIMEOUT_MS,
      );
      if (!verified.ok) return { ok: false, code: "invalid-base" };
      args.push(baseRef);
    }
  }

  const added = await runGit(target, args, WORKTREE_ADD_TIMEOUT_MS, { allowLocks: true });
  if (!added.ok) return gitError(added);
  infoCache.clear();
  return { ok: true, path, branch: branchName, createdBranch: !branchExists };
}

async function probeWorktreeCwd(
  cwd: string,
  distro: string | null,
): Promise<{ toplevel: string; mainRoot: string; isLinkedWorktree: boolean } | null> {
  const target = gitTargetForCwd(cwd, distro, platform());
  if (!target) return null;
  if (target.kind === "wsl" && !(await isWslDistroRunning(target.distro))) return null;
  const probe = await probeRepo(target);
  if (!probe) return null;
  return {
    toplevel: probe.toplevel,
    mainRoot: probe.mainRoot,
    isLinkedWorktree: probe.isLinkedWorktree,
  };
}

/** `wsl:Ubuntu` is that distro. `wsl.exe` asks WSL for the default. Other shells are native. */
async function distroForShell(shell: string | null): Promise<string | null> {
  const parsed = distroFromPtyShell(shell);
  if (parsed === null) return null;
  if (parsed) return parsed;
  // The default distro has no name yet; with nothing running it is stopped too.
  if ((await runningWslDistros()).length === 0) return null;
  return (await wslIdentity(""))?.distro ?? null;
}

/** Linked worktree Claude has entered for this pane's session, as a Windows path. */
async function agentWorktreeFolder(req: unknown): Promise<{ path: string | null }> {
  if (!req || typeof req !== "object") return { path: null };
  const { cwd, agentSessionId, shell } = req as Record<string, unknown>;
  if (typeof cwd !== "string" || !cwd.trim() || cwd.length > 4096) return { path: null };
  if (!isValidAgentSessionId(agentSessionId)) return { path: null };
  const shellName = typeof shell === "string" ? shell.slice(0, 200) : null;
  const distro = await distroForShell(shellName);
  if (distro && !(await isWslDistroRunning(distro))) return { path: null };
  const projectsDir = distro
    ? await wslProjectsDir(distro)
    : join(claudeConfigDirForEnv(process.env), "projects");
  if (!projectsDir) return { path: null };
  const path = await lookupAgentWorktreeFolder(
    { cwd: cwd.trim(), agentSessionId, projectsDir, distro },
    probeWorktreeCwd,
  );
  return { path };
}

export function registerGitHandlers(): void {
  ipcMain.handle("git-cwd-info", (_event, cwd: unknown) => getGitInfo(cwd));
  ipcMain.handle("git-worktree-add", (_event, req: unknown) => addWorktree(req));
  ipcMain.handle("agent-worktree-folder", (_event, req: unknown) => agentWorktreeFolder(req));
  registerChangeReviewHandlers();
  registerGitShipHandlers();
}
