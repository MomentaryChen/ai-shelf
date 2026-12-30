import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PTY_CLOSE_GRACE_MS, PtyReaper, type ProcessRow } from "./pty-reaper.js";

const SHELL = 100;
const JOB = 200;

/** One line of the fake host's log. */
const sent = (signal: string, pid: number, at: number) => [signal, pid, at].join(" ");

/** A host with a fake clock: processes die from SIGHUP unless listed in `ignoresHup`. */
class FakeHost {
  now = 0;
  readonly log: string[] = [];
  rows = new Map<number, ProcessRow>();
  ignoresHup = new Set<number>();
  terminal = new Set<number>();
  /** How late node-pty reports a shell's exit. */
  reportDelayMs = 0;
  /** Overrides listProcesses, e.g. to fail or stay pending. */
  list: (() => Promise<ProcessRow[]>) | null = null;
  private timers: { at: number; run: () => void }[] = [];
  private exits = new Map<number, () => void>();

  readonly reaper = new PtyReaper({
    listProcesses: () => {
      if (this.list) return this.list();
      return Promise.resolve([...this.rows.values()]);
    },
    writingToTerminal: (pids) => Promise.resolve(new Set(pids.filter((p) => this.terminal.has(p)))),
    signal: (pid, signal) => {
      const hit = [...this.rows.values()].filter((r) =>
        pid < 0 ? r.pgid === -pid : r.pid === pid,
      );
      if (signal === 0) return hit.length > 0;
      this.log.push(sent(signal, pid, this.now));
      for (const row of hit) this.deliver(row.pid, signal);
      return hit.length > 0;
    },
    delay: (ms) => new Promise((run) => this.timers.push({ at: this.now + ms, run })),
  });

  add(pid: number, ppid: number, pgid: number, tpgid: number, startedAtMs = 0): void {
    this.rows.set(pid, { pid, ppid, pgid, tpgid, startedAtMs });
  }

  exit(pid: number): void {
    this.rows.delete(pid);
    const report = this.exits.get(pid);
    if (!report) return;
    if (this.reportDelayMs === 0) report();
    else this.timers.push({ at: this.now + this.reportDelayMs, run: report });
  }

  private deliver(pid: number, signal: string): void {
    if (signal === "SIGHUP" && this.ignoresHup.has(pid)) return;
    this.exit(pid);
  }

  pty(pid: number) {
    return {
      pid,
      kill: () => {
        this.log.push(sent("hup-shell", pid, this.now));
        this.deliver(pid, "SIGHUP");
      },
      onExit: (cb: () => void) => this.exits.set(pid, cb),
    };
  }

  async settle(): Promise<void> {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }

  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await this.settle();
      const next = this.timers
        .filter((t) => t.at <= end)
        .sort((a, b) => a.at - b.at)
        .at(0);
      if (!next) break;
      this.timers.splice(this.timers.indexOf(next), 1);
      this.now = next.at;
      next.run();
    }
    this.now = end;
  }

  kills(): string[] {
    return this.log.filter((l) => l.startsWith("SIGKILL"));
  }

  /** An interactive shell running one foreground job in its own group. */
  shellWithJob(): void {
    this.add(SHELL, 1, SHELL, JOB);
    this.add(JOB, SHELL, JOB, JOB);
    this.terminal.add(JOB);
  }
}

describe("PtyReaper", () => {
  it("hangs up an idle shell and never kills it when it exits", async () => {
    const h = new FakeHost();
    h.add(SHELL, 1, SHELL, SHELL);
    h.reaper.end([h.pty(SHELL)]);
    assert.equal(h.reaper.busy(), true);
    await h.settle();
    assert.equal(h.reaper.busy(), false);
    await h.advance(PTY_CLOSE_GRACE_MS * 2);
    assert.deepEqual(h.log, [sent("hup-shell", SHELL, 0)]);
  });

  it("kills a shell that ignores SIGHUP, but only after the grace period", async () => {
    const h = new FakeHost();
    h.add(SHELL, 1, SHELL, SHELL);
    h.ignoresHup.add(SHELL);
    h.reaper.end([h.pty(SHELL)]);
    await h.advance(PTY_CLOSE_GRACE_MS - 1);
    assert.deepEqual(h.kills(), []);
    assert.equal(h.reaper.busy(), true);
    await h.advance(1);
    assert.deepEqual(h.kills(), [sent("SIGKILL", SHELL, PTY_CLOSE_GRACE_MS)]);
    assert.equal(h.reaper.busy(), false);
  });

  it("kills a foreground job that outlives its shell, with what it started since", async () => {
    const h = new FakeHost();
    h.shellWithJob();
    h.ignoresHup.add(JOB);
    h.reaper.end([h.pty(SHELL)]);
    await h.settle();
    assert.deepEqual(h.log, [sent("hup-shell", SHELL, 0), sent("SIGHUP", -JOB, 0)]);
    assert.equal(h.reaper.busy(), true);
    h.add(201, JOB, JOB, -1, 4_000);
    h.add(202, 201, JOB, -1, 4_000);
    h.add(203, 202, 203, -1, 4_000); // own group: detached
    await h.advance(PTY_CLOSE_GRACE_MS);
    assert.deepEqual([...h.rows.keys()], [203]);
  });

  it("signals a shell that shares its group with the tool only once", async () => {
    const h = new FakeHost();
    h.add(SHELL, 1, SHELL, SHELL);
    h.add(JOB, SHELL, SHELL, SHELL);
    h.terminal.add(JOB);
    h.reaper.end([h.pty(SHELL)]);
    await h.settle();
    assert.deepEqual(h.log, [sent("SIGHUP", -SHELL, 0)]);
    assert.equal(h.rows.size, 0);
  });

  it("spares background jobs, other sessions and a foreground nohup", async () => {
    const h = new FakeHost();
    h.shellWithJob();
    h.terminal.delete(JOB); // nohup: stdout and stderr are not the terminal
    h.add(210, JOB, JOB, JOB);
    h.add(300, SHELL, 300, JOB); // nohup x &
    h.add(400, 1, 400, -1); // setsid x
    h.terminal.add(300);
    for (const pid of [SHELL, JOB, 210, 300, 400]) h.ignoresHup.add(pid);
    h.reaper.end([h.pty(SHELL)]);
    await h.advance(PTY_CLOSE_GRACE_MS);
    assert.deepEqual(h.kills(), [sent("SIGKILL", SHELL, PTY_CLOSE_GRACE_MS)]);
    assert.deepEqual([...h.rows.keys()], [JOB, 210, 300, 400]);
  });

  it("does not kill a process that reused a pid", async () => {
    const h = new FakeHost();
    h.shellWithJob();
    h.ignoresHup.add(JOB).add(SHELL);
    h.reaper.end([h.pty(SHELL)]);
    await h.settle();
    h.add(JOB, 1, JOB, -1, 3_000);
    h.exit(SHELL);
    h.add(SHELL, 1, SHELL, -1, 3_000);
    await h.advance(PTY_CLOSE_GRACE_MS);
    assert.deepEqual(h.kills(), []);
  });

  it("signals nothing when the shell is gone but not reported yet", async () => {
    const h = new FakeHost();
    h.add(1, 0, 1, -1);
    h.reaper.end([h.pty(SHELL)]);
    await h.advance(PTY_CLOSE_GRACE_MS);
    assert.deepEqual(h.log, []);
  });

  it("still ends the shell when processes cannot be listed", async () => {
    const h = new FakeHost();
    h.shellWithJob();
    h.ignoresHup.add(JOB).add(SHELL);
    h.list = () => Promise.reject(new Error("no ps"));
    h.reaper.end([h.pty(SHELL)]);
    await h.advance(PTY_CLOSE_GRACE_MS);
    assert.deepEqual(h.log, [
      sent("hup-shell", SHELL, 0),
      sent("SIGKILL", SHELL, PTY_CLOSE_GRACE_MS),
    ]);
  });

  it("drain returns as soon as everything exited", async () => {
    const h = new FakeHost();
    h.shellWithJob();
    h.ignoresHup.add(JOB);
    h.reaper.end([h.pty(SHELL)]);
    let doneAt: number | null = null;
    void h.reaper.drain(1_000).then(() => (doneAt = h.now));
    await h.advance(100);
    assert.equal(doneAt, null);
    h.exit(JOB);
    await h.advance(50);
    assert.equal(doneAt, 125);
    assert.deepEqual(h.kills(), []);
  });

  it("drain kills what is left at its limit, also terminals closed before the quit", async () => {
    const h = new FakeHost();
    h.shellWithJob();
    h.add(500, 1, 500, 500);
    h.ignoresHup.add(JOB).add(500);
    h.reaper.end([h.pty(SHELL)]);
    await h.advance(2_000);
    h.reaper.end([h.pty(500)]);
    let doneAt: number | null = null;
    void h.reaper.drain(1_000).then(() => (doneAt = h.now));
    await h.advance(1_000);
    assert.equal(doneAt, 3_000);
    assert.deepEqual(h.kills(), [sent("SIGKILL", JOB, 3000), sent("SIGKILL", 500, 3000)]);
    assert.equal(h.reaper.busy(), false);
    await h.advance(PTY_CLOSE_GRACE_MS * 2);
    assert.equal(h.kills().length, 2);
  });

  it("drain waits until node-pty has reported every exit", async () => {
    const h = new FakeHost();
    h.shellWithJob();
    h.add(500, 1, 500, 500);
    h.ignoresHup.add(500);
    h.reportDelayMs = 200;
    h.reaper.end([h.pty(SHELL), h.pty(500)]);
    let doneAt: number | null = null;
    void h.reaper.drain(1_000).then(() => (doneAt = h.now));
    await h.advance(3_000);
    assert.deepEqual(h.kills(), [sent("SIGKILL", 500, 1_000)]);
    assert.equal(doneAt, 1_200);
  });

  it("drain gives up on a shell that cannot be killed", async () => {
    const h = new FakeHost();
    h.add(SHELL, 1, SHELL, SHELL);
    h.reportDelayMs = 1e9;
    h.reaper.end([h.pty(SHELL)]);
    let doneAt: number | null = null;
    void h.reaper.drain(1_000).then(() => (doneAt = h.now));
    await h.advance(3_000);
    assert.equal(doneAt, 1_500);
    assert.equal(h.reaper.busy(), false);
  });

  it("drain waits for a hang-up that has not been sent yet", async () => {
    const h = new FakeHost();
    h.add(SHELL, 1, SHELL, SHELL);
    let answer: (rows: ProcessRow[]) => void = () => undefined;
    h.list = () => new Promise((resolve) => (answer = resolve));
    h.reaper.end([h.pty(SHELL)]);
    let done = false;
    void h.reaper.drain(1_000).then(() => (done = true));
    await h.advance(50);
    assert.equal(done, false);
    answer([...h.rows.values()]);
    await h.advance(50);
    assert.equal(done, true);
    assert.deepEqual(h.log, [sent("hup-shell", SHELL, 50)]);
  });
});
