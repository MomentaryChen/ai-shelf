/** Which host processes the System / Ports tools refuse to stop. Enforced in the main process. */

const PROTECTED_NAMES = new Set([
  // Windows
  "system",
  "system idle process",
  "idle",
  "registry",
  "secure system",
  "memory compression",
  "svchost",
  "lsass",
  "lsaiso",
  "csrss",
  "wininit",
  "winlogon",
  "services",
  "smss",
  "dwm",
  "explorer",
  "fontdrvhost",
  "sihost",
  "spoolsv",
  "msmpeng",
  "wudfhost",
  // WSL / Docker plumbing: stopping these breaks every distro or container, not one server
  "wslrelay",
  "wslhost",
  "wslservice",
  "wsl",
  "vmcompute",
  "vmms",
  "vmwp",
  "com.docker.backend",
  // Linux / macOS
  "systemd",
  "init",
  "launchd",
  "kernel_task",
  "windowserver",
  "loginwindow",
  "dockerd",
  "containerd",
]);

export function normalizeProcessName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\.exe$/u, "");
}

/** `selfName` is AI Shelf's own executable; its helper processes share that name. */
export function isProtectedProcessName(name: string, selfName = ""): boolean {
  const n = normalizeProcessName(name);
  if (!n) return true;
  if (n.startsWith("vmmem") || n.startsWith("systemd-")) return true;
  if (selfName && n === normalizeProcessName(selfName)) return true;
  return PROTECTED_NAMES.has(n);
}
