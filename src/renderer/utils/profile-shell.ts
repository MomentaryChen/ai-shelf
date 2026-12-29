import type { ProfileRemoteConfig } from "../types";

/** Shell and distro for a pane: a WSL profile wins over the global shell setting. */
export function resolveProfileShell(
  target: ProfileRemoteConfig | null,
  globalShell: string,
  globalDistro: string,
  platform: string,
): { shell: string; wslDistro: string } {
  // A WSL profile synced to macOS / Linux keeps that machine's own shell.
  if (target?.kind === "wsl" && platform === "win32") {
    return { shell: "wsl", wslDistro: target.distro ?? "" };
  }
  return { shell: globalShell, wslDistro: globalDistro };
}
