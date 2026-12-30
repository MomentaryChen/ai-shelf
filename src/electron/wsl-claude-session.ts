/**
 * Where Claude keeps its transcripts inside a WSL distro, read from Windows.
 *
 * Everything here is async: `wsl.exe` and `\\wsl.localhost\…` both boot a
 * stopped distro, which takes seconds, and the main process must keep pumping
 * windows meanwhile. A failed lookup is "unknown", never "missing": the caller
 * drops a pane's saved conversation only when the transcript is really gone.
 */
import { readdir, stat } from "node:fs/promises";
import { platform } from "node:os";
import { join } from "node:path";
import { isValidAgentSessionId } from "../shared/agent-session-resume.js";
import { convertWslPath, isValidWslDistroName } from "../shared/wsl-paths.js";
import { runWsl, type WslRunResult } from "./wsl-exec.js";

const IDENTITY_TIMEOUT_MS = 8_000;
const TRANSCRIPT_TIMEOUT_MS = 8_000;
/** Extra wait for a `wsl.exe` that does not go away when execFile kills it. */
const KILL_GRACE_MS = 1_000;
/**
 * After a failure, answer "unknown" for this long without a new process. The
 * status bar polls, and a layout restore starts its panes one by one: without
 * the pause each pane would wait for its own timeout.
 */
const FAILURE_COOLDOWN_MS = 10_000;

export type WslIdentity = { home: string; distro: string };

type WslIdentityDeps = {
  hostPlatform: string;
  run: (args: string[], opts: { encoding: "utf8"; timeoutMs: number }) => Promise<WslRunResult>;
  now: () => number;
  timeoutMs: number;
};

/** Resolves to `fallback` when `work` rejects or takes longer than `ms`. */
function settleWithin<T, F>(work: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(fallback);
    }, ms);
    work
      .then(resolve, () => {
        resolve(fallback);
      })
      .finally(() => {
        clearTimeout(timer);
      });
  });
}

function parseIdentity(stdout: string): WslIdentity | null {
  const [home = "", name] = stdout.split(/\r?\n/u).map((line) => line.trim());
  return home.startsWith("/") && name && isValidWslDistroName(name) ? { home, distro: name } : null;
}

/**
 * Lookup of `HOME` and the distro name ("" = default distro). Concurrent calls
 * for one distro share a process. Only successes are cached.
 */
export function createWslIdentityLookup(
  overrides: Partial<WslIdentityDeps> = {},
): (distro: string) => Promise<WslIdentity | null> {
  const deps: WslIdentityDeps = {
    hostPlatform: platform(),
    run: runWsl,
    now: Date.now,
    timeoutMs: IDENTITY_TIMEOUT_MS,
    ...overrides,
  };
  const known = new Map<string, WslIdentity>();
  const inFlight = new Map<string, Promise<WslIdentity | null>>();
  const failedAt = new Map<string, number>();

  const query = async (key: string): Promise<WslIdentity | null> => {
    const args = [...(key ? ["-d", key] : []), "-e", "printenv", "HOME", "WSL_DISTRO_NAME"];
    const result = await settleWithin(
      deps.run(args, { encoding: "utf8", timeoutMs: deps.timeoutMs }),
      deps.timeoutMs + KILL_GRACE_MS,
      null,
    );
    const identity = result?.ok ? parseIdentity(String(result.stdout)) : null;
    if (identity) {
      known.set(key, identity);
      failedAt.delete(key);
    } else {
      failedAt.set(key, deps.now());
    }
    return identity;
  };

  return async (distro) => {
    if (deps.hostPlatform !== "win32") return null;
    const key = distro.trim();
    const hit = known.get(key);
    if (hit) return hit;
    const running = inFlight.get(key);
    if (running) return running;
    const failed = failedAt.get(key);
    if (failed !== undefined && deps.now() - failed < FAILURE_COOLDOWN_MS) return null;
    const started = query(key).finally(() => inFlight.delete(key));
    inFlight.set(key, started);
    return started;
  };
}

/** The app-wide lookup. Never runs `wsl.exe` off Windows. */
export const wslIdentity = createWslIdentityLookup();

function toUnc(identity: WslIdentity, linuxPath: string): string | null {
  const converted = convertWslPath(linuxPath, {
    direction: "to-windows",
    distro: identity.distro,
    windowsStyle: "unc",
  });
  return converted.ok ? converted.result : null;
}

/** `~/.claude/projects` inside the distro, as a Windows UNC path. */
export async function wslProjectsDir(distro: string): Promise<string | null> {
  const identity = await wslIdentity(distro);
  return identity ? toUnc(identity, `${identity.home}/.claude/projects`) : null;
}

export type SessionFs = {
  readdir: (path: string) => Promise<string[]>;
  stat: (path: string) => Promise<{ mtimeMs: number }>;
};

const nodeFs: SessionFs = { readdir: (path) => readdir(path), stat: (path) => stat(path) };

export type TranscriptSearch =
  | { state: "found"; path: string }
  /** `noProjectsDir`: the projects folder itself was not there. */
  | { state: "missing"; noProjectsDir?: true }
  | { state: "unknown" };

function isAbsent(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Newest `<projects>/<encoded-cwd>/<sessionId>.jsonl`. The id is a UUID, so
 * the file name cannot escape the directory. Several copies (the checkout and
 * a worktree Claude entered later) resolve to the one written most recently.
 */
export async function findNewestSessionTranscript(
  projectsDir: string,
  sessionId: string,
  fs: SessionFs = nodeFs,
): Promise<TranscriptSearch> {
  if (!isValidAgentSessionId(sessionId)) return { state: "missing" };
  let names: string[];
  try {
    names = await fs.readdir(projectsDir);
  } catch (err) {
    return isAbsent(err) ? { state: "missing", noProjectsDir: true } : { state: "unknown" };
  }
  let best: { path: string; mtime: number } | null = null;
  let unreadable = false;
  for (const name of names) {
    const path = join(projectsDir, name, `${sessionId}.jsonl`);
    try {
      const mtime = (await fs.stat(path)).mtimeMs;
      if (!best || mtime >= best.mtime) best = { path, mtime };
    } catch (err) {
      if (!isAbsent(err)) unreadable = true;
    }
  }
  if (best) return { state: "found", path: best.path };
  return { state: unreadable ? "unknown" : "missing" };
}

/**
 * Whether the distro has a transcript for this conversation: `true`, `false`
 * (looked, not there), or `"unknown"` (the distro did not answer in time).
 */
export async function wslSessionTranscriptExists(
  distro: string,
  sessionId: string,
  deps: {
    hostPlatform?: string;
    identity?: (distro: string) => Promise<WslIdentity | null>;
    fs?: SessionFs;
    timeoutMs?: number;
  } = {},
): Promise<boolean | "unknown"> {
  if ((deps.hostPlatform ?? platform()) !== "win32") return false;
  if (!isValidAgentSessionId(sessionId)) return false;
  const identity = await (deps.identity ?? wslIdentity)(distro);
  if (!identity) return "unknown";
  const home = toUnc(identity, identity.home);
  const projectsDir = toUnc(identity, `${identity.home}/.claude/projects`);
  if (!home || !projectsDir) return "unknown";
  const fs = deps.fs ?? nodeFs;
  const search = async (): Promise<boolean | "unknown"> => {
    const result = await findNewestSessionTranscript(projectsDir, sessionId, fs);
    if (result.state === "found") return true;
    if (result.state === "unknown") return "unknown";
    // An unreachable share can also report "not found", so check that home is there.
    if (result.noProjectsDir) await fs.stat(home);
    return false;
  };
  return settleWithin(search(), deps.timeoutMs ?? TRANSCRIPT_TIMEOUT_MS, "unknown" as const);
}

/**
 * Guards one conversation while its launch waits on WSL. The newest launch
 * wins: an older one belongs to a page or restore that has since started over,
 * and two agents must not write one transcript.
 */
export function createSessionLaunchClaims(): (sessionId: string | undefined) => {
  /** Ends the claim. False when a newer launch took the conversation. */
  settle: () => boolean;
} {
  const latest = new Map<string, symbol>();
  return (sessionId) => {
    if (!isValidAgentSessionId(sessionId)) return { settle: () => true };
    const key = sessionId.toLowerCase();
    const token = Symbol(key);
    latest.set(key, token);
    return {
      settle: () => {
        if (latest.get(key) !== token) return false;
        latest.delete(key);
        return true;
      },
    };
  };
}
