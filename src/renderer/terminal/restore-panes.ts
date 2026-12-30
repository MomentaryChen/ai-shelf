import { keepTaskLink } from "../tasks/task-utils";
import { normalizePaneTitle } from "../utils/pane-label";
import type { SavedPaneSlot } from "./layout-serialize";
import { losesPaneIdentity } from "./pane-spawn-commit";
import { collectPanes, findPane, mapPanesInTree, type LayoutNode, type PaneInfo } from "./split-tree";

/**
 * Restoring saved panes. A slot that cannot start becomes a placeholder pane
 * (`restoreFailed`) in the layout instead of being dropped, so every writer of the
 * snapshot saves it again like any other pane until the user closes it.
 */

export interface RestoreSpawner {
  /** Start a PTY (may fall back to a plain shell in the same folder). */
  spawn: (tool: string, cwd: string, resumeAgentSessionId?: string) => Promise<PaneInfo | null>;
  kill: (sessionId: string) => void;
}

async function spawnKeepingIdentity(
  prev: Pick<PaneInfo, "tool" | "agentSessionId" | "taskId">,
  cwd: string,
  { spawn, kill }: RestoreSpawner,
): Promise<PaneInfo | null> {
  const next = await spawn(prev.tool, cwd, prev.agentSessionId);
  if (!next || !losesPaneIdentity(prev, next)) return next;
  kill(next.sessionId);
  return null;
}

/** Start one saved slot; a placeholder holding everything the slot had when it cannot. */
export async function restoreSavedSlot(
  slot: SavedPaneSlot,
  defaultCwd: string,
  spawner: RestoreSpawner,
  newId: () => string = () => crypto.randomUUID(),
): Promise<PaneInfo> {
  const title = normalizePaneTitle(slot.title ?? "");
  const named = title ? { title } : {};
  const pane = await spawnKeepingIdentity(slot, slot.cwd?.trim() || defaultCwd, spawner);
  if (pane) return { ...pane, ...named, ...keepTaskLink(slot, pane) };
  const id = `restore-failed-${newId()}`;
  return {
    id,
    sessionId: id,
    tool: slot.tool,
    cwd: slot.cwd ?? "",
    ...named,
    ...(slot.agentSessionId ? { agentSessionId: slot.agentSessionId } : {}),
    ...(slot.taskId ? { taskId: slot.taskId } : {}),
    restoreFailed: true,
  };
}

/**
 * Restart panes whose PTY is gone from the main process (after a crash, or an exit
 * while the profile was off screen). Panes that cannot start are marked
 * `restoreFailed` and keep their identity. Panes for which `isRespawning` is true are
 * left alone: another restart already owns them, a second one would double the process.
 *
 * `read` returns the layout as it is now. Changes made to it during the awaits are kept:
 * a pane closed meanwhile stays closed and its new PTY is killed. Null = no pane left.
 */
export async function reconcileDeadPanes(
  read: () => LayoutNode | null,
  spawner: RestoreSpawner & {
    isAlive: (sessionId: string) => Promise<boolean>;
    isRespawning: (paneId: string) => boolean;
  },
): Promise<LayoutNode | null> {
  const isOpen = (pane: PaneInfo) => findPane(read(), pane.id)?.sessionId === pane.sessionId;
  /** By pane id: the dead pane and its new PTY (null = could not start). */
  const restarted = new Map<string, { dead: PaneInfo; next: PaneInfo | null }>();
  for (const pane of collectPanes(read())) {
    if (pane.restoreFailed || spawner.isRespawning(pane.id)) continue;
    if (await spawner.isAlive(pane.sessionId)) continue;
    if (!isOpen(pane) || spawner.isRespawning(pane.id)) continue;
    spawner.kill(pane.sessionId);
    restarted.set(pane.id, {
      dead: pane,
      next: await spawnKeepingIdentity(pane, pane.cwd, spawner),
    });
  }
  for (const [id, { dead, next }] of restarted) {
    if (isOpen(dead)) continue;
    if (next) spawner.kill(next.sessionId);
    restarted.delete(id);
  }
  const layout = read();
  if (!layout || restarted.size === 0) return layout;
  return mapPanesInTree(layout, (p) => {
    const hit = restarted.get(p.id);
    if (!hit) return p;
    if (!hit.next) return { ...p, restoreFailed: true };
    return {
      ...hit.next,
      id: p.id,
      cwd: p.cwd || hit.next.cwd,
      title: p.title,
      ...keepTaskLink(p, hit.next),
    };
  });
}

/**
 * Saving "the layout on screen" (quit, unmount, sidebar) while a profile is still
 * being activated would store its not-yet-restored, empty layout over the snapshot.
 */
export function canPersistLiveLayout(layout: LayoutNode | null, activating: boolean): boolean {
  return layout !== null || !activating;
}
