/**
 * Where a profile's panes run: this computer (`null`), a WSL distro, or an SSH host.
 * Profiles sync through the cloud, so stored values are untrusted and re-validated here.
 */
import { isValidWslDistroName } from "./pty-shell.js";
import { normalizeRemoteSshConfig, type RemoteSshConfig } from "./ssh-remote.js";

/** WSL profile (Windows only; other platforms open a local shell). Pane folders stay local paths. */
export interface WslTargetConfig {
  kind: "wsl";
  /** Distro name; omitted = WSL default distro. */
  distro?: string;
}

export type ProfileRemoteConfig = RemoteSshConfig | WslTargetConfig;

/** Normalize untrusted input, or `null` when it is absent or any field is invalid. */
export function normalizeProfileRemote(raw: unknown): ProfileRemoteConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.kind !== "wsl") return normalizeRemoteSshConfig(raw);
  if (r.distro === undefined || r.distro === null || r.distro === "") return { kind: "wsl" };
  if (typeof r.distro !== "string") return null;
  const distro = r.distro.trim();
  return isValidWslDistroName(distro) ? { kind: "wsl", distro } : null;
}
