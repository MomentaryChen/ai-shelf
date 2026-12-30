import { basename } from "node:path";
import { platform } from "node:os";
import { run } from "../utils/exec.js";
import {
  isProtectedPid,
  matchesKillTarget,
  type PortKillRequest,
  type PortKillResult,
} from "../shared/port-listeners.js";
import {
  findProcess,
  type HostProcess,
  type ProcessKillRequest,
} from "../shared/host-processes.js";
import { isProtectedProcessName } from "../shared/process-guard.js";
import { listHostProcesses } from "./host-processes-list.js";
import { listAllListeners, listOneWslDistro } from "./ports-list.js";
import { listRunningWslDistros, runWsl } from "./wsl-exec.js";

const TERM_WAIT_MS = 2_000;

/** Main-process rule for host processes; the renderer only mirrors it as `canKill`. */
export function canStopHostProcess(pid: number, name: string): boolean {
  return (
    !isProtectedPid(pid, {
      selfPid: process.pid,
      parentPid: process.ppid || 0,
      platform: platform(),
    }) && !isProtectedProcessName(name, basename(process.execPath))
  );
}

type SignalOutcome = "sent" | "gone" | "denied" | "failed";

function signal(pid: number, sig: NodeJS.Signals | 0): SignalOutcome {
  try {
    process.kill(pid, sig);
    return "sent";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return "gone";
    return code === "EPERM" ? "denied" : "failed";
  }
}

async function waitUntilGone(pid: number): Promise<boolean> {
  const deadline = Date.now() + TERM_WAIT_MS;
  while (Date.now() < deadline) {
    if (signal(pid, 0) === "gone") return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return signal(pid, 0) === "gone";
}

const DENIED: PortKillResult = { ok: false, code: "denied", error: "Access denied." };
const CHANGED: PortKillResult = { ok: false, code: "changed", error: "The process has changed." };
const PROTECTED: PortKillResult = { ok: false, code: "protected", error: "Protected process." };
const STILL_RUNNING: PortKillResult = {
  ok: false,
  code: "still-running",
  error: "The process did not exit.",
};

async function stopHostPid(
  pid: number,
  opts: { force: boolean; tree: boolean },
): Promise<PortKillResult> {
  if (platform() === "win32") {
    // Console programs ignore a polite taskkill, so /F is the only form that works.
    const result = await run(
      "taskkill.exe",
      ["/PID", String(pid), ...(opts.tree ? ["/T"] : []), "/F"],
      10_000,
    );
    // taskkill output is localized: ask the OS whether the pid is gone instead of reading it.
    if (result.ok || (await waitUntilGone(pid))) return { ok: true };
    return signal(pid, 0) === "denied"
      ? DENIED
      : { ok: false, code: "failed", error: result.stderr || result.stdout };
  }
  const sent = signal(pid, opts.force ? "SIGKILL" : "SIGTERM");
  if (sent === "gone") return { ok: true };
  if (sent === "denied") return DENIED;
  if (sent === "failed") return { ok: false, code: "failed", error: "kill failed" };
  return (await waitUntilGone(pid)) ? { ok: true } : STILL_RUNNING;
}

/** exit 3: no permission or already gone; exit 4: still alive after ~2 s. */
const WSL_STOP_SCRIPT =
  'kill "-$1" "$2" || exit 3; i=0; while [ "$i" -lt 10 ]; do kill -0 "$2" 2>/dev/null || exit 0; sleep 0.2; i=$((i+1)); done; exit 4';

/** The pid belongs to the distro, so it is signalled there. taskkill would hit an unrelated process. */
async function stopInWsl(distro: string, target: PortKillRequest): Promise<PortKillResult> {
  const running = await listRunningWslDistros();
  if (!running.includes(distro)) return CHANGED;
  if (!matchesKillTarget((await listOneWslDistro(distro)).rows, target)) return CHANGED;
  if (isProtectedProcessName(target.processName)) return PROTECTED;
  const result = await runWsl(
    [
      "-d",
      distro,
      "--exec",
      "sh",
      "-c",
      WSL_STOP_SCRIPT,
      "sh",
      target.force ? "KILL" : "TERM",
      String(target.pid),
    ],
    { encoding: "utf8" },
  );
  if (result.ok) return { ok: true };
  // The process may have exited by itself, or be a zombie that no longer holds the port.
  const after = await listOneWslDistro(distro);
  if (after.ok && !matchesKillTarget(after.rows, target)) return { ok: true };
  if (result.code === "4") return STILL_RUNNING;
  if (result.code === "3") return DENIED;
  return { ok: false, code: "failed", error: result.error };
}

export async function stopPortOwner(target: PortKillRequest): Promise<PortKillResult> {
  if (target.wslDistro) return stopInWsl(target.wslDistro, target);
  if (!matchesKillTarget(await listAllListeners(), target)) return CHANGED;
  if (!canStopHostProcess(target.pid, target.processName)) return PROTECTED;
  return stopHostPid(target.pid, { force: target.force, tree: true });
}

export async function stopHostProcess(
  target: ProcessKillRequest,
  force: boolean,
): Promise<PortKillResult> {
  const current: HostProcess | undefined = findProcess(await listHostProcesses(), target);
  if (!current) return CHANGED;
  if (!canStopHostProcess(current.pid, current.name)) return PROTECTED;
  return stopHostPid(current.pid, { force, tree: false });
}
