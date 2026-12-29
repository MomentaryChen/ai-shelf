import type {
  RemoteCreateTerminalRequest,
  RemoteLaunchProfileInfo,
} from "../../shared/remote-protocol";

/** As much of a profile group (workspace) as the offer needs. */
export interface RemoteLaunchGroup {
  id: string;
  name: string;
  profiles: readonly RemoteLaunchSourceProfile[];
}

export interface RemoteLaunchSourceProfile {
  id: string;
  workspaceId: string;
  name: string;
  accentColor: string | null;
  defaultTool: string;
}

export interface RemoteLaunchTool {
  tool: string;
  label: string;
}

/**
 * What this window tells the main process a paired phone may start: every
 * profile in the sidebar, each with the tools the app itself would let the
 * user add a pane with (plain shell plus the installed CLIs). `defaultToolFor`
 * is what the profile's own "new terminal" button starts.
 */
export function buildRemoteLaunchOptions(
  groups: readonly RemoteLaunchGroup[],
  tools: readonly RemoteLaunchTool[],
  defaultToolFor: (profile: RemoteLaunchSourceProfile) => string,
): RemoteLaunchProfileInfo[] {
  if (tools.length === 0) return [];
  const out: RemoteLaunchProfileInfo[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const profile of group.profiles) {
      const profileKey = `${profile.workspaceId}:${profile.id}`;
      if (seen.has(profileKey)) continue;
      seen.add(profileKey);
      const wanted = defaultToolFor(profile);
      const fallback = tools.some((t) => t.tool === wanted) ? wanted : tools[0]?.tool;
      out.push({
        profileKey,
        profileName: profile.name,
        groupId: group.id,
        groupName: group.name,
        accentColor: profile.accentColor,
        launchers: tools.map((t) => ({
          tool: t.tool,
          label: t.label,
          isDefault: t.tool === fallback,
        })),
      });
    }
  }
  return out;
}

/**
 * The profile and tool a forwarded request names, looked up again in what
 * this window offers now. Null when either is no longer offered: the request
 * is then refused, never run with a tool or profile the window did not list.
 */
export function resolveRemoteCreateRequest<P extends RemoteLaunchSourceProfile>(
  request: Pick<RemoteCreateTerminalRequest, "profileKey" | "tool">,
  profiles: readonly P[],
  tools: readonly RemoteLaunchTool[],
): { profile: P; tool: string } | null {
  const profile = profiles.find((p) => `${p.workspaceId}:${p.id}` === request.profileKey);
  const tool = tools.find((t) => t.tool === request.tool);
  return profile && tool ? { profile, tool: tool.tool } : null;
}
