/**
 * Which terminals remote devices may see. The main process knows PTYs only by
 * session id; labels, profiles and working directories live in the renderer,
 * so each terminal window declares what it has open. Ids only, no Electron
 * imports, so this is unit-testable.
 */
import {
  REMOTE_PREVIEW_MAX_COLS,
  REMOTE_PREVIEW_MAX_ROWS,
  type RemotePreviewRun,
  type RemoteTerminalAgentStatus,
  type RemoteTerminalInfo,
  type RemoteTerminalPreview,
} from "../../shared/remote-protocol.js";

/** More than any window can hold (8 panes per profile, a few dozen profiles). */
const MAX_TERMINALS_PER_ORIGIN = 256;
const MAX_TEXT = 300;
/** A workspace (profile group) name, as the launch list caps it. */
const MAX_WORKSPACE_NAME = 120;

const AGENT_STATUSES: ReadonlySet<string> = new Set([
  "idle",
  "running",
  "waiting_input",
  "stalled",
]);

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

const PREVIEW_COLOR = /^#[0-9a-f]{6}$/;
/** JS string units one preview row may hold per column: room for surrogate pairs and combining marks. */
const PREVIEW_UNITS_PER_COL = 4;

function previewColor(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && PREVIEW_COLOR.test(value) ? value : undefined;
}

/**
 * A preview as a renderer sent it, cut to the contract's size: the bottom
 * `REMOTE_PREVIEW_MAX_ROWS` rows, `REMOTE_PREVIEW_MAX_COLS` columns, row text
 * truncated. Anything of the wrong shape, a colour that is not `#rrggbb`
 * included, makes the whole preview undefined.
 */
export function sanitizeRemotePreview(input: unknown): RemoteTerminalPreview | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const { cols: rawCols, lines: rawLines } = input as Record<string, unknown>;
  if (typeof rawCols !== "number" || !Number.isInteger(rawCols) || rawCols < 1) return undefined;
  if (!Array.isArray(rawLines)) return undefined;
  const cols = Math.min(rawCols, REMOTE_PREVIEW_MAX_COLS);
  const lines: RemotePreviewRun[][] = [];
  for (const rawLine of rawLines.slice(-REMOTE_PREVIEW_MAX_ROWS) as unknown[]) {
    if (!Array.isArray(rawLine)) return undefined;
    const line: RemotePreviewRun[] = [];
    let room = cols * PREVIEW_UNITS_PER_COL;
    for (const rawRun of rawLine as unknown[]) {
      if (!Array.isArray(rawRun) || rawRun.length !== 3) return undefined;
      const [rawText, rawFg, rawBg] = rawRun as unknown[];
      const fg = previewColor(rawFg);
      const bg = previewColor(rawBg);
      if (typeof rawText !== "string" || fg === undefined || bg === undefined) return undefined;
      // Every run holds at least one unit, so a row never has more runs than units.
      const text = rawText.slice(0, room);
      if (text === "") continue;
      room -= text.length;
      line.push([text, fg, bg]);
    }
    lines.push(line);
  }
  return { cols, lines };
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
      workspaceId: text(r.workspaceId),
      workspaceName: text(r.workspaceName, MAX_WORKSPACE_NAME),
      accentColor: typeof r.accentColor === "string" ? r.accentColor.slice(0, 40) : null,
    };
    if (typeof r.agentStatus === "string" && AGENT_STATUSES.has(r.agentStatus)) {
      info.agentStatus = r.agentStatus as RemoteTerminalAgentStatus;
    }
    // A bad preview costs the row its line of screen text, never the terminal.
    const preview = r.preview === undefined ? undefined : sanitizeRemotePreview(r.preview);
    if (preview) info.preview = preview;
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

  /** webContents id of the window whose declaration `list()` shows for a session. */
  originOf(sessionId: string): number | null {
    for (const [originId, terminals] of this.byOrigin) {
      if (terminals.some((t) => t.sessionId === sessionId)) return originId;
    }
    return null;
  }

  get(sessionId: string): RemoteTerminalInfo | null {
    for (const terminals of this.byOrigin.values()) {
      const hit = terminals.find((t) => t.sessionId === sessionId);
      if (hit) return hit;
    }
    return null;
  }
}
