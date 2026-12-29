/**
 * Which terminals remote devices may see. The main process knows PTYs only by
 * session id; labels, profiles and working directories live in the renderer,
 * so each terminal window declares what it has open. Ids only, no Electron
 * imports, so this is unit-testable.
 */
import type {
  RemoteTerminalAgentStatus,
  RemoteTerminalInfo,
} from "../../shared/remote-protocol.js";

/** More than any window can hold (8 panes per profile, a few dozen profiles). */
const MAX_TERMINALS_PER_ORIGIN = 256;
const MAX_TEXT = 300;

const AGENT_STATUSES: ReadonlySet<string> = new Set([
  "idle",
  "running",
  "waiting_input",
  "stalled",
]);

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/** Keep only well-formed rows from what a renderer sent. */
export function sanitizeRemoteTerminals(input: unknown): RemoteTerminalInfo[] {
  if (!Array.isArray(input)) return [];
  const out: RemoteTerminalInfo[] = [];
  const seen = new Set<string>();
  for (const row of input) {
    if (out.length >= MAX_TERMINALS_PER_ORIGIN) break;
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const sessionId = text(r.sessionId, 200);
    if (!sessionId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    const info: RemoteTerminalInfo = {
      sessionId,
      label: text(r.label) || sessionId,
      tool: text(r.tool, 80),
      cwd: text(r.cwd, 1024),
      profileKey: text(r.profileKey),
      profileName: text(r.profileName),
      accentColor: typeof r.accentColor === "string" ? r.accentColor.slice(0, 40) : null,
    };
    if (typeof r.agentStatus === "string" && AGENT_STATUSES.has(r.agentStatus)) {
      info.agentStatus = r.agentStatus as RemoteTerminalAgentStatus;
    }
    out.push(info);
  }
  return out;
}

export class RemoteTerminalRegistry {
  /** Origin webContents id → what that window declared, in its order. */
  private readonly byOrigin = new Map<number, RemoteTerminalInfo[]>();

  /** Replace one window's declaration. True when the merged list changed. */
  set(originId: number, terminals: RemoteTerminalInfo[]): boolean {
    const before = JSON.stringify(this.list());
    if (terminals.length === 0) this.byOrigin.delete(originId);
    else this.byOrigin.set(originId, terminals);
    return JSON.stringify(this.list()) !== before;
  }

  /** The window closed. True when it had declared anything. */
  dropOrigin(originId: number): boolean {
    return this.byOrigin.delete(originId);
  }

  /** Every declared terminal once; the first window to declare a session wins. */
  list(): RemoteTerminalInfo[] {
    const out: RemoteTerminalInfo[] = [];
    const seen = new Set<string>();
    for (const terminals of this.byOrigin.values()) {
      for (const terminal of terminals) {
        if (seen.has(terminal.sessionId)) continue;
        seen.add(terminal.sessionId);
        out.push(terminal);
      }
    }
    return out;
  }

  get(sessionId: string): RemoteTerminalInfo | null {
    for (const terminals of this.byOrigin.values()) {
      const hit = terminals.find((t) => t.sessionId === sessionId);
      if (hit) return hit;
    }
    return null;
  }
}
