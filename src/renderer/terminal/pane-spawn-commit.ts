import { keepTaskLink } from "../tasks/task-utils";
import {
  collectPanes,
  equalizeRunAroundPane,
  findPane,
  mapPanesInTree,
  splitPaneInTree,
  type LayoutNode,
  type PaneInfo,
  type SplitDirection,
} from "./split-tree";

/**
 * Starting a PTY is async, and the user can switch, close or delete things
 * meanwhile. These helpers put the finished PTY into the profile it was started
 * for, on screen or stashed, or kill it: a live PTY is never left without a pane.
 */

/** Pure layout edit; null = the pane has no place there (any more). May run more than once. */
export type LayoutUpdate = (layout: LayoutNode | null) => LayoutNode | null;

/** One profile's live layout, wherever it is (on screen or stashed). */
export interface PaneSpawnHost {
  /** Resolves once no activation of the profile is in flight (one would overwrite an edit). */
  settle: () => Promise<void>;
  /** The live layout now (null = no panes); undefined = the profile was deleted. */
  read: () => LayoutNode | null | undefined;
  /** Apply `update`; if the layout moved on and it is refused after all, kill `sessionId`. */
  write: (update: LayoutUpdate, sessionId: string) => void;
  kill: (sessionId: string) => void;
}

/** Commit a started PTY through `update`, or kill it. True when it has a pane. */
export async function commitSpawnedPane(
  host: PaneSpawnHost,
  sessionId: string,
  update: LayoutUpdate,
): Promise<boolean> {
  await host.settle();
  const layout = host.read();
  const next = layout === undefined ? null : update(layout);
  if (!next || !collectPanes(next).some((p) => p.sessionId === sessionId)) {
    host.kill(sessionId);
    return false;
  }
  host.write(update, sessionId);
  return true;
}

/**
 * Add a new pane beside the first of `targetIds` that still exists, else beside
 * the first pane. Null when the layout is full.
 */
export function insertSpawnedPane(
  layout: LayoutNode | null,
  pane: PaneInfo,
  targetIds: readonly (string | null | undefined)[],
  direction: SplitDirection,
  maxPanes: number,
): LayoutNode | null {
  if (!layout) return { kind: "pane", pane };
  const panes = collectPanes(layout);
  if (panes.length >= maxPanes) return null;
  const targetId = targetIds.find((id) => id && findPane(layout, id)) ?? panes[0]!.id;
  return equalizeRunAroundPane(splitPaneInTree(layout, targetId, direction, pane), pane.id);
}

/**
 * Give `victim`'s pane its new PTY. Null when the pane was closed meanwhile, or
 * already runs another PTY (then two processes would hold one conversation).
 */
export function replaceRespawnedPane(
  layout: LayoutNode | null,
  victim: PaneInfo,
  next: PaneInfo,
  cwd: string,
): LayoutNode | null {
  const current = layout ? findPane(layout, victim.id) : null;
  if (!layout || current?.sessionId !== victim.sessionId) return null;
  return mapPanesInTree(layout, (p) =>
    p.id === victim.id
      ? { ...next, id: p.id, cwd: cwd || next.cwd, title: p.title, ...keepTaskLink(p, next) }
      : p,
  );
}

/**
 * Restart a pane: kill its PTY, start the new one, put it in the same pane.
 * - `ok`: the pane runs the new PTY.
 * - `failed`: it did not start (or only as a bare shell that would lose the pane's
 *   conversation / task). The pane becomes a `restoreFailed` placeholder.
 * - `gone`: the pane or its profile went away; the new PTY was killed.
 */
export async function respawnPaneInHost(
  host: PaneSpawnHost,
  victim: PaneInfo,
  cwd: string,
  spawn: () => Promise<PaneInfo | null>,
): Promise<"ok" | "failed" | "gone"> {
  // A placeholder has no PTY to end.
  if (!victim.restoreFailed) host.kill(victim.sessionId);
  const next = await spawn();
  if (next && !losesPaneIdentity(victim, next)) {
    const placed = await commitSpawnedPane(host, next.sessionId, (layout) =>
      replaceRespawnedPane(layout, victim, next, cwd),
    );
    return placed ? "ok" : "gone";
  }
  if (next) host.kill(next.sessionId);
  await host.settle();
  const layout = host.read();
  if (!layout || findPane(layout, victim.id)?.sessionId !== victim.sessionId) return "gone";
  host.write(
    (prev) =>
      prev &&
      mapPanesInTree(prev, (p) =>
        p.id === victim.id && p.sessionId === victim.sessionId ? { ...p, restoreFailed: true } : p,
      ),
    victim.sessionId,
  );
  return "failed";
}

/** True when `next` is the shell fallback of a pane that has a conversation or task to keep. */
export function losesPaneIdentity(
  prev: Pick<PaneInfo, "tool" | "agentSessionId" | "taskId">,
  next: Pick<PaneInfo, "tool">,
): boolean {
  return next.tool !== prev.tool && Boolean(prev.agentSessionId || prev.taskId);
}
