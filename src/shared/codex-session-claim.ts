/**
 * Match new Codex rollout files to panes that launched `codex` without a known id.
 *
 * A file is claimed only when the folder and the start order identify one pane.
 * Anything ambiguous (two files for one pane, a shared file, tied timestamps)
 * is left unclaimed so parallel panes in the same folder are not cross-wired.
 */

export interface CodexRolloutCandidate {
  id: string;
  mtimeMs: number;
  cwd: string | null;
  /** Pane ids whose baseline did not already contain this file. */
  eligibleSessionIds: readonly string[];
}

export interface CodexWaiterRef {
  sessionId: string;
  cwd: string;
  startedAt: number;
}

export interface CodexRolloutClaim {
  sessionId: string;
  id: string;
}

function normCwd(cwd: string, caseInsensitive: boolean): string {
  let next = cwd.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (caseInsensitive) next = next.toLowerCase();
  return next;
}

function timesAreUnique(values: readonly number[]): boolean {
  return new Set(values).size === values.length;
}

/**
 * Pair rollout files with waiting panes. `caseInsensitive` follows the
 * filesystem (Windows / macOS).
 */
export function claimCodexRollouts(
  files: readonly CodexRolloutCandidate[],
  waiters: readonly CodexWaiterRef[],
  caseInsensitive: boolean,
): CodexRolloutClaim[] {
  const claims: CodexRolloutClaim[] = [];
  const remainingWaiters = waiters.filter((waiter) => normCwd(waiter.cwd, caseInsensitive));
  const remainingFiles = files.filter(
    (file) => file.cwd && normCwd(file.cwd, caseInsensitive) && file.eligibleSessionIds.length > 0,
  );

  const cwdOf = (cwd: string) => normCwd(cwd, caseInsensitive);
  const stillWaiting = () => remainingWaiters;

  let progress = true;
  while (progress) {
    progress = false;
    for (const waiter of [...stillWaiting()]) {
      const others = stillWaiting().filter(
        (other) => other !== waiter && cwdOf(other.cwd) === cwdOf(waiter.cwd),
      );
      const exclusive = remainingFiles.filter((file) => {
        if (!file.cwd || cwdOf(file.cwd) !== cwdOf(waiter.cwd)) return false;
        if (!file.eligibleSessionIds.includes(waiter.sessionId)) return false;
        return others.every((other) => !file.eligibleSessionIds.includes(other.sessionId));
      });
      const file = exclusive[0];
      if (!file || exclusive.length !== 1) continue;
      const waiterAt = remainingWaiters.indexOf(waiter);
      const fileAt = remainingFiles.indexOf(file);
      if (waiterAt < 0 || fileAt < 0) continue;
      claims.push({ sessionId: waiter.sessionId, id: file.id });
      remainingWaiters.splice(waiterAt, 1);
      remainingFiles.splice(fileAt, 1);
      progress = true;
    }
  }

  const cwdKeys = [...new Set(remainingWaiters.map((waiter) => cwdOf(waiter.cwd)))];
  for (const key of cwdKeys) {
    const group = remainingWaiters.filter((waiter) => cwdOf(waiter.cwd) === key);
    if (group.length < 2) continue;
    const shared = remainingFiles.filter((file) => {
      if (!file.cwd || cwdOf(file.cwd) !== key) return false;
      return group.every((waiter) => file.eligibleSessionIds.includes(waiter.sessionId));
    });
    if (shared.length !== group.length) continue;
    if (!timesAreUnique(group.map((waiter) => waiter.startedAt))) continue;
    if (!timesAreUnique(shared.map((file) => file.mtimeMs))) continue;
    const orderedWaiters = [...group].sort((a, b) => a.startedAt - b.startedAt);
    const orderedFiles = [...shared].sort(
      (a, b) => a.mtimeMs - b.mtimeMs || (a.id < b.id ? -1 : 1),
    );
    // Both lists have the same length (checked above).
    for (const [i, waiter] of orderedWaiters.entries()) {
      const file = orderedFiles[i];
      if (!file) break;
      claims.push({ sessionId: waiter.sessionId, id: file.id });
    }
  }

  return claims;
}
