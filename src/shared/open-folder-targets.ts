/**
 * Which folders the status-bar button can open: the pane's own directory, and
 * a second one when this repo has a linked worktree (Claude's current
 * worktree, or the main checkout when the pane itself is the worktree).
 * String-only so the renderer and tests share it.
 */

import { classifyGitCwd, toNativeDisplayPath, type GitCwdTarget } from "./git-worktree.js";
import { convertWslPath, detectWslPathKind, isValidWslDistroName } from "./wsl-paths.js";

export type FolderChoiceRole = "pane" | "worktree" | "main";

export type FolderChoice = {
  role: FolderChoiceRole;
  path: string;
};

/** `wsl:Ubuntu` → that distro. `wsl.exe` → "" (the default distro). Anything else → null. */
export function distroFromPtyShell(shell: string | null | undefined): string | null {
  const name = shell?.trim() ?? "";
  if (/^wsl\.exe$/iu.test(name)) return "";
  const tagged = /^wsl:([^:]+)$/iu.exec(name);
  const distro = tagged?.[1];
  return distro && isValidWslDistroName(distro) ? distro : null;
}

/** Distro encoded in a `\\wsl$\` / `\\wsl.localhost\` path, if the name is usable. */
export function distroFromCwd(cwd: string): string | null {
  const unc = /^\\\\(?:wsl\$|wsl\.localhost)\\([^\\/]+)/iu.exec(cwd.trim());
  const distro = unc?.[1];
  return distro && isValidWslDistroName(distro) ? distro : null;
}

/**
 * Path Explorer can open. Drive letters stay drive letters (`/mnt/c/…` →
 * `C:\…`). A Linux home path becomes `\\wsl$\<distro>\…` when the distro is
 * known. Returns null when a Linux path has no distro to attach.
 */
export function agentCwdToWindowsPath(
  cwd: string,
  distro: string | null,
  hostPlatform = "win32",
): string | null {
  const path = cwd.trim();
  if (!path) return null;
  const kind = detectWslPathKind(path);
  if (kind === "win-drive") return toNativeDisplayPath(path);
  if (kind === "win-unc") return path.replace(/\//gu, "\\");
  if (kind === "wsl-mnt") {
    const drive = convertWslPath(path, { direction: "to-windows", windowsStyle: "drive" });
    return drive.ok ? drive.result : null;
  }
  if (kind === "linux") {
    const name = distro?.trim() ?? "";
    if (isValidWslDistroName(name)) {
      const unc = convertWslPath(path, {
        direction: "to-windows",
        distro: name,
        windowsStyle: "unc",
      });
      return unc.ok ? unc.result : null;
    }
    // A Linux host opens the path as-is. On Windows it is only openable once a distro is known.
    if (hostPlatform !== "win32" && path.startsWith("/")) return path;
    return null;
  }
  return null;
}

/**
 * Comparable key. `/mnt/c/repo` and `C:\repo` meet. A Linux home and its
 * `\\wsl$\` form meet. The UNC prefix is kept — a generic path normalizer
 * collapses the leading `\\` and the two stop matching.
 */
function folderKey(path: string, distro: string | null): string {
  const kind = detectWslPathKind(path);
  let display = path.trim();
  if (kind === "wsl-mnt") {
    const drive = convertWslPath(path, { direction: "to-windows", windowsStyle: "drive" });
    if (drive.ok) display = drive.result;
  } else if (kind === "linux" && distro && isValidWslDistroName(distro)) {
    const unc = agentCwdToWindowsPath(path, distro, "win32");
    if (unc) display = unc;
  } else if (kind === "win-drive") {
    display = toNativeDisplayPath(path);
  } else if (kind === "win-unc") {
    display = path.trim().replace(/\//gu, "\\");
  }
  const slashed = display.replace(/\\/gu, "/").replace(/\/+$/u, "");
  const fold = /^[A-Za-z]:/u.test(slashed) || slashed.toLowerCase().startsWith("//wsl");
  return fold ? slashed.toLowerCase() : slashed;
}

export function sameFolderPath(a: string, b: string, distro: string | null = null): boolean {
  return folderKey(a, distro) === folderKey(b, distro);
}

export function sameRepoRoot(a: string, b: string, distro: string | null): boolean {
  return sameFolderPath(a, b, distro);
}

/**
 * Windows path of a linked worktree that belongs to the pane's repo.
 * Null when the agent is still on the main checkout, or the two trees are not the same repo.
 */
export function confirmedWorktreeDisplay(input: {
  paneMainRoot: string;
  agentToplevel: string;
  agentMainRoot: string;
  agentIsLinked: boolean;
  distro: string | null;
  hostPlatform?: string;
}): string | null {
  const host = input.hostPlatform ?? "win32";
  if (!input.agentIsLinked) return null;
  if (!sameRepoRoot(input.paneMainRoot, input.agentMainRoot, input.distro)) return null;
  const display = agentCwdToWindowsPath(input.agentToplevel, input.distro, host);
  if (!display) return null;
  const paneMain =
    agentCwdToWindowsPath(input.paneMainRoot, input.distro, host) ?? input.paneMainRoot;
  if (sameFolderPath(display, paneMain, input.distro)) return null;
  return display;
}

/**
 * One entry, or two when a distinct worktree (or the main checkout) is known.
 * The pane folder is always first.
 */
export function folderOpenChoices(input: {
  paneCwd: string;
  /** Windows path of the agent's linked worktree, already confirmed. */
  agentWorktree: string | null;
  /** `git` main checkout. May be a Linux path when the probe ran inside WSL. */
  mainRoot: string | null;
  paneIsWorktree: boolean;
  distro: string | null;
}): FolderChoice[] {
  const pane = input.paneCwd.trim();
  if (!pane) return [];
  const choices: FolderChoice[] = [{ role: "pane", path: pane }];
  const agent = input.agentWorktree?.trim() ?? "";
  if (agent && !sameFolderPath(agent, pane, input.distro)) {
    choices.push({ role: "worktree", path: agent });
    return choices;
  }
  if (!input.paneIsWorktree || !input.mainRoot?.trim()) return choices;
  const main = agentCwdToWindowsPath(input.mainRoot, input.distro);
  if (!main || sameFolderPath(main, pane, input.distro)) return choices;
  choices.push({ role: "main", path: main });
  return choices;
}

/** Where to run git for a cwd. A bare Linux path on Windows uses `distro` and never guesses one. */
export function gitTargetForCwd(
  cwd: string,
  distro: string | null,
  hostPlatform: string,
): GitCwdTarget | null {
  const classified = classifyGitCwd(cwd, hostPlatform);
  if (classified) return classified;
  const kind = detectWslPathKind(cwd);
  if (hostPlatform === "win32" && (kind === "linux" || kind === "wsl-mnt")) {
    const name = distro?.trim() ?? "";
    if (!isValidWslDistroName(name)) return null;
    const linuxPath = cwd.trim().startsWith("/") ? cwd.trim() : `/${cwd.trim()}`;
    return { kind: "wsl", distro: name, linuxPath };
  }
  return null;
}

/** Last `"cwd"` on a Claude Code transcript (a tail is enough). Malformed lines are skipped. */
export function lastCwdInTranscript(text: string): string | null {
  let cwd: string | null = null;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const rec = JSON.parse(trimmed) as { cwd?: unknown };
      if (typeof rec.cwd === "string" && rec.cwd.trim()) cwd = rec.cwd.trim();
    } catch {
      /* a tail can start mid-line */
    }
  }
  return cwd;
}
