/** What the title bar says about connected remote devices. No DOM, no Electron. */

export interface RemoteIndicatorDevice {
  id: string;
  name: string;
}

export interface RemoteIndicatorView {
  /** Never below `devices.length`, and never 0. */
  count: number;
  devices: RemoteIndicatorDevice[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Null when there is nothing to show. It goes by connections alone, not by
 * the `enabled` flag: a device that is connected is shown whatever else the
 * state says, and one the count knows of but the list does not still counts.
 * Takes `unknown` because the state arrives over IPC.
 */
export function remoteIndicatorView(state: unknown): RemoteIndicatorView | null {
  if (!isRecord(state)) return null;
  const devices: RemoteIndicatorDevice[] = [];
  const seen = new Set<string>();
  for (const row of Array.isArray(state.devices) ? (state.devices as unknown[]) : []) {
    if (!isRecord(row) || row.connected !== true) continue;
    if (typeof row.id !== "string" || seen.has(row.id)) continue;
    seen.add(row.id);
    devices.push({ id: row.id, name: typeof row.name === "string" ? row.name.trim() : "" });
  }
  const reported =
    typeof state.connectedCount === "number" && Number.isFinite(state.connectedCount)
      ? Math.floor(state.connectedCount)
      : 0;
  const count = Math.max(devices.length, reported);
  return count > 0 ? { count, devices } : null;
}
