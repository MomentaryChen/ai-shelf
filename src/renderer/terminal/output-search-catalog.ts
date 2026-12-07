import type { PtySessionSearchHit } from "../../shared/pty-output-search";
import { paneDisplayLabels } from "../utils/pane-label";
import type { PaneInfo } from "./split-tree";

/** One live pane whose output record can be searched. */
export interface OutputSearchTarget {
  workspaceId: string;
  profileId: string;
  profileName: string;
  groupName: string;
  paneId: string;
  paneLabel: string;
  sessionId: string;
}

export interface OutputSearchProfilePanes {
  workspaceId: string;
  profileId: string;
  profileName: string;
  groupName: string;
  panes: readonly PaneInfo[];
}

/**
 * Live panes across profiles, active profile first. Labels match the sidebar
 * ("Shell 1", "Shell 2"). The same session is listed once.
 */
export function collectOutputSearchTargets(
  profiles: readonly OutputSearchProfilePanes[],
): OutputSearchTarget[] {
  const out: OutputSearchTarget[] = [];
  const seen = new Set<string>();
  for (const profile of profiles) {
    const labels = paneDisplayLabels(profile.panes);
    for (const pane of profile.panes) {
      if (!pane.sessionId || seen.has(pane.sessionId)) continue;
      seen.add(pane.sessionId);
      out.push({
        workspaceId: profile.workspaceId,
        profileId: profile.profileId,
        profileName: profile.profileName,
        groupName: profile.groupName,
        paneId: pane.id,
        paneLabel: labels[pane.id] ?? pane.tool,
        sessionId: pane.sessionId,
      });
    }
  }
  return out;
}

export interface OutputSearchRow extends OutputSearchTarget {
  key: string;
  line: number;
  col: number;
  size: number;
  lineText: string;
  before: string;
  after: string;
  matchText: string;
  lineCount: number;
}

/** Attach each hit to the profile and pane that owns its session. */
export function outputSearchRows(
  targets: readonly OutputSearchTarget[],
  hits: readonly PtySessionSearchHit[],
): OutputSearchRow[] {
  const bySession = new Map(targets.map((t) => [t.sessionId, t]));
  const rows: OutputSearchRow[] = [];
  for (const hit of hits) {
    const target = bySession.get(hit.sessionId);
    if (!target) continue;
    rows.push({
      ...target,
      key: `${hit.sessionId}:${hit.line}:${hit.col}:${hit.size}`,
      line: hit.line,
      col: hit.col,
      size: hit.size,
      lineText: hit.lineText,
      before: hit.before,
      after: hit.after,
      matchText: hit.lineText.slice(hit.col, hit.col + hit.size),
      lineCount: hit.lineCount,
    });
  }
  return rows;
}
