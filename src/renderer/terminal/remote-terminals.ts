import type {
  RemoteTerminalAgentStatus,
  RemoteTerminalInfo,
  RemoteTerminalPreview,
} from "../../shared/remote-protocol";
import type { PaneInfo } from "./split-tree";

type RemotePane = Pick<PaneInfo, "id" | "tool" | "sessionId" | "cwd" | "title" | "autoTitle">;

export interface RemoteTerminalProfile {
  /** `${workspaceId}:${profileId}` */
  profileKey: string;
  profileName: string;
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
      if (!pane.sessionId || seen.has(pane.sessionId)) continue;
      seen.add(pane.sessionId);
      const info: RemoteTerminalInfo = {
        sessionId: pane.sessionId,
        label: profile.labels?.[pane.id] ?? fallback[pane.id] ?? pane.tool,
        tool: pane.tool,
        cwd: pane.cwd,
        profileKey: profile.profileKey,
        profileName: profile.profileName,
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
