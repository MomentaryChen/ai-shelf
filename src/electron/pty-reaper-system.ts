import { readlink } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { run } from "../utils/exec.js";
import type { ProcessRow, PtyReaperDeps } from "./pty-reaper.js";

/** Both tools take milliseconds; this only keeps a stuck one from holding up a close. */
const TOOL_TIMEOUT_MS = 1_000;

/** Rows of `ps -axo pid=,ppid=,pgid=,tpgid=,lstart=` in the C locale. */
export function parsePsRows(stdout: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S.*?)\s*$/u.exec(line);
    const startedAtMs = Date.parse(m?.[5] ?? "");
    if (!m || Number.isNaN(startedAtMs)) continue;
    rows.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      tpgid: Number(m[4]),
      startedAtMs,
    });
  }
  return rows;
}

/** macOS terminals are `/dev/ttys012`, Linux ones `/dev/pts/12`. */
function isTerminalPath(path: string): boolean {
  return /^\/dev\/(?:tty|pts\/)/u.test(path);
}

/** Pids with a terminal among the files of `lsof -Fn` output (`p<pid>`, then `n<name>` lines). */
export function parseLsofTerminalPids(stdout: string): Set<number> {
  const pids = new Set<number>();
  let pid = 0;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && isTerminalPath(line.slice(1))) pids.add(pid);
  }
  return pids;
}

export async function lsofTerminalPids(pids: number[]): Promise<Set<number>> {
  // Exit code 1 only means that some pid had nothing to list.
  const { stdout } = await run(
    "lsof",
    ["-w", "-n", "-P", "-a", "-p", pids.join(","), "-d", "1,2", "-Fn"],
    TOOL_TIMEOUT_MS,
  );
  return parseLsofTerminalPids(stdout);
}

export async function procfsTerminalPids(pids: number[]): Promise<Set<number>> {
  const found = new Set<number>();
  await Promise.all(
    pids.flatMap((pid) =>
      [1, 2].map(async (fd) => {
        const target = await readlink(`/proc/${String(pid)}/fd/${String(fd)}`).catch(() => "");
        if (isTerminalPath(target)) found.add(pid);
      }),
    ),
  );
  return found;
}

export const systemPtyReaperDeps: PtyReaperDeps = {
  async listProcesses() {
    const { stdout } = await run(
      "ps",
      ["-axo", "pid=,ppid=,pgid=,tpgid=,lstart="],
      TOOL_TIMEOUT_MS,
      { env: { ...process.env, LC_ALL: "C" } },
    );
    return parsePsRows(stdout);
  },
  writingToTerminal: process.platform === "darwin" ? lsofTerminalPids : procfsTerminalPids,
  signal(pid, signal) {
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false;
    }
  },
  async delay(ms) {
    await sleep(ms);
  },
};
