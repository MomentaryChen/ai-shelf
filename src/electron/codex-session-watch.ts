import { claimCodexRollouts } from "../shared/codex-session-claim.js";
import { codexHome } from "../utils/config.js";
import { listCodexRollouts, readCodexRolloutCwd } from "./agent-session.js";

const POLL_MS = 400;
const WATCH_MS = 8_000;

interface CodexWaiter {
  sessionId: string;
  cwd: string;
  startedAt: number;
  deadline: number;
  baseline: ReadonlySet<string>;
  onId: (id: string) => void;
}

const waiters = new Map<string, CodexWaiter>();
const claimed = new Set<string>();
let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

function caseInsensitiveFs(): boolean {
  return process.platform === "win32" || process.platform === "darwin";
}

function stopTimerIfIdle(): void {
  if (waiters.size > 0 || !timer) return;
  clearInterval(timer);
  timer = null;
}

function tick(): void {
  if (ticking) return;
  ticking = true;
  try {
    const now = Date.now();
    for (const [sessionId, waiter] of waiters) {
      if (now >= waiter.deadline) waiters.delete(sessionId);
    }
    if (waiters.size === 0) {
      stopTimerIfIdle();
      return;
    }

    let refs: ReturnType<typeof listCodexRollouts>;
    try {
      refs = listCodexRollouts(codexHome());
    } catch {
      return;
    }

    const active = [...waiters.values()];
    const candidates = [];
    for (const ref of refs) {
      if (claimed.has(ref.id)) continue;
      const eligibleSessionIds = active
        .filter((waiter) => !waiter.baseline.has(ref.id))
        .map((waiter) => waiter.sessionId);
      if (eligibleSessionIds.length === 0) continue;
      let cwd: string | null = null;
      try {
        cwd = readCodexRolloutCwd(ref.path);
      } catch {
        cwd = null;
      }
      candidates.push({
        id: ref.id,
        mtimeMs: ref.mtimeMs,
        cwd,
        eligibleSessionIds,
      });
    }

    const claims = claimCodexRollouts(
      candidates,
      active.map((waiter) => ({
        sessionId: waiter.sessionId,
        cwd: waiter.cwd,
        startedAt: waiter.startedAt,
      })),
      caseInsensitiveFs(),
    );

    for (const claim of claims) {
      const waiter = waiters.get(claim.sessionId);
      if (!waiter) continue;
      claimed.add(claim.id);
      waiters.delete(claim.sessionId);
      try {
        waiter.onId(claim.id);
      } catch {
        /* the window that asked for the id is gone */
      }
    }
    stopTimerIfIdle();
  } finally {
    ticking = false;
  }
}

function ensureTimer(): void {
  if (timer) return;
  timer = setInterval(tick, POLL_MS);
  timer.unref();
}

/**
 * Watch `$CODEX_HOME/sessions` for a rollout created by this pane.
 * `baseline` must be the ids that already existed before the process was spawned.
 */
export function watchCodexSession(opts: {
  sessionId: string;
  cwd: string;
  startedAt: number;
  baseline: ReadonlySet<string>;
  onId: (id: string) => void;
}): void {
  stopCodexSessionWatch(opts.sessionId);
  waiters.set(opts.sessionId, {
    sessionId: opts.sessionId,
    cwd: opts.cwd,
    startedAt: opts.startedAt,
    deadline: opts.startedAt + WATCH_MS,
    baseline: opts.baseline,
    onId: opts.onId,
  });
  ensureTimer();
  tick();
}

export function stopCodexSessionWatch(sessionId: string): void {
  waiters.delete(sessionId);
  stopTimerIfIdle();
}
