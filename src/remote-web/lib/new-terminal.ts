import type {
  RemoteCreateErrorCode,
  RemoteLaunchProfile,
  RemoteLauncherChoice,
  RemoteServerMessage,
  RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import type { Messages } from "./i18n.js";

/** Longest wait for the desktop's answer; it gives a window 30 s itself. */
export const CREATE_ANSWER_TIMEOUT_MS = 40_000;
/** Longest wait for a started terminal to show up in the list before giving up on opening it. */
export const CREATE_APPEAR_TIMEOUT_MS = 10_000;

/** Why nothing was started: the desktop's code, or this phone could not ask. */
export type NewTerminalError = RemoteCreateErrorCode | "offline";

/**
 * The "new terminal" sheet. The phone only ever picks among what the desktop
 * listed and sends the two ids back; everything else here is what to show.
 */
export type NewTerminalState =
  | { step: "closed" }
  | { step: "profile" }
  /** `direct`: opened from a shelf, so there is no profile list to go back to. */
  | { step: "launcher"; profileId: string; direct: boolean }
  | { step: "sending"; reqId: number; profileId: string; launcherId: string; direct: boolean }
  /** The desktop started it; waiting for it to appear in the terminal list. */
  | { step: "opening"; sessionId: string }
  | { step: "error"; code: NewTerminalError; profileId: string; direct: boolean };

export type NewTerminalEvent =
  /** The global entry, or a shelf's own (`profileId` set). */
  | { type: "open"; profileId?: string }
  | { type: "pick_profile"; profileId: string }
  /** `sent` is false when the connection could not take the request. */
  | { type: "pick_launcher"; launcherId: string; reqId: number; sent: boolean }
  /** Back from the launchers to the profiles, or from an error to the launchers. */
  | { type: "back" }
  | { type: "close" }
  | { type: "message"; message: RemoteServerMessage }
  /** The connection dropped: an answer on its way is lost with it. */
  | { type: "disconnected" }
  /** No answer, or the started terminal never showed up. */
  | { type: "timeout" };

export const NEW_TERMINAL_CLOSED: NewTerminalState = { step: "closed" };

export function reduceNewTerminal(
  state: NewTerminalState,
  event: NewTerminalEvent,
): NewTerminalState {
  switch (event.type) {
    case "open":
      // One request at a time: an open sheet is not restarted from under the user.
      if (state.step !== "closed") return state;
      return event.profileId === undefined
        ? { step: "profile" }
        : { step: "launcher", profileId: event.profileId, direct: true };
    case "pick_profile":
      return state.step === "profile"
        ? { step: "launcher", profileId: event.profileId, direct: false }
        : state;
    case "pick_launcher":
      if (state.step !== "launcher") return state;
      return event.sent
        ? {
            step: "sending",
            reqId: event.reqId,
            profileId: state.profileId,
            launcherId: event.launcherId,
            direct: state.direct,
          }
        : { step: "error", code: "offline", profileId: state.profileId, direct: state.direct };
    case "back":
      if (state.step === "launcher")
        return state.direct ? NEW_TERMINAL_CLOSED : { step: "profile" };
      if (state.step === "error") {
        return { step: "launcher", profileId: state.profileId, direct: state.direct };
      }
      return state;
    case "close":
      return NEW_TERMINAL_CLOSED;
    case "message": {
      const { message } = event;
      if (state.step !== "sending") return state;
      // An answer to an earlier request (one that timed out here) is not this one's.
      if (message.t === "created" && message.reqId === state.reqId) {
        return { step: "opening", sessionId: message.sessionId };
      }
      if (message.t === "create_error" && message.reqId === state.reqId) {
        return {
          step: "error",
          code: message.code,
          profileId: state.profileId,
          direct: state.direct,
        };
      }
      return state;
    }
    case "disconnected":
      return state.step === "sending"
        ? { step: "error", code: "offline", profileId: state.profileId, direct: state.direct }
        : state;
    case "timeout":
      if (state.step === "sending") {
        return {
          step: "error",
          code: "timeout",
          profileId: state.profileId,
          direct: state.direct,
        };
      }
      // It was started; it will be on the wall when the desktop lists it.
      return state.step === "opening" ? NEW_TERMINAL_CLOSED : state;
  }
}

/** How long the current step may last before a `timeout` event; null when it does not expire. */
export function newTerminalTimeoutMs(state: NewTerminalState): number | null {
  if (state.step === "sending") return CREATE_ANSWER_TIMEOUT_MS;
  if (state.step === "opening") return CREATE_APPEAR_TIMEOUT_MS;
  return null;
}

/** The terminal to open now: the one just started, once the desktop lists it. */
export function createdTerminalToOpen(
  state: NewTerminalState,
  terminals: readonly RemoteTerminalState[],
): string | null {
  if (state.step !== "opening") return null;
  return terminals.some((t) => t.sessionId === state.sessionId) ? state.sessionId : null;
}

/** The offer for a shelf, which is keyed the way the terminal list is. */
export function launchProfileForShelf(
  profiles: readonly RemoteLaunchProfile[],
  profileKey: string,
): RemoteLaunchProfile | null {
  return profiles.find((p) => p.profileKey === profileKey) ?? null;
}

export function findLaunchProfile(
  profiles: readonly RemoteLaunchProfile[],
  profileId: string,
): RemoteLaunchProfile | null {
  return profiles.find((p) => p.id === profileId) ?? null;
}

export function findLauncher(
  profile: RemoteLaunchProfile | null,
  launcherId: string,
): RemoteLauncherChoice | null {
  return profile?.launchers.find((l) => l.id === launcherId) ?? null;
}

export interface LaunchProfileGroup {
  /** The desktop's workspace name; may be empty. */
  name: string;
  profiles: RemoteLaunchProfile[];
}

/** Profiles under their workspace, both in the desktop's order. */
export function groupLaunchProfiles(
  profiles: readonly RemoteLaunchProfile[],
): LaunchProfileGroup[] {
  const groups = new Map<string, LaunchProfileGroup>();
  for (const profile of profiles) {
    let group = groups.get(profile.group);
    if (!group) {
      group = { name: profile.group, profiles: [] };
      groups.set(profile.group, group);
    }
    group.profiles.push(profile);
  }
  return [...groups.values()];
}

/** The profile's own default first; the rest keep the desktop's order. */
export function orderLaunchers(launchers: readonly RemoteLauncherChoice[]): RemoteLauncherChoice[] {
  return [...launchers.filter((l) => l.isDefault), ...launchers.filter((l) => !l.isDefault)];
}

export function newTerminalErrorText(code: NewTerminalError, messages: Messages): string {
  switch (code) {
    case "desktop_unavailable":
      return messages.newTerminalErrUnavailable;
    case "desktop_busy":
      return messages.newTerminalErrDesktopBusy;
    case "busy":
      return messages.newTerminalErrInFlight;
    case "rate_limited":
      return messages.newTerminalErrRateLimited;
    case "too_many":
      return messages.newTerminalErrTooMany;
    case "profile_full":
      return messages.newTerminalErrProfileFull;
    case "unknown_choice":
      return messages.newTerminalErrUnknown;
    case "stale":
      return messages.newTerminalErrStale;
    case "timeout":
      return messages.newTerminalErrTimeout;
    case "offline":
      return messages.newTerminalErrOffline;
    case "failed":
      return messages.newTerminalErrFailed;
    default:
      // A code from a newer desktop: still an answer that nothing was started.
      return messages.newTerminalErrFailed;
  }
}
