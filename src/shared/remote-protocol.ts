/**
 * Contract for remote access: a paired phone browser attaches to live PTY
 * sessions through an HTTP + WebSocket server in the Electron main process
 * (bound to 127.0.0.1, published by `tailscale serve`).
 *
 * Protocol v2: everything on the WebSocket after the two handshake frames is
 * end-to-end encrypted (src/shared/remote-e2ee.ts, docs/design/remote-e2ee.md).
 *
 * Shared by the main process, the desktop renderer and the phone bundle, so it
 * must stay free of Electron, Node and DOM imports.
 */
import {
  E2EE_COMMIT_BYTES,
  E2EE_PAIR_ID_BYTES,
  E2EE_PAIR_NONCE_BYTES,
  E2EE_PROTOCOL_VERSION,
  E2EE_PUBLIC_KEY_BYTES,
  E2EE_TAG_BYTES,
  base64UrlDecodeExact,
  hasPublicKeyShape,
} from "./remote-e2ee.js";

export const REMOTE_PROTOCOL_VERSION = E2EE_PROTOCOL_VERSION;

// ── HTTP surface ────────────────────────────────────────────────────────────

/** WebSocket upgrade path. The session cookie only lets the upgrade through. */
export const REMOTE_WS_PATH = "/ws";
/** POST `RemotePairStartRequest` → `RemotePairStartResponse`. */
export const REMOTE_PAIR_START_PATH = "/api/pair/start";
/** POST `RemotePairRevealRequest` → `RemotePairRevealResponse`. */
export const REMOTE_PAIR_REVEAL_PATH = "/api/pair/reveal";
/** POST `RemotePairPollRequest` → `RemotePairPollResponse`; sets the session cookie once paired. */
export const REMOTE_PAIR_POLL_PATH = "/api/pair/poll";
/** GET → `RemoteSessionResponse` (401 when the cookie is not known). */
export const REMOTE_SESSION_PATH = "/api/session";
/** HttpOnly, Secure, SameSite=Strict, Path=/. Value is the opaque session token. */
export const REMOTE_COOKIE_NAME = "aishelf_remote";

/** A pairing offer is single use and dies this long after it was shown. */
export const REMOTE_PAIRING_TTL_MS = 2 * 60_000;
/**
 * A finished pairing can still be collected this long after its offer expired,
 * so a code typed in the offer's last second does not strand the phone.
 */
export const REMOTE_PAIRING_RESULT_GRACE_MS = 30_000;
/** A paired device that stays away this long has to pair again. */
export const REMOTE_SESSION_IDLE_MS = 30 * 24 * 60 * 60_000;
/**
 * Longest `deviceName` a pairing request may carry, in JS string units. This
 * bounds the request; the desktop then keeps at most
 * `REMOTE_DEVICE_NAME_MAX_CHARS` code points of it (remote-pairing.ts).
 */
export const REMOTE_PAIR_DEVICE_NAME_MAX_CHARS = 80;

/**
 * Pairing (R3 in the design). Every byte string is unpadded base64url. The QR
 * code's fragment is `#pair=<S>&dk=<desktop key, compressed>`; neither part is
 * ever sent to the server.
 */
export interface RemotePairStartRequest {
  v: typeof REMOTE_PROTOCOL_VERSION;
  /** 16 bytes derived from `S`. */
  pairId: string;
  /** `SHA-256(LP(P_pub) || LP(N_p))`, 32 bytes. */
  commit: string;
  /** Covered by `tag` exactly as sent; may be empty. */
  deviceName: string;
  /** `pairStartTag`, 32 bytes. */
  tag: string;
}

export interface RemotePairRevealRequest {
  pairId: string;
  /** `P_pub`, 65 bytes uncompressed. */
  devicePub: string;
  /** `N_p`, 32 bytes. */
  np: string;
}

export interface RemotePairPollRequest {
  pairId: string;
  /** `pairPollTag`, 32 bytes. */
  tag: string;
}

export type RemotePairError =
  /** No live offer with this `pairId`, a tag that does not verify, or a reveal that does not open the commit. */
  | "invalid_code"
  | "rate_limited"
  | "disabled"
  | "bad_request"
  /** `v` is not the version this desktop speaks. */
  | "unsupported_version"
  /** The offer is already bound to another device's commit. */
  | "busy"
  /** The desktop user cancelled, or typed the wrong code too often. The offer is spent. */
  | "rejected";

export interface RemotePairFailure {
  ok: false;
  error: RemotePairError;
}

/** `nd` is `N_d`, 32 bytes; the same request always gets the same one back. */
export type RemotePairStartResponse = { ok: true; nd: string } | RemotePairFailure;

export type RemotePairRevealResponse = { ok: true } | RemotePairFailure;

export type RemotePairPollResponse =
  /** The desktop user has not typed the code yet. Ask again in a second. */
  | { ok: true; status: "pending" }
  | { ok: true; status: "rejected" }
  /** `tag2` is `pairDoneTag`. Comes with the session cookie, on every repeat too. */
  | { ok: true; status: "paired"; deviceId: string; tag2: string }
  | RemotePairFailure;

/** Says only whether the cookie is known. The device name is in the encrypted `welcome`. */
export interface RemoteSessionResponse {
  ok: boolean;
  v: number;
}

// ── Terminal list ───────────────────────────────────────────────────────────

/** Mirrors `PaneAgentStatus` in src/shared/pane-agent-state.ts. */
export type RemoteTerminalAgentStatus = "idle" | "running" | "waiting_input" | "stalled";

/** One open terminal, as the desktop renderer declares it to the main process. */
/** Rows and columns a terminal preview is cut down to before it is sent. */
export const REMOTE_PREVIEW_MAX_ROWS = 24;
export const REMOTE_PREVIEW_MAX_COLS = 120;

/** One run of same-coloured text: the text, then foreground and background as `#rrggbb`, or null for the default. */
export type RemotePreviewRun = [text: string, fg: string | null, bg: string | null];

/** What a terminal's screen shows right now, bottom rows last. The phone's list shows its last line. */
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
  /**
   * The AI Shelf workspace (profile group) the profile sits in: its id and the
   * name its switcher shows (Revision 5). Empty when the window does not know.
   */
  workspaceId: string;
  workspaceName: string;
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

// ── Starting a terminal from the phone (Revision 4) ─────────────────────────

/** Longest id of a launch choice, in characters of `[A-Za-z0-9_-]`. */
export const REMOTE_LAUNCH_ID_MAX_CHARS = 64;
/** Most profiles, and launchers per profile, one window may offer. */
export const REMOTE_LAUNCH_MAX_PROFILES = 64;
export const REMOTE_LAUNCH_MAX_LAUNCHERS = 16;

/** One thing a profile can start, as a desktop window declares it to the main process. */
export interface RemoteLauncherInfo {
  /** The desktop's tool id (`shell`, `claude`, ...). Never leaves the desktop as something to run. */
  tool: string;
  label: string;
  /** What the profile's own "new terminal" button starts. */
  isDefault: boolean;
}

/** One profile a desktop window can open a terminal in, as it declares it. */
export interface RemoteLaunchProfileInfo {
  /** `${workspaceId}:${profileId}` */
  profileKey: string;
  profileName: string;
  /** Id and name of the workspace (profile group) the profile belongs to. */
  groupId: string;
  groupName: string;
  accentColor: string | null;
  launchers: RemoteLauncherInfo[];
}

/** A launcher as the phone is offered it. `id` is the only part it sends back. */
export interface RemoteLauncherChoice {
  id: string;
  /** For the icon and label only. */
  tool: string;
  label: string;
  isDefault: boolean;
}

/** A profile as the phone is offered it. `id` is the only part it sends back. */
export interface RemoteLaunchProfile {
  id: string;
  /** Matches `RemoteTerminalInfo.profileKey`, so the choice can sit on that shelf. */
  profileKey: string;
  name: string;
  /** The workspace's name, and its id as in `RemoteTerminalInfo.workspaceId`. */
  group: string;
  workspaceId: string;
  accentColor: string | null;
  launchers: RemoteLauncherChoice[];
}

/** Why a `create` did not open a terminal. */
export type RemoteCreateErrorCode =
  /** One of the ids is not in the desktop's current list. */
  | "unknown_choice"
  /** The request's `ack` named a frame sent too long ago (R5); nothing was started. */
  | "stale"
  /** This device already has a request in flight. */
  | "busy"
  /** Too many requests from this device in the last minute. */
  | "rate_limited"
  /** This device already has as many terminals open as it may start. */
  | "too_many"
  /** No AI Shelf window can act: open AI Shelf on the computer. */
  | "desktop_unavailable"
  /** The window is restoring or switching profile; try again in a moment. */
  | "desktop_busy"
  /** The profile already holds as many terminals as the app allows. */
  | "profile_full"
  /** The window tried and the terminal did not start. */
  | "failed"
  /** The window did not answer in time. */
  | "timeout";

export type RemoteCreateResult =
  | { ok: true; sessionId: string }
  | { ok: false; code: RemoteCreateErrorCode };

/** main → the app window that owns the profile. Values come from that window's own declaration. */
export interface RemoteCreateTerminalRequest {
  requestId: number;
  profileKey: string;
  tool: string;
}

/** Why a window did not open the terminal it was asked for. */
export type RemoteCreateTerminalRefusal = "busy" | "full" | "unknown" | "failed";

/** The window's answer to `RemoteCreateTerminalRequest`. */
export type RemoteCreateTerminalReply =
  | { requestId: number; ok: true; sessionId: string }
  | { requestId: number; ok: false; reason: RemoteCreateTerminalRefusal };

// ── Closing a terminal from the phone (Revision 5) ──────────────────────────

/** Why a `close` did not close the terminal. */
export type RemoteCloseErrorCode =
  /** The session is not in the desktop's terminal list (any more). */
  | "unknown_session"
  /** The request's `ack` named a frame sent too long ago (R5); nothing was closed. */
  | "stale"
  /** This device already has a close in flight. */
  | "busy"
  /** Too many close requests from this device in the last minute. */
  | "rate_limited"
  /** The window that has the terminal cannot act: open AI Shelf on the computer. */
  | "desktop_unavailable"
  /** The window is restoring or switching profile; try again in a moment. */
  | "desktop_busy"
  /** The window was asked and did not close it. */
  | "failed"
  /** The window did not answer in time. */
  | "timeout";

export type RemoteCloseResult = { ok: true } | { ok: false; code: RemoteCloseErrorCode };

/** main → the app window that declared the session. */
export interface RemoteCloseTerminalRequest {
  requestId: number;
  sessionId: string;
}

/** Why a window did not close the terminal it was asked to. */
export type RemoteCloseTerminalRefusal = "busy" | "unknown" | "failed";

/** The window's answer to `RemoteCloseTerminalRequest`. */
export type RemoteCloseTerminalReply =
  | { requestId: number; ok: true }
  | { requestId: number; ok: false; reason: RemoteCloseTerminalRefusal };

// ── WebSocket messages ──────────────────────────────────────────────────────

/** Longest `input.data` accepted, in JS string units. */
export const REMOTE_MAX_INPUT_CHARS = 64 * 1024;
/**
 * Largest frame the server reads from a client before closing the socket. It
 * bounds a ciphertext frame (plaintext plus the 16-byte tag) and both
 * handshake frames.
 */
export const REMOTE_MAX_CLIENT_FRAME_BYTES = 256 * 1024;
export const REMOTE_MIN_COLS = 20;
export const REMOTE_MAX_COLS = 500;
export const REMOTE_MIN_ROWS = 5;
export const REMOTE_MAX_ROWS = 200;

/** WebSocket close codes the desktop uses. */
export const REMOTE_CLOSE_POLICY = 1008;
/** The server has as many sockets as it allows. */
export const REMOTE_CLOSE_FULL = 1013;
/** Sent after an encrypted `error` with code `revoked`, or alone before key confirmation. */
export const REMOTE_CLOSE_REVOKED = 4001;
/** A frame did not decrypt, or a frame after the handshake was not binary. */
export const REMOTE_CLOSE_DECRYPT = 4002;
/** `hs1` was malformed, named another device, or the handshake took too long. */
export const REMOTE_CLOSE_HANDSHAKE = 4003;
/** No `beat` answer in time. */
export const REMOTE_CLOSE_BEAT = 4004;

/**
 * Plaintext of the encrypted frames, phone → desktop. The two cleartext
 * handshake frames (`hs1`, `hs2`) are in remote-e2ee.ts.
 *
 * `ack` is how many desktop frames the phone had decrypted when it sent the
 * message (R5). Messages that change something carry it; the desktop drops
 * one whose `ack` is too old and answers `error` with code `stale`.
 */
export type RemoteClientMessage =
  /** First encrypted frame. Decrypting it is what confirms the keys. */
  | { t: "hello"; v: number }
  /** Start receiving a session; the server answers with one `snapshot`. */
  | { t: "attach"; sessionId: string; ack: number }
  | { t: "detach"; sessionId: string; ack: number }
  /** Keystrokes for an attached session. */
  | { t: "input"; sessionId: string; data: string; ack: number }
  /** Resize the PTY itself. Every viewer, the desktop included, sees the new size. */
  | { t: "resize"; sessionId: string; cols: number; rows: number; ack: number }
  /** Answer to the desktop's `beat`, sent at once with the same `n`. */
  | { t: "beat"; n: number }
  /** Unpair this device. The desktop answers `error: revoked` and closes. */
  | { t: "signout"; ack: number }
  /**
   * Start a terminal (Revision 4). Both ids come from the desktop's latest
   * `launch` message; `reqId` is echoed in the `created` or `create_error` answer.
   */
  | { t: "create"; reqId: number; profileId: string; launcherId: string; ack: number }
  /**
   * Close a terminal the desktop lists (Revision 5), the way its own close
   * control does. Answered with `closed` or `close_error` for the same session.
   */
  | { t: "close"; sessionId: string; ack: number }
  | { t: "ping"; id: number };

/** A client message before the connection layer stamps `ack` on it. */
export type RemoteClientMessageDraft = RemoteClientMessage extends infer M
  ? M extends { ack: number }
    ? Omit<M, "ack">
    : M
  : never;

export type RemoteErrorCode =
  | "bad_message"
  | "unsupported_version"
  | "unknown_session"
  | "not_attached"
  /** This socket already has as many sessions attached as the server allows. */
  | "too_many_sessions"
  /** The message's `ack` named a frame sent too long ago; it was dropped. */
  | "stale"
  /** The device is no longer paired. The only message that tells the phone to delete its keys. */
  | "revoked";

export type RemoteServerMessage =
  /** First encrypted frame from the desktop, in answer to `hello`. */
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
  /** What this phone may start, after `welcome` and whenever it changes (Revision 4). */
  | { t: "launch"; profiles: RemoteLaunchProfile[] }
  /** The terminal asked for by `create` exists; it is, or soon will be, in `terminals`. */
  | { t: "created"; reqId: number; sessionId: string }
  | { t: "create_error"; reqId: number; code: RemoteCreateErrorCode }
  /** The terminal asked for by `close` is closed; it leaves `terminals` by itself. */
  | { t: "closed"; sessionId: string }
  | { t: "close_error"; sessionId: string; code: RemoteCloseErrorCode }
  /** Liveness (R5): sent every `E2EE_BEAT_INTERVAL_MS`; answer with the same `n`. */
  | { t: "beat"; n: number }
  | { t: "pong"; id: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSessionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}

const LAUNCH_ID = /^[A-Za-z0-9_-]+$/;

/** The shape of a launch choice id; whether it names anything is the desktop's lookup. */
export function isRemoteLaunchId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= REMOTE_LAUNCH_ID_MAX_CHARS &&
    LAUNCH_ID.test(value)
  );
}

function isIntIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isAck(value: unknown): value is number {
  return isIntIn(value, 0, Number.MAX_SAFE_INTEGER);
}

/** Parse and validate one decrypted client frame. Anything malformed is null. */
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
      if (!isSessionId(msg.sessionId) || !isAck(msg.ack)) return null;
      return { t: "attach", sessionId: msg.sessionId, ack: msg.ack };
    case "detach":
      if (!isSessionId(msg.sessionId) || !isAck(msg.ack)) return null;
      return { t: "detach", sessionId: msg.sessionId, ack: msg.ack };
    case "input":
      if (!isSessionId(msg.sessionId) || typeof msg.data !== "string") return null;
      if (msg.data.length === 0 || msg.data.length > REMOTE_MAX_INPUT_CHARS) return null;
      if (!isAck(msg.ack)) return null;
      return { t: "input", sessionId: msg.sessionId, data: msg.data, ack: msg.ack };
    case "resize":
      if (!isSessionId(msg.sessionId)) return null;
      if (!isIntIn(msg.cols, REMOTE_MIN_COLS, REMOTE_MAX_COLS)) return null;
      if (!isIntIn(msg.rows, REMOTE_MIN_ROWS, REMOTE_MAX_ROWS)) return null;
      if (!isAck(msg.ack)) return null;
      return {
        t: "resize",
        sessionId: msg.sessionId,
        cols: msg.cols,
        rows: msg.rows,
        ack: msg.ack,
      };
    case "beat":
      return isIntIn(msg.n, 0, Number.MAX_SAFE_INTEGER) ? { t: "beat", n: msg.n } : null;
    case "signout":
      return isAck(msg.ack) ? { t: "signout", ack: msg.ack } : null;
    case "create":
      if (!isIntIn(msg.reqId, 0, Number.MAX_SAFE_INTEGER) || !isAck(msg.ack)) return null;
      if (!isRemoteLaunchId(msg.profileId) || !isRemoteLaunchId(msg.launcherId)) return null;
      return {
        t: "create",
        reqId: msg.reqId,
        profileId: msg.profileId,
        launcherId: msg.launcherId,
        ack: msg.ack,
      };
    case "close":
      // Two fields and nothing else: which terminal, and how fresh the request is.
      if (!isSessionId(msg.sessionId) || !isAck(msg.ack)) return null;
      return { t: "close", sessionId: msg.sessionId, ack: msg.ack };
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

function isBytesField(value: unknown, length: number): value is string {
  return base64UrlDecodeExact(value, length) !== null;
}

export type RemotePairParse<T> =
  | { ok: true; request: T }
  | { ok: false; error: "bad_request" | "unsupported_version" };

/** Validate the JSON body of `POST /api/pair/start`. */
export function parseRemotePairStartRequest(
  body: unknown,
): RemotePairParse<RemotePairStartRequest> {
  if (!isRecord(body)) return { ok: false, error: "bad_request" };
  // A v1 phone sends `{ code }` and no `v`: tell it to reload, not that it mistyped.
  if (body.v !== REMOTE_PROTOCOL_VERSION) {
    const versioned = body.v === undefined || isIntIn(body.v, 0, 1_000_000);
    return { ok: false, error: versioned ? "unsupported_version" : "bad_request" };
  }
  if (
    !isBytesField(body.pairId, E2EE_PAIR_ID_BYTES) ||
    !isBytesField(body.commit, E2EE_COMMIT_BYTES) ||
    !isBytesField(body.tag, E2EE_TAG_BYTES) ||
    typeof body.deviceName !== "string" ||
    body.deviceName.length > REMOTE_PAIR_DEVICE_NAME_MAX_CHARS
  ) {
    return { ok: false, error: "bad_request" };
  }
  return {
    ok: true,
    request: {
      v: REMOTE_PROTOCOL_VERSION,
      pairId: body.pairId,
      commit: body.commit,
      deviceName: body.deviceName,
      tag: body.tag,
    },
  };
}

/** Validate the JSON body of `POST /api/pair/reveal`. Null when malformed. */
export function parseRemotePairRevealRequest(body: unknown): RemotePairRevealRequest | null {
  if (!isRecord(body)) return null;
  if (!isBytesField(body.pairId, E2EE_PAIR_ID_BYTES)) return null;
  if (!isBytesField(body.np, E2EE_PAIR_NONCE_BYTES)) return null;
  if (!isBytesField(body.devicePub, E2EE_PUBLIC_KEY_BYTES)) return null;
  // Exactly 65 bytes starting 0x04; the curve check happens where the key is used.
  if (!hasPublicKeyShape(base64UrlDecodeExact(body.devicePub, E2EE_PUBLIC_KEY_BYTES))) return null;
  return { pairId: body.pairId, devicePub: body.devicePub, np: body.np };
}

/** Validate the JSON body of `POST /api/pair/poll`. Null when malformed. */
export function parseRemotePairPollRequest(body: unknown): RemotePairPollRequest | null {
  if (!isRecord(body)) return null;
  if (!isBytesField(body.pairId, E2EE_PAIR_ID_BYTES)) return null;
  if (!isBytesField(body.tag, E2EE_TAG_BYTES)) return null;
  return { pairId: body.pairId, tag: body.tag };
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
  | { kind: "terminals" }
  /** The list from `launchOptions()` changed. */
  | { kind: "launch" };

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
  /** `phoneSized`: the size is a phone's own fit, not the desktop's size handed back. */
  resize(sessionId: string, cols: number, rows: number, phoneSized: boolean): boolean;
  /** Events arrive in PTY order; `data` events carry every byte exactly once. */
  subscribe(listener: (event: RemotePtyEvent) => void): () => void;
  /** What a phone may start right now (Revision 4). Absent: nothing can be started. */
  launchOptions?(): RemoteLaunchProfile[];
  /**
   * Start what the two ids name in the current `launchOptions()`. Always
   * settles, with `unknown_choice` for ids that are not in the list.
   */
  createTerminal?(
    profileId: string,
    launcherId: string,
    /** False once the device that asked is gone; checked just before the terminal starts. */
    stillWanted?: () => boolean,
  ): Promise<RemoteCreateResult>;
  /**
   * Close a listed terminal the way the desktop's own close control does
   * (Revision 5). Always settles, with `unknown_session` for one not listed.
   */
  closeTerminal?(
    sessionId: string,
    /** False once the connection that asked is closed; checked just before the pane closes. */
    stillWanted?: () => boolean,
  ): Promise<RemoteCloseResult>;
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
  /** invoke () → void; kills the offer on screen and rejects a device waiting on it */
  cancelPairing: "remote-access-cancel-pairing",
  /** invoke (code: string) → RemotePairingConfirmResult; the six digits the phone shows */
  confirmPairing: "remote-access-confirm-pairing",
  /** invoke (deviceId: string) → RemoteAccessState; closes that device's sockets */
  revokeDevice: "remote-access-revoke-device",
  /** invoke (deviceId: string) → RemoteAccessState; closes its sockets and holds it off, still paired */
  disconnectDevice: "remote-access-disconnect-device",
  /** invoke (deviceId: string) → RemoteAccessState; lifts the hold of `disconnectDevice` */
  allowDevice: "remote-access-allow-device",
  /** invoke () → RemoteAccessState; new desktop key, every device unpaired */
  resetIdentity: "remote-access-reset-identity",
  /** main → renderer event with the new RemoteAccessState */
  stateChanged: "remote-access-state",
  /** renderer → main send (terminals: RemoteTerminalInfo[]): everything this window has open */
  terminalsSync: "remote-terminals-sync",
  /** renderer → main send (profiles: RemoteLaunchProfileInfo[]): what this window can start */
  launchOptionsSync: "remote-launch-options-sync",
  /** main → one app window event (request: RemoteCreateTerminalRequest) */
  createTerminal: "remote-create-terminal",
  /** renderer → main send (reply: RemoteCreateTerminalReply) */
  createTerminalConfirm: "remote-create-terminal-confirm",
  createTerminalResult: "remote-create-terminal-result",
  /** main → one app window event (request: RemoteCloseTerminalRequest) */
  closeTerminal: "remote-close-terminal",
  /** renderer → main invoke (requestId: number) → boolean: still wanted? */
  closeTerminalConfirm: "remote-close-terminal-confirm",
  /** renderer → main send (reply: RemoteCloseTerminalReply) */
  closeTerminalResult: "remote-close-terminal-result",
} as const;

export interface RemoteDeviceInfo {
  id: string;
  name: string;
  userAgent: string;
  createdAt: number;
  lastSeenAt: number;
  /** Has at least one socket that proved it holds the device key. */
  connected: boolean;
  /** Disconnected from the desktop: still paired, refused until the user allows it again. */
  held: boolean;
  /**
   * Paired over plain HTTP: the page that runs the encryption was not
   * authenticated, so this device is only protected against eavesdropping.
   */
  insecureContext: boolean;
}

/** A device that scanned the code and is waiting for the user to type its six digits. */
export interface RemotePairingRequestInfo {
  /** What the device calls itself. Not verified. */
  deviceName: string;
  /** "Chrome on Android" and the like, from the User-Agent header. Not verified; may be empty. */
  userAgent: string;
  /** Wrong codes left before the offer is spent. */
  attemptsLeft: number;
  insecureContext: boolean;
}

export type RemotePairingConfirmResult =
  | { result: "paired" }
  /** Not six digits; nothing was counted. */
  | { result: "bad_input"; attemptsLeft: number }
  | { result: "wrong"; attemptsLeft: number }
  /** The last allowed attempt was wrong: the offer is spent. */
  | { result: "rejected" }
  /** No device is waiting (the offer expired or was cancelled). */
  | { result: "none" };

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
  /** Set while a device waits for its code to be typed. */
  pairingRequest: RemotePairingRequestInfo | null;
  error: string | null;
}

export interface RemotePairingOffer {
  /** `${origin}/#pair=<S>&dk=<desktop key, compressed>` */
  url: string;
  /** PNG data URL of `url` as a QR code. */
  qrDataUrl: string;
  expiresAt: number;
}
