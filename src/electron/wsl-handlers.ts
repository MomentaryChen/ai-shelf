import { spawn } from "node:child_process";
import { ipcMain } from "electron";
import { platform } from "node:os";
import {
  classifyWslListError,
  countDistroPanes,
  decodeWslListOutput,
  isValidWslDistroName,
  parseWslListVerbose,
  type WslDistroStatus,
} from "../shared/wsl-paths.js";
import { listRunningWslDistros, runWsl } from "./wsl-exec.js";

type WslErrorCode = "unsupported" | "missing" | "failed" | "invalid";
type WslFailure = { ok: false; error: string; code: WslErrorCode };

export type WslHandlerDeps = {
  /** Shell tags of the running panes: `wsl:<distro>` or `wsl.exe` for the default distro. */
  openPaneShells: () => string[];
};

const UNSUPPORTED: WslFailure = {
  ok: false,
  error: "WSL is only available on Windows.",
  code: "unsupported",
};

async function listDistros(
  deps: WslHandlerDeps,
): Promise<
  | { ok: true; distros: WslDistroStatus[]; platformSupported: true }
  | (WslFailure & { platformSupported: boolean })
> {
  if (platform() !== "win32") return { ...UNSUPPORTED, platformSupported: false };
  const [raw, running] = await Promise.all([
    runWsl(["-l", "-v"], { encoding: "buffer" }),
    listRunningWslDistros(),
  ]);
  if (!raw.ok) {
    const reason = classifyWslListError({
      code: raw.code,
      output: `${raw.error}\n${raw.stdout ?? ""}`,
    });
    if (reason === "no-distros") return { ok: true, distros: [], platformSupported: true };
    return { ok: false, error: raw.error, code: reason, platformSupported: true };
  }
  const shells = deps.openPaneShells();
  const distros = parseWslListVerbose(decodeWslListOutput(raw.stdout)).map((distro) => ({
    ...distro,
    running: running.includes(distro.name),
    openPanes: countDistroPanes(shells, distro),
  }));
  return { ok: true, distros, platformSupported: true };
}

/** Accept only the name of a distro that is running right now, so no call starts one. */
async function requireRunning(distro: unknown): Promise<{ ok: true; name: string } | WslFailure> {
  if (platform() !== "win32") return UNSUPPORTED;
  if (typeof distro !== "string" || !isValidWslDistroName(distro)) {
    return { ok: false, error: "Invalid distro name.", code: "invalid" };
  }
  if (!(await listRunningWslDistros()).includes(distro)) {
    return { ok: false, error: `${distro} is not running.`, code: "failed" };
  }
  return { ok: true, name: distro };
}

async function distroIp(
  distro: unknown,
): Promise<{ ok: true; ip: string; distro: string } | WslFailure> {
  const target = await requireRunning(distro);
  if (!target.ok) return target;
  const result = await runWsl(["-d", target.name, "--exec", "hostname", "-I"], {
    encoding: "utf8",
  });
  if (!result.ok) {
    return {
      ok: false,
      error: result.error,
      code: result.code === "ENOENT" ? "missing" : "failed",
    };
  }
  const ip = String(result.stdout)
    .trim()
    .split(/\s+/u)
    .find((part) => part.length > 0);
  if (!ip) return { ok: false, error: "No IP address reported.", code: "failed" };
  return { ok: true, ip, distro: target.name };
}

async function terminateDistro(distro: unknown): Promise<{ ok: true } | WslFailure> {
  const target = await requireRunning(distro);
  if (!target.ok) return target;
  const result = await runWsl(["--terminate", target.name], { encoding: "buffer" });
  return result.ok ? { ok: true } : { ok: false, error: result.error, code: "failed" };
}

function spawnDetached(file: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { detached: true, stdio: "ignore", shell: false });
    child.once("error", () => {
      resolve(false);
    });
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

/** Open the distro's home in Windows Terminal, or in a console window without it. */
async function openShell(distro: unknown): Promise<{ ok: true } | WslFailure> {
  if (platform() !== "win32") return UNSUPPORTED;
  if (typeof distro !== "string" || !isValidWslDistroName(distro)) {
    return { ok: false, error: "Invalid distro name.", code: "invalid" };
  }
  const shell = ["wsl.exe", "-d", distro, "--cd", "~"];
  const opened =
    (await spawnDetached("wt.exe", ["new-tab", "--", ...shell])) ||
    (await spawnDetached("cmd.exe", ["/d", "/c", "start", "", ...shell]));
  return opened
    ? { ok: true }
    : { ok: false, error: "Could not open a terminal window.", code: "failed" };
}

export function registerWslHandlers(deps: WslHandlerDeps): void {
  ipcMain.handle("wsl-list-distros", async () => listDistros(deps));
  ipcMain.handle("wsl-distro-ip", async (_event, distro: unknown) => distroIp(distro));
  ipcMain.handle("wsl-terminate", async (_event, distro: unknown) => terminateDistro(distro));
  ipcMain.handle("wsl-open-shell", async (_event, distro: unknown) => openShell(distro));
}
