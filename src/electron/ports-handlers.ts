import { ipcMain } from "electron";
import { analyzeHostEnv, collectHostResources } from "./host-env-snapshot.js";
import { listHostProcesses } from "./host-processes-list.js";
import { listAllListeners, listWslListeners } from "./ports-list.js";
import { canStopHostProcess, stopHostProcess, stopPortOwner } from "./process-stop.js";
import {
  isEphemeralUdp,
  parsePortKillRequest,
  type PortListenerRow,
} from "../shared/port-listeners.js";
import { parseProcessKillRequest, type HostProcessRow } from "../shared/host-processes.js";
import { isProtectedProcessName } from "../shared/process-guard.js";

/** Each scan runs a process in every running distro, so background polls reuse the last one. */
const WSL_SCAN_TTL_MS = 15_000;

type WslScan = Awaited<ReturnType<typeof listWslListeners>>;
let wslScan: { at: number; result: WslScan } | null = null;

async function scanWsl(fresh: boolean): Promise<WslScan> {
  if (!fresh && wslScan && Date.now() - wslScan.at < WSL_SCAN_TTL_MS) return wslScan.result;
  // A failing WSL scan never fails the host list.
  const result = await listWslListeners().catch(() => ({ listeners: [], distros: [] }));
  wslScan = { at: Date.now(), result };
  return result;
}

function parseLocale(locale: unknown): "en" | "zh" {
  return locale === "zh" ? "zh" : "en";
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const INVALID = { ok: false as const, code: "invalid" as const, error: "Invalid request" };

export function registerPortsHandlers(): void {
  ipcMain.handle("ports-list", async (_event, fresh: unknown) => {
    try {
      const [hostRows, wsl] = await Promise.all([listAllListeners(), scanWsl(fresh === true)]);
      const listeners: PortListenerRow[] = [
        ...hostRows
          .filter((row) => !isEphemeralUdp(row))
          .map((row) => ({ ...row, canKill: canStopHostProcess(row.pid, row.processName) })),
        ...wsl.listeners.map((row) => ({
          ...row,
          canKill: row.pid > 1 && !isProtectedProcessName(row.processName),
        })),
      ];
      return { ok: true as const, listeners, wslDistros: wsl.distros };
    } catch (err) {
      return { ok: false as const, error: errorText(err) };
    }
  });

  ipcMain.handle("ports-kill", async (_event, request: unknown) => {
    const target = parsePortKillRequest(request);
    if (!target) return INVALID;
    try {
      return await stopPortOwner(target);
    } catch (err) {
      return { ok: false as const, code: "failed" as const, error: errorText(err) };
    } finally {
      wslScan = null;
    }
  });

  ipcMain.handle("host-processes", async () => {
    try {
      const processes: HostProcessRow[] = (await listHostProcesses()).map((row) => ({
        ...row,
        canKill: row.startedAt != null && canStopHostProcess(row.pid, row.name),
      }));
      return { ok: true as const, processes };
    } catch (err) {
      return { ok: false as const, error: errorText(err) };
    }
  });

  ipcMain.handle("host-process-kill", async (_event, request: unknown, force: unknown) => {
    const target = parseProcessKillRequest(request);
    if (!target) return INVALID;
    try {
      return await stopHostProcess(target, force === true);
    } catch (err) {
      return { ok: false as const, code: "failed" as const, error: errorText(err) };
    }
  });

  ipcMain.handle("ports-analyze-env", async (_event, locale: unknown) => {
    return analyzeHostEnv(parseLocale(locale));
  });

  ipcMain.handle("ports-host-stats", async () => {
    try {
      return { ok: true as const, stats: await collectHostResources() };
    } catch (err) {
      return { ok: false as const, error: errorText(err) };
    }
  });
}
