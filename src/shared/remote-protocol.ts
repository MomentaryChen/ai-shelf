/**
 * Contract for remote access: a paired phone browser attaches to live PTY
 * sessions through an HTTP + WebSocket server in the Electron main process
 * (bound to 127.0.0.1, published by `tailscale serve`).
 *
 * Shared by the main process, the desktop renderer and the phone bundle, so it
 * must stay free of Electron, Node and DOM imports.
 */

export const REMOTE_PROTOCOL_VERSION = 1;

// ── HTTP surface ────────────────────────────────────────────────────────────

/** WebSocket upgrade path. Requires the session cookie. */
export const REMOTE_WS_PATH = "/ws";
/** POST `RemotePairRequest` → `RemotePairResponse`; sets the session cookie. */
export const REMOTE_PAIR_PATH = "/api/pair";
/** GET → `RemoteSessionResponse` (401 when not paired). DELETE signs this device out. */
export const REMOTE_SESSION_PATH = "/api/session";
/** HttpOnly, Secure, SameSite=Strict, Path=/. Value is the opaque session token. */
export const REMOTE_COOKIE_NAME = "aishelf_remote";

/** A pairing code is single use and dies this long after it was shown. */
export const REMOTE_PAIRING_TTL_MS = 2 * 60_000;
/** A paired device that stays away this long has to pair again. */
export const REMOTE_SESSION_IDLE_MS = 30 * 24 * 60 * 60_000;

export interface RemotePairRequest {
  /** From the QR code. It travels in the URL fragment, so no server ever logs it. */
  code: string;
  /** What the device list shows; the server falls back to the User-Agent. */
  deviceName?: string;
}

export type RemotePairError = "invalid_code" | "rate_limited" | "disabled" | "bad_request";

export type RemotePairResponse =
  | { ok: true; deviceName: string }
  | { ok: false; error: RemotePairError };

export type RemoteSessionResponse = { ok: true; deviceName: string } | { ok: false };

// ── Terminal list ───────────────────────────────────────────────────────────

/** Mirrors `PaneAgentStatus` in src/shared/pane-agent-state.ts. */
export type RemoteTerminalAgentStatus = "idle" | "running" | "waiting_input" | "stalled";

/** One open terminal, as the desktop renderer declares it to the main process. */
/** Rows and columns a terminal preview is cut down to before it is sent. */
export const REMOTE_PREVIEW_MAX_ROWS = 24;
export const REMOTE_PREVIEW_MAX_COLS = 120;

/** One run of same-coloured text: the text, then foreground and background as `#rrggbb`, or null for the default. */
export type RemotePreviewRun = [text: string, fg: string | null, bg: string | null];

/** What a terminal's screen shows right now, bottom rows last. For thumbnails only. */
export interface RemoteTerminalPreview {
  cols: number;
  lines: RemotePreviewRun[][];
}

export interface RemoteTerminalInfo {
  sessionId: string;
  /** Same text the pane header shows. */
  label: string;
  tool: string;
  cwd: string;
  /** `${workspaceId}:${profileId}` */
  profileKey: string;
  profileName: string;
  accentColor: string | null;
  agentStatus?: RemoteTerminalAgentStatus;
  preview?: RemoteTerminalPreview;
}

/** `RemoteTerminalInfo` plus what only the main process knows. */
export interface RemoteTerminalState extends RemoteTerminalInfo {
  alive: boolean;
  cols: number;
  rows: number;
  exitCode: number | null;
  /** OSC 133 state; null when the shell does not report it. */
  commandRunning: boolean | null;
}

// ── WebSocket messages ──────────────────────────────────────────────────────

/** Longest `input.data` accepted, in JS string units. */
export const REMOTE_MAX_INPUT_CHARS = 64 * 1024;
/** Largest client frame the server reads before closing the socket. */
export const REMOTE_MAX_CLIENT_FRAME_BYTES = 256 * 1024;
export const REMOTE_MIN_COLS = 20;
export const REMOTE_MAX_COLS = 500;
export const REMOTE_MIN_ROWS = 5;
export const REMOTE_MAX_ROWS = 200;

export type RemoteClientMessage =
  /** First frame after the socket opens. */
  | { t: "hello"; v: number }
  /** Start receiving a session; the server answers with one `snapshot`. */
  | { t: "attach"; sessionId: string }
  | { t: "detach"; sessionId: string }
  /** Keystrokes for an attached session. */
  | { t: "input"; sessionId: string; data: string }
  /** Resize the PTY itself. Every viewer, the desktop included, sees the new size. */
  | { t: "resize"; sessionId: string; cols: number; rows: number }
  | { t: "ping"; id: number };

export type RemoteErrorCode =
  | "bad_message"
  | "unsupported_version"
  | "unknown_session"
  | "not_attached"
  /** This socket already has as many sessions attached as the server allows. */
  | "too_many_sessions"
  | "revoked";

export type RemoteServerMessage =
  | { t: "welcome"; v: number; deviceName: string; terminals: RemoteTerminalState[] }
  /** The whole list again, whenever a terminal opens, closes or changes. */
  | { t: "terminals"; terminals: RemoteTerminalState[] }
  /**
   * Full output so far. `endSeq` counts JS string units appended for the session
   * (see src/shared/pty-attach-replay.ts). `reset` is true when it replaces what
   * the client already drew, after the server dropped frames for a slow socket.
   */
  | {
      t: "snapshot";
      sessionId: string;
      buffer: string;
      endSeq: number;
      cols: number;
      rows: number;
      alive: boolean;
      exitCode: number | null;
      reset: boolean;
    }
  | { t: "data"; sessionId: string; data: string; endSeq: number }
  | {
      t: "meta";
      sessionId: string;
      alive: boolean;
      cols: number;
      rows: number;
      exitCode: number | null;
      commandRunning: boolean | null;
    }
  | { t: "exit"; sessionId: string; exitCode: number }
  | { t: "error"; code: RemoteErrorCode; sessionId?: string }
  | { t: "pong"; id: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSessionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}

function isIntIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/** Parse and validate one client frame. Anything malformed is null. */
export function parseRemoteClientMessage(raw: string): RemoteClientMessage | null {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(msg)) return null;
  switch (msg.t) {
    case "hello":
      return isIntIn(msg.v, 0, 1_000_000) ? { t: "hello", v: msg.v } : null;
    case "attach":
    case "detach":
      return isSessionId(msg.sessionId) ? { t: msg.t, sessionId: msg.sessionId } : null;
    case "input":
      if (!isSessionId(msg.sessionId) || typeof msg.data !== "string") return null;
      if (msg.data.length === 0 || msg.data.length > REMOTE_MAX_INPUT_CHARS) return null;
      return { t: "input", sessionId: msg.sessionId, data: msg.data };
    case "resize":
      if (!isSessionId(msg.sessionId)) return null;
      if (!isIntIn(msg.cols, REMOTE_MIN_COLS, REMOTE_MAX_COLS)) return null;
      if (!isIntIn(msg.rows, REMOTE_MIN_ROWS, REMOTE_MAX_ROWS)) return null;
      return { t: "resize", sessionId: msg.sessionId, cols: msg.cols, rows: msg.rows };
    case "ping":
      return isIntIn(msg.id, 0, Number.MAX_SAFE_INTEGER) ? { t: "ping", id: msg.id } : null;
    default:
      return null;
  }
}

/** The phone trusts its own server, so this only checks the envelope. */
export function parseRemoteServerMessage(raw: string): RemoteServerMessage | null {
  try {
    const msg: unknown = JSON.parse(raw);
    if (!isRecord(msg) || typeof msg.t !== "string") return null;
    return msg as RemoteServerMessage;
  } catch {
    return null;
  }
}

// ── Main-process seam ───────────────────────────────────────────────────────

export interface RemotePtySnapshot {
  buffer: string;
  endSeq: number;
  cols: number;
  rows: number;
  alive: boolean;
  exitCode: number | null;
  commandRunning: boolean | null;
}

export type RemotePtyEvent =
  | { kind: "data"; sessionId: string; data: string; endSeq: number }
  | { kind: "exit"; sessionId: string; exitCode: number }
  | {
      kind: "meta";
      sessionId: string;
      alive: boolean;
      cols: number;
      rows: number;
      exitCode: number | null;
      commandRunning: boolean | null;
    }
  /** The list from `listTerminals()` changed. */
  | { kind: "terminals" };

/**
 * What the remote server needs from the PTY layer. main.ts implements it; the
 * server and its tests only ever see this interface.
 */
export interface RemotePtyBridge {
  listTerminals(): RemoteTerminalState[];
  /**
   * Buffer and `endSeq` read in one synchronous step. Unlike `pty-attach`, it
   * must not drop the pending tail that desktop windows are still waiting for.
   * Null when the session is not in `listTerminals()`.
   */
  snapshot(sessionId: string): RemotePtySnapshot | null;
  /** False when the session is gone. */
  write(sessionId: string, data: string): boolean;
  resize(sessionId: string, cols: number, rows: number): boolean;
  /** Events arrive in PTY order; `data` events carry every byte exactly once. */
  subscribe(listener: (event: RemotePtyEvent) => void): () => void;
}

// ── Desktop IPC (settings window ↔ main) ────────────────────────────────────

export const REMOTE_IPC = {
  /** invoke () → RemoteAccessState */
  getState: "remote-access-get-state",
  /** invoke (enabled: boolean) → RemoteAccessState */
  setEnabled: "remote-access-set-enabled",
  /** invoke (baseUrl: string | null) → RemoteAccessState; null means "use the detected one" */
  setBaseUrl: "remote-access-set-base-url",
  /** invoke (enabled: boolean) → RemoteAccessState; restarts the server on the other interface set */
  setLanEnabled: "remote-access-set-lan-enabled",
  /** invoke () → RemotePairingOffer | { error: string }; replaces any earlier offer */
  createPairing: "remote-access-create-pairing",
  /** invoke () → void; kills the offer on screen */
  cancelPairing: "remote-access-cancel-pairing",
  /** invoke (deviceId: string) → RemoteAccessState; closes that device's sockets */
  revokeDevice: "remote-access-revoke-device",
  /** main → renderer event with the new RemoteAccessState */
  stateChanged: "remote-access-state",
  /** renderer → main send (terminals: RemoteTerminalInfo[]): everything this window has open */
  terminalsSync: "remote-terminals-sync",
} as const;

export interface RemoteDeviceInfo {
  id: string;
  name: string;
  userAgent: string;
  createdAt: number;
  lastSeenAt: number;
  /** Has at least one open socket right now. */
  connected: boolean;
}

export interface RemoteAccessState {
  enabled: boolean;
  /** The local server is up. False with `enabled` true means it failed; see `error`. */
  listening: boolean;
  port: number | null;
  /** Public HTTPS origin the user typed, e.g. `https://pc.tail1234.ts.net`. */
  baseUrl: string | null;
  /** Origin worked out from `tailscale status`, when Tailscale is running. */
  detectedBaseUrl: string | null;
  /** Plain-HTTP access from the local network is switched on. Off by default. */
  lanEnabled: boolean;
  /** `http://<address>:<port>` for each local network address, when `lanEnabled`. */
  lanUrls: string[];
  devices: RemoteDeviceInfo[];
  connectedCount: number;
  error: string | null;
}

export interface RemotePairingOffer {
  /** `${origin}/#pair=<code>` */
  url: string;
  /** PNG data URL of `url` as a QR code. */
  qrDataUrl: string;
  expiresAt: number;
}
