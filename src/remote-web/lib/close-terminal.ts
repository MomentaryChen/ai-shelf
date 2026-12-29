/**
 * Closing a terminal from the phone: ask, then tell the desktop which session.
 * The desktop closes it the way its own close control does and the row leaves
 * through the ordinary terminal list. No DOM.
 */
import type {
  RemoteCloseErrorCode,
  RemoteServerMessage,
  RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import type { Messages } from "./i18n.js";
import type { TerminalStatusKind } from "./terminals.js";

/** Longest wait for the desktop's answer; it gives a window 15 s itself. */
export const CLOSE_ANSWER_TIMEOUT_MS = 20_000;
/** Longest wait for a closed terminal to leave the list before the sheet gives way anyway. */
export const CLOSE_VANISH_TIMEOUT_MS = 5_000;

/** Why nothing was closed: the desktop's code, or this phone could not ask. */
export type CloseTerminalError = RemoteCloseErrorCode | "offline";

export type CloseTerminalState =
  | { step: "idle" }
  /** The question is on screen; nothing has been sent. */
  | { step: "confirm"; sessionId: string }
  | { step: "sending"; sessionId: string }
  /** The desktop closed it; waiting for the list that no longer has it. */
  | { step: "closed"; sessionId: string }
  | { step: "error"; sessionId: string; code: CloseTerminalError };

export type CloseTerminalEvent =
  | { type: "ask"; sessionId: string }
  /** The user said yes. `sent` is false when the connection could not take the request. */
  | { type: "confirm"; sent: boolean }
  /** Dismissed: the question, or the error. */
  | { type: "cancel" }
  | { type: "message"; message: RemoteServerMessage }
  /** A new terminal list arrived. */
  | { type: "terminals"; terminals: readonly RemoteTerminalState[] }
  | { type: "disconnected" }
  | { type: "timeout" };

export const CLOSE_TERMINAL_IDLE: CloseTerminalState = { step: "idle" };

export function reduceCloseTerminal(
  state: CloseTerminalState,
  event: CloseTerminalEvent,
): CloseTerminalState {
  switch (event.type) {
    case "ask":
      // One question at a time; a request in flight is not replaced.
      return state.step === "idle" || state.step === "error"
        ? { step: "confirm", sessionId: event.sessionId }
        : state;
    case "confirm":
      if (state.step !== "confirm") return state;
      return event.sent
        ? { step: "sending", sessionId: state.sessionId }
        : { step: "error", sessionId: state.sessionId, code: "offline" };
    case "cancel":
      // An answer is on its way; it decides.
      return state.step === "sending" || state.step === "closed" ? state : CLOSE_TERMINAL_IDLE;
    case "message": {
      const { message } = event;
      if (state.step !== "sending") return state;
      if (message.t === "closed" && message.sessionId === state.sessionId) {
        // The row goes with the next terminal list, which may come after this answer.
        return { step: "closed", sessionId: state.sessionId };
      }
      if (message.t === "close_error" && message.sessionId === state.sessionId) {
        return { step: "error", sessionId: state.sessionId, code: message.code };
      }
      return state;
    }
    case "terminals": {
      if (state.step === "idle") return state;
      // Gone from the list, whoever closed it: there is nothing left to ask or report.
      const listed = event.terminals.some((t) => t.sessionId === state.sessionId);
      return listed ? state : CLOSE_TERMINAL_IDLE;
    }
    case "disconnected":
      return state.step === "sending"
        ? { step: "error", sessionId: state.sessionId, code: "offline" }
        : state;
    case "timeout":
      if (state.step === "closed") return CLOSE_TERMINAL_IDLE;
      return state.step === "sending"
        ? { step: "error", sessionId: state.sessionId, code: "timeout" }
        : state;
  }
}

/** How long the current step may last before a `timeout` event; null when it does not expire. */
export function closeTerminalTimeoutMs(state: CloseTerminalState): number | null {
  if (state.step === "sending") return CLOSE_ANSWER_TIMEOUT_MS;
  if (state.step === "closed") return CLOSE_VANISH_TIMEOUT_MS;
  return null;
}

/** How much the question has to warn about, from the status the phone already has. */
export type CloseWarning =
  /** An agent or a command is at work in it. */
  | "running"
  /** An agent in it is waiting for an answer. */
  | "waiting"
  /** Nothing is known to be running; the shell itself still ends. */
  | "quiet"
  /** The process has already exited: only the pane is left. */
  | "exited";

export function closeWarning(kind: TerminalStatusKind): CloseWarning {
  switch (kind) {
    case "running":
    case "stalled":
      return "running";
    case "waiting":
      return "waiting";
    case "exited":
      return "exited";
    case "idle":
      return "quiet";
  }
}

export function closeWarningText(warning: CloseWarning, messages: Messages): string {
  switch (warning) {
    case "running":
      return messages.closeWarnRunning;
    case "waiting":
      return messages.closeWarnWaiting;
    case "quiet":
      return messages.closeWarnQuiet;
    case "exited":
      return messages.closeWarnExited;
  }
}

export function closeErrorText(code: CloseTerminalError, messages: Messages): string {
  switch (code) {
    case "unknown_session":
      return messages.closeErrUnknown;
    case "stale":
      return messages.closeErrStale;
    case "busy":
      return messages.closeErrInFlight;
    case "rate_limited":
      return messages.closeErrRateLimited;
    case "desktop_unavailable":
      return messages.closeErrUnavailable;
    case "desktop_busy":
      return messages.closeErrDesktopBusy;
    case "timeout":
      return messages.closeErrTimeout;
    case "offline":
      return messages.closeErrOffline;
    case "failed":
      return messages.closeErrFailed;
    default:
      // A code from a newer desktop: still an answer that it was not closed.
      return messages.closeErrFailed;
  }
}
