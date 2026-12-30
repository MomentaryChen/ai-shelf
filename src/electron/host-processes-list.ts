import { cpus, platform } from "node:os";
import { run } from "../utils/exec.js";
import {
  parsePsProcesses,
  parseWindowsProcesses,
  WINDOWS_PROCESS_SCRIPT,
  type HostProcess,
} from "../shared/host-processes.js";

/** Every process on the host. Takes 1–2 s on Windows, so call it on demand, not on a timer. */
export async function listHostProcesses(): Promise<HostProcess[]> {
  const windows = platform() === "win32";
  const result = windows
    ? await run(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_PROCESS_SCRIPT],
        20_000,
      )
    : await run("ps", ["-axo", "pid=,pcpu=,rss=,lstart=,comm="], 10_000, {
        env: { ...process.env, LC_ALL: "C" },
      });
  const rows = windows
    ? parseWindowsProcesses(result.stdout)
    : parsePsProcesses(result.stdout, cpus().length);
  if (rows.length === 0) throw new Error(result.stderr || "Could not list processes");
  return rows;
}
