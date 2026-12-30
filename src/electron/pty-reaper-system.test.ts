import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, it } from "node:test";
import { parseLsofTerminalPids, parsePsRows, systemPtyReaperDeps } from "./pty-reaper-system.js";

describe("pty reaper process list", () => {
  it("reads ps rows, with and without a foreground group", () => {
    const rows = parsePsRows(
      [
        "    1     0     1    -1 Wed Dec 30 12:03:32 2026",
        "  612   610   612   700 Sat Jan  2 09:00:01 2027    ",
        "garbage",
        "",
      ].join("\n"),
    );
    assert.deepEqual(rows, [
      { pid: 1, ppid: 0, pgid: 1, tpgid: -1, startedAtMs: Date.parse("2026-12-30T12:03:32") },
      {
        pid: 612,
        ppid: 610,
        pgid: 612,
        tpgid: 700,
        startedAtMs: Date.parse("2027-01-02T09:00:01"),
      },
    ]);
  });

  it("finds the pids lsof shows with a terminal", () => {
    const out =
      "p10\nf1\nn/dev/ttys003\nf2\nn/dev/null\np11\nf1\nn/tmp/tty.log\np12\nf2\nn/dev/pts/4\n";
    assert.deepEqual([...parseLsofTerminalPids(out)], [10, 12]);
  });

  it("lists a real child and signals it", { skip: process.platform === "win32" }, async () => {
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    const exited = once(child, "exit");
    const pid = child.pid ?? 0;
    try {
      const row = (await systemPtyReaperDeps.listProcesses()).find((r) => r.pid === pid);
      assert.equal(row?.ppid, process.pid);
      assert.ok(Math.abs(row.startedAtMs - Date.now()) < 60_000);
      assert.equal((await systemPtyReaperDeps.writingToTerminal([pid])).size, 0);
      assert.equal(systemPtyReaperDeps.signal(pid, 0), true);
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    assert.equal(systemPtyReaperDeps.signal(pid, 0), false);
  });
});
