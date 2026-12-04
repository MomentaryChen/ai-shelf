/**
 * The folder Claude is in, when that folder is a linked worktree of the pane's
 * repo. The session id picks the transcript (one file per conversation), so
 * two panes in the same checkout cannot see each other's worktree.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { platform } from "node:os";
import { join } from "node:path";
import { isValidAgentSessionId } from "../shared/agent-session-resume.js";
import { isRemoteCwd } from "../shared/git-change-review.js";
import { confirmedWorktreeDisplay, lastCwdInTranscript } from "../shared/open-folder-targets.js";
import { convertWslPath, isValidWslDistroName } from "../shared/wsl-paths.js";

const TAIL_BYTES = 512 * 1024;

export type WorktreeProbe = {
  toplevel: string;
  mainRoot: string;
  isLinkedWorktree: boolean;
};

type WslIdentity = { home: string; distro: string };

const wslIdentityCache = new Map<string, WslIdentity | null>();

/** `HOME` and distro name from a running WSL. Cached. Never used off Windows. */
export function wslIdentity(distro: string): WslIdentity | null {
  if (platform() !== "win32") return null;
  const key = distro.trim() || "default";
  const hit = wslIdentityCache.get(key);
  if (hit !== undefined) return hit;
  const args = distro.trim()
    ? ["-d", distro.trim(), "-e", "printenv", "HOME", "WSL_DISTRO_NAME"]
    : ["-e", "printenv", "HOME", "WSL_DISTRO_NAME"];
  let identity: WslIdentity | null = null;
  try {
    const out = execFileSync("wsl.exe", args, {
      encoding: "utf8",
      timeout: 8_000,
      windowsHide: true,
    });
    const [home, name] = out.split(/\r?\n/u).map((line) => line.trim());
    if (home.startsWith("/") && name && isValidWslDistroName(name)) {
      identity = { home, distro: name };
    }
  } catch {
    identity = null;
  }
  wslIdentityCache.set(key, identity);
  return identity;
}

/** `~/.claude/projects` inside the distro, as a Windows UNC path. */
export function wslProjectsDir(distro: string): string | null {
  const identity = wslIdentity(distro);
  if (!identity) return null;
  const converted = convertWslPath(`${identity.home}/.claude/projects`, {
    direction: "to-windows",
    distro: identity.distro,
    windowsStyle: "unc",
  });
  return converted.ok ? converted.result : null;
}

/**
 * Newest `<projects>/<encoded-cwd>/<sessionId>.jsonl`. The id is a UUID, so
 * the file name cannot escape the directory. Several copies (the checkout and
 * a worktree Claude entered later) resolve to the one written most recently.
 */
export function findNewestSessionTranscript(projectsDir: string, sessionId: string): string | null {
  if (!isValidAgentSessionId(sessionId)) return null;
  let names: string[];
  try {
    names = readdirSync(projectsDir);
  } catch {
    return null;
  }
  let best: { path: string; mtime: number } | null = null;
  for (const name of names) {
    const file = join(projectsDir, name, `${sessionId}.jsonl`);
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    if (!best || mtime >= best.mtime) best = { path: file, mtime };
  }
  return best?.path ?? null;
}

export function wslSessionTranscriptExists(distro: string, sessionId: string): boolean {
  const dir = wslProjectsDir(distro);
  if (!dir) return false;
  return findNewestSessionTranscript(dir, sessionId) !== null;
}

/** Read the end of a transcript. Drops a torn first line when the file is longer than `maxBytes`. */
export async function readTranscriptTail(path: string, maxBytes = TAIL_BYTES): Promise<string> {
  const fh = await open(path, "r");
  try {
    const size = (await fh.stat()).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    if (buf.length === 0) return "";
    await fh.read(buf, 0, buf.length, start);
    let text = buf.toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      text = nl >= 0 ? text.slice(nl + 1) : "";
    }
    return text;
  } finally {
    await fh.close();
  }
}

export async function lookupAgentWorktreeFolder(
  input: {
    cwd: string;
    agentSessionId: string;
    projectsDir: string;
    distro: string | null;
  },
  probe: (cwd: string, distro: string | null) => Promise<WorktreeProbe | null>,
): Promise<string | null> {
  if (!isValidAgentSessionId(input.agentSessionId)) return null;
  if (isRemoteCwd(input.cwd)) return null;
  const file = findNewestSessionTranscript(input.projectsDir, input.agentSessionId);
  if (!file) return null;
  let text: string;
  try {
    text = await readTranscriptTail(file);
  } catch {
    return null;
  }
  const agentCwd = lastCwdInTranscript(text);
  if (!agentCwd) return null;
  const [pane, agent] = await Promise.all([
    probe(input.cwd, input.distro),
    probe(agentCwd, input.distro),
  ]);
  if (!pane || !agent) return null;
  return confirmedWorktreeDisplay({
    paneMainRoot: pane.mainRoot,
    agentToplevel: agent.toplevel,
    agentMainRoot: agent.mainRoot,
    agentIsLinked: agent.isLinkedWorktree,
    distro: input.distro,
    hostPlatform: platform(),
  });
}
