import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const TIMEOUT_MS = 3000;
// `status --json` lists every peer, so a large tailnet outgrows the 1 MiB default.
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * `https://<Self.DNSName without trailing dot>` from the JSON printed by
 * `tailscale status --json`; null if absent/invalid or BackendState is not "Running".
 */
export function parseTailscaleBaseUrl(statusJson: string): string | null {
  let status: unknown;
  try {
    status = JSON.parse(statusJson);
  } catch {
    return null;
  }
  if (typeof status !== "object" || status === null) return null;
  const { BackendState, Self } = status as { BackendState?: unknown; Self?: unknown };
  if (BackendState !== "Running") return null;
  if (typeof Self !== "object" || Self === null) return null;
  const dnsName = (Self as { DNSName?: unknown }).DNSName;
  if (typeof dnsName !== "string") return null;

  const host = dnsName.replace(/\.$/, "").toLowerCase();
  if (host.length === 0 || host.length > 253) return null;
  const labels = host.split(".");
  // A MagicDNS name is always qualified (`machine.tailnet.ts.net`).
  if (labels.length < 2 || !labels.every((label) => HOST_LABEL.test(label))) return null;
  return `https://${host}`;
}

async function runExecFile(file: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(file, args, {
    timeout: TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: MAX_OUTPUT_BYTES,
    encoding: "utf8",
  });
  return stdout;
}

function tailscaleCandidates(platform: NodeJS.Platform): string[] {
  if (platform !== "win32") return ["tailscale"];
  // The Windows installer does not always leave the CLI on PATH.
  const programFiles = process.env.ProgramFiles || "C:\\Program Files";
  const installed = join(programFiles, "Tailscale", "tailscale.exe");
  const fixed = "C:\\Program Files\\Tailscale\\tailscale.exe";
  return installed === fixed ? ["tailscale", fixed] : ["tailscale", installed, fixed];
}

/**
 * Runs `tailscale status --json` (execFile, 3 s timeout, windowsHide). Null on
 * any failure, including tailscale not installed.
 */
export async function detectTailscaleBaseUrl(
  run: (file: string, args: string[]) => Promise<string> = runExecFile,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  for (const file of tailscaleCandidates(platform)) {
    let output: string;
    try {
      output = await run(file, ["status", "--json"]);
    } catch (error) {
      // Only a missing binary is worth another path; a CLI that ran and failed
      // (daemon stopped, timeout) would fail the same way again.
      if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") continue;
      return null;
    }
    return parseTailscaleBaseUrl(output);
  }
  return null;
}
