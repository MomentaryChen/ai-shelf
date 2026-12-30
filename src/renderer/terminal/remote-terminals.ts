import type {
  RemoteTerminalAgentStatus,
  RemoteTerminalInfo,
  RemoteTerminalPreview,
} from "../../shared/remote-protocol";
import type { PaneInfo } from "./split-tree";

type RemotePane = Pick<PaneInfo, "id" | "tool" | "sessionId" | "cwd" | "title" | "autoTitle" | "restoreFailed">;

export interface RemoteTerminalProfile {
  /** `${workspaceId}:${profileId}` */
  profileKey: string;
  profileName: string;
  /** The workspace (profile group) the profile sits in; see `remoteWorkspaceOf`. */
  workspaceId: string;
  workspaceName: string;
  accentColor: string | null;
  panes: readonly RemotePane[];
  /** Pane id → header label; panes without one fall back to `labelsFor`. */
  labels?: Readonly<Record<string, string>>;
  /** Pane id → live agent status (known only for the profile on screen). */
  agentStates?: Readonly<Partial<Record<string, RemoteTerminalAgentStatus>>>;
}

/**
 * What this window tells the main process it has open, for the phone's terminal
 * list. `labelsFor` numbers same-tool panes within one profile ("Shell 1").
 */
export function buildRemoteTerminals(
  profiles: readonly RemoteTerminalProfile[],
  labelsFor: (panes: readonly RemotePane[]) => Record<string, string>,
): RemoteTerminalInfo[] {
  const out: RemoteTerminalInfo[] = [];
  const seen = new Set<string>();
  for (const profile of profiles) {
    const fallback = labelsFor(profile.panes);
    for (const pane of profile.panes) {
      // A pane is spawned before its PTY answers; it has nothing to attach to yet.
      if (!pane.sessionId || pane.restoreFailed || seen.has(pane.sessionId)) continue;
      seen.add(pane.sessionId);
      const info: RemoteTerminalInfo = {
        sessionId: pane.sessionId,
        label: profile.labels?.[pane.id] ?? fallback[pane.id] ?? pane.tool,
        tool: pane.tool,
        cwd: pane.cwd,
        profileKey: profile.profileKey,
        profileName: profile.profileName,
        workspaceId: profile.workspaceId,
        workspaceName: profile.workspaceName,
        accentColor: profile.accentColor,
      };
      const status = profile.agentStates?.[pane.id];
      if (status && status !== "idle") info.agentStatus = status;
      out.push(info);
    }
  }
  return out;
}

/** The declared terminals, each with the preview of its xterm when this window has one. */
export function withRemotePreviews(
  terminals: readonly RemoteTerminalInfo[],
  previewFor: (sessionId: string) => RemoteTerminalPreview | undefined,
): RemoteTerminalInfo[] {
  return terminals.map((terminal) => {
    const preview = previewFor(terminal.sessionId);
    return preview ? { ...terminal, preview } : terminal;
  });
}

/** As much of a workspace (profile group) as naming a profile's workspace needs. */
export interface RemoteWorkspaceSource {
  id: string;
  name: string;
  profiles: readonly { id: string; workspaceId: string }[];
}

/**
 * The workspace a profile key belongs to, for the phone's workspace switcher.
 * Empty id and name when no workspace lists the profile (the sidebar has not
 * loaded yet): the phone then files the terminal under "no workspace".
 */
export function remoteWorkspaceOf(
  groups: readonly RemoteWorkspaceSource[],
  profileKey: string,
): { workspaceId: string; workspaceName: string } {
  for (const group of groups) {
    if (group.profiles.some((p) => `${p.workspaceId}:${p.id}` === profileKey)) {
      return { workspaceId: group.id, workspaceName: group.name };
    }
  }
  return { workspaceId: "", workspaceName: "" };
}

/** Where a session this window declared lives: the profile on screen, or a stashed one. */
export type RemoteTerminalLocation<P> =
  | { where: "active"; pane: P }
  | { where: "stashed"; profileKey: string; pane: P };

/**
 * The pane a forwarded `close` names, looked up again in what this window has
 * open now. Null when the session is not one of its panes: the request is then
 * refused, never applied to anything else.
 */
export function locateRemoteTerminal<P extends { sessionId: string }>(
  sessionId: string,
  activePanes: readonly P[],
  background: readonly { workspaceId: string; profileId: string; pane: P }[],
): RemoteTerminalLocation<P> | null {
  if (!sessionId) return null;
  const active = activePanes.find((p) => p.sessionId === sessionId);
  if (active) return { where: "active", pane: active };
  const stashed = background.find((b) => b.pane.sessionId === sessionId);
  if (!stashed) return null;
  return {
    where: "stashed",
    profileKey: `${stashed.workspaceId}:${stashed.profileId}`,
    pane: stashed.pane,
  };
}
