/**
 * Ends the processes of closed terminals on macOS / Linux, where node-pty's `kill()`
 * only sends SIGHUP to the shell. (On Windows node-pty stops the console's processes.)
 *
 * Closing works like a real terminal hanging up: SIGHUP goes to the shell and to the
 * foreground job. After a grace period, SIGKILL goes to what is left of
 *  - the shell itself, and
 *  - the foreground job's processes whose stdout or stderr was the terminal.
 *
 * Everything else is left alone, because it outlives a real terminal too: background jobs
 * (`nohup x &`, `disown`), other sessions (`setsid`, a tmux server), and a foreground
 * `nohup x`, which points stdout and stderr away from the terminal.
 *
 * Pids can be reused, so a process is only killed while its start time still matches the
 * one seen at close. No Electron import and injected I/O, so plain Node can test it.
 */

export interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  /** Foreground process group of the process's terminal; <= 0 without one. */
  tpgid: number;
  startedAtMs: number;
}

/** The part of node-pty's IPty used here. */
export interface EndablePty {
  readonly pid: number;
  kill(): void;
  onExit(listener: () => void): unknown;
}

export interface PtyReaperDeps {
  /** Every process on the host. May reject; must settle in bounded time. */
  listProcesses(): Promise<ProcessRow[]>;
  /** Those of `pids` whose stdout or stderr is a terminal. May reject; must settle too. */
  writingToTerminal(pids: number[]): Promise<ReadonlySet<number>>;
  /** Like `process.kill` (negative pid = group, 0 = probe); false when it was not delivered. */
  signal(pid: number, signal: NodeJS.Signals | 0): boolean;
  delay(ms: number): Promise<void>;
}

/** Time a closed terminal's processes get to exit by themselves. */
export const PTY_CLOSE_GRACE_MS = 5_000;
const DRAIN_POLL_MS = 25;
/** After SIGKILL on quit: node-pty reports a shell's exit within about 200 ms. */
const DRAIN_REPORT_MS = 500;
/** `ps` start times are whole seconds and can shift by one when the clock is adjusted. */
const START_TOLERANCE_MS = 2_000;

interface Ended {
  pid: number;
  startedAtMs: number | null;
  /** Reported by node-pty, which also reaps the shell (and reports that up to 200 ms late). */
  exited: boolean;
  /** Already missing from the process list at close. */
  gone: boolean;
  hungUp: boolean;
  /** Foreground process group at close, or 0. */
  foreground: number;
  /** Members of that group, other than the shell, to kill if they stay. */
  jobs: ProcessRow[];
  /** Its other members: not writing to the terminal, so never killed. */
  spared: ReadonlySet<number>;
}

export class PtyReaper {
  private readonly tracked = new Set<Ended>();

  constructor(private readonly deps: PtyReaperDeps) {}

  /** Hang up these terminals and follow their processes until they are gone. */
  end(ptys: readonly EndablePty[]): void {
    if (ptys.length === 0) return;
    const batch = ptys.map((pty) => {
      const entry: Ended = {
        pid: pty.pid,
        startedAtMs: null,
        exited: false,
        gone: false,
        hungUp: false,
        foreground: 0,
        jobs: [],
        spared: new Set(),
      };
      pty.onExit(() => {
        entry.exited = true;
      });
      this.tracked.add(entry);
      return { pty, entry };
    });
    void this.hangUp(batch);
    void this.deps
      .delay(PTY_CLOSE_GRACE_MS)
      .then(() => this.killSurvivors(batch.map(({ entry }) => entry)));
  }

  /** True while a closed terminal still has a process, or an exit report, to wait for. */
  busy(): boolean {
    return [...this.tracked].some((entry) => this.isPending(entry));
  }

  /**
   * Quit: wait at most `graceMs` for the closed terminals, then kill what is left.
   *
   * It also waits for node-pty to report every shell's exit. Each shell has a native thread
   * doing that: a report during Electron's shutdown aborts the app, and a shell that never
   * exits keeps the app from exiting.
   */
  async drain(graceMs: number): Promise<void> {
    const entries = [...this.tracked];
    await this.waitWhile(() => entries.some((entry) => this.isPending(entry)), graceMs);
    await this.killSurvivors(entries);
    await this.waitWhile(() => entries.some((entry) => !entry.exited), DRAIN_REPORT_MS);
  }

  private async waitWhile(condition: () => boolean, maxMs: number): Promise<void> {
    for (let waited = 0; waited < maxMs && condition(); waited += DRAIN_POLL_MS) {
      await this.deps.delay(DRAIN_POLL_MS);
    }
  }

  private isPending(entry: Ended): boolean {
    return !entry.hungUp || !entry.exited || this.hasJobs(entry);
  }

  private hasJobs(entry: Ended): boolean {
    return entry.jobs.some((job) => this.deps.signal(job.pid, 0));
  }

  private async hangUp(batch: { pty: EndablePty; entry: Ended }[]): Promise<void> {
    // Look before the signal: once the shell exits, the kernel forgets the foreground job.
    const rows = await this.listProcesses();
    const members = new Map<Ended, ProcessRow[]>();
    for (const { entry } of batch) {
      if (!rows) continue;
      const shell = rows.find((row) => row.pid === entry.pid);
      if (!shell) {
        entry.gone = true;
        continue;
      }
      entry.startedAtMs = shell.startedAtMs;
      if (shell.tpgid <= 1) continue;
      entry.foreground = shell.tpgid;
      members.set(
        entry,
        rows.filter((row) => row.pgid === shell.tpgid && row.pid !== entry.pid),
      );
    }
    const pids = [...members.values()].flat().map((row) => row.pid);
    const writers = pids.length > 0 ? await this.writingToTerminal(pids) : new Set<number>();
    for (const { pty, entry } of batch) {
      const group = members.get(entry) ?? [];
      entry.jobs = group.filter((row) => writers.has(row.pid));
      entry.spared = new Set(group.filter((row) => !writers.has(row.pid)).map((row) => row.pid));
      // `sh -c "tool; …"` has no job control: the shell is then in the group signalled below.
      const shellInGroup = group.length > 0 && entry.foreground === entry.pid;
      if (!entry.exited && !entry.gone && !shellInGroup) {
        try {
          pty.kill();
        } catch {
          /* already dead */
        }
      }
      if (group.length > 0) this.deps.signal(-entry.foreground, "SIGHUP");
      entry.hungUp = true;
    }
  }

  private async killSurvivors(entries: Ended[]): Promise<void> {
    const shellAlive = (entry: Ended) =>
      !entry.exited && !entry.gone && this.deps.signal(entry.pid, 0);
    const left = entries.filter(
      (entry) => this.tracked.delete(entry) && (shellAlive(entry) || this.hasJobs(entry)),
    );
    if (left.length === 0) return;
    const rows = await this.listProcesses();
    for (const entry of left) {
      const doomed = new Set<number>();
      if (shellAlive(entry) && isSameProcess(rows, entry.pid, entry.startedAtMs)) {
        doomed.add(entry.pid);
      }
      // Without a process list the jobs cannot be told from reused pids, so they stay.
      for (const job of entry.jobs) {
        if (rows && isSameProcess(rows, job.pid, job.startedAtMs)) doomed.add(job.pid);
      }
      if (rows) addDescendants(doomed, rows, entry);
      for (const pid of doomed) this.deps.signal(pid, "SIGKILL");
    }
  }

  private async listProcesses(): Promise<ProcessRow[] | null> {
    try {
      const rows = await this.deps.listProcesses();
      return rows.length > 0 ? rows : null;
    } catch {
      return null;
    }
  }

  private async writingToTerminal(pids: number[]): Promise<ReadonlySet<number>> {
    try {
      return await this.deps.writingToTerminal(pids);
    } catch {
      return new Set();
    }
  }
}

/** With no list or no start time to compare, only node-pty's word is left (see `exited`). */
function isSameProcess(
  rows: ProcessRow[] | null,
  pid: number,
  startedAtMs: number | null,
): boolean {
  if (!rows || startedAtMs === null) return true;
  const row = rows.find((r) => r.pid === pid);
  return !!row && Math.abs(row.startedAtMs - startedAtMs) <= START_TOLERANCE_MS;
}

/** Add what the doomed processes started in the foreground job after the close. */
function addDescendants(doomed: Set<number>, rows: ProcessRow[], entry: Ended): void {
  const added = rows.filter((row) => row.pgid === entry.foreground && !entry.spared.has(row.pid));
  for (let size = -1; size !== doomed.size; ) {
    size = doomed.size;
    for (const row of added) if (doomed.has(row.ppid)) doomed.add(row.pid);
  }
}
