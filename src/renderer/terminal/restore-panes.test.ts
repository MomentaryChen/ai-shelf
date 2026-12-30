import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deserializeLayout, serializeLayout, type SavedPaneSlot } from "./layout-serialize.js";
import {
  canPersistLiveLayout,
  reconcileDeadPanes,
  restoreSavedSlot,
  type RestoreSpawner,
} from "./restore-panes.js";
import {
  collectPanes,
  findPane,
  mapPanesInTree,
  removePaneFromTree,
  splitPaneInTree,
  type LayoutNode,
  type PaneInfo,
} from "./split-tree.js";

const slots: SavedPaneSlot[] = [
  { tool: "shell", cwd: "/ok" },
  { tool: "claude", cwd: "/missing", title: "API", agentSessionId: "conv", taskId: "task" },
  { tool: "shell", cwd: "/ok2" },
];
const saved = {
  kind: "split" as const,
  id: "root",
  direction: "horizontal" as const,
  ratio: 0.3,
  first: { kind: "pane" as const, index: 0 },
  second: {
    kind: "split" as const,
    id: "right",
    direction: "vertical" as const,
    ratio: 0.6,
    first: { kind: "pane" as const, index: 1 },
    second: { kind: "pane" as const, index: 2 },
  },
};

/** Folder "/missing" does not exist: neither the tool nor the shell fallback starts there. */
function spawner(override?: RestoreSpawner["spawn"]) {
  let n = 0;
  const killed: string[] = [];
  const spawn: RestoreSpawner["spawn"] =
    override ??
    (async (tool, cwd, resume) => {
      if (cwd === "/missing") return null;
      n += 1;
      return {
        id: `p${n}`,
        sessionId: `s${n}`,
        tool,
        cwd,
        ...(resume ? { agentSessionId: resume } : {}),
      };
    });
  return { spawn, kill: (s: string) => void killed.push(s), killed };
}

async function restoreAll(): Promise<LayoutNode> {
  const sp = spawner();
  const panes: PaneInfo[] = [];
  for (const slot of slots) panes.push(await restoreSavedSlot(slot, "/home", sp));
  return deserializeLayout(saved, panes)!;
}

describe("partial restore, then persist", () => {
  it("saves the failed slot and the split tree unchanged", async () => {
    const layout = await restoreAll();
    assert.deepEqual(
      collectPanes(layout).map((p) => Boolean(p.restoreFailed)),
      [false, true, false],
    );
    assert.deepEqual(serializeLayout(layout), { layout: saved, panes: slots });
  });

  it("keeps the failed slot through later edits, until the user closes it", async () => {
    let layout = await restoreAll();
    const [first, failed, last] = collectPanes(layout);
    layout = mapPanesInTree(layout, (p) => (p.id === first!.id ? { ...p, title: "New" } : p));
    layout = removePaneFromTree(layout, last!.id)!;
    layout = splitPaneInTree(layout, first!.id, "horizontal", {
      id: "added",
      sessionId: "s-added",
      tool: "shell",
      cwd: "/added",
    });
    assert.deepEqual(serializeLayout(layout).panes, [
      { tool: "shell", cwd: "/ok", title: "New" },
      { tool: "shell", cwd: "/added" },
      slots[1],
    ]);
    layout = removePaneFromTree(layout, failed!.id)!;
    assert.deepEqual(
      serializeLayout(layout).panes.map((p) => p.cwd),
      ["/ok", "/added"],
    );
  });

  it("does not trade a saved conversation for the shell fallback", async () => {
    const sp = spawner(async () => ({ id: "sh", sessionId: "s-sh", tool: "shell", cwd: "/x" }));
    const pane = await restoreSavedSlot(slots[1]!, "/home", sp, () => "1");
    assert.deepEqual(sp.killed, ["s-sh"]);
    assert.deepEqual(serializeLayout({ kind: "pane", pane }).panes, [slots[1]]);
    // Nothing to lose without a conversation or task: the shell is kept.
    const plain = await restoreSavedSlot({ tool: "claude", cwd: "/x" }, "/home", sp);
    assert.equal(plain.sessionId, "s-sh");
  });

  it("does not save the empty layout of a profile that is still being opened", () => {
    assert.equal(canPersistLiveLayout(null, true), false);
    assert.equal(canPersistLiveLayout(null, false), true);
    assert.equal(canPersistLiveLayout({ kind: "pane", pane: {} as PaneInfo }, true), true);
  });
});

describe("reconcileDeadPanes", () => {
  const a: PaneInfo = { id: "a", sessionId: "s-a", tool: "claude", cwd: "/ok", agentSessionId: "conv", taskId: "task", title: "A" };
  const b: PaneInfo = { id: "b", sessionId: "s-b", tool: "shell", cwd: "/ok" };
  const tree = () => splitPaneInTree({ kind: "pane", pane: a }, "a", "horizontal", b);
  const dead = { isAlive: async (s: string) => s === "s-b", isRespawning: () => false };

  it("restarts only dead panes and keeps their identity", async () => {
    const layout = tree();
    const next = (await reconcileDeadPanes(() => layout, { ...spawner(), ...dead }))!;
    assert.deepEqual(collectPanes(next), [{ ...a, sessionId: "s1" }, b]);
  });

  it("marks a pane whose folder is unreachable instead of replacing it", async () => {
    const layout = mapPanesInTree(tree(), (p) => (p.id === "a" ? { ...p, cwd: "/missing" } : p));
    const next = (await reconcileDeadPanes(() => layout, { ...spawner(), ...dead }))!;
    assert.deepEqual(findPane(next, "a"), { ...a, cwd: "/missing", restoreFailed: true });
  });

  it("kills the new PTY of a pane closed while it started", async () => {
    let layout: LayoutNode | null = tree();
    const sp = spawner(async () => {
      layout = removePaneFromTree(layout, "a");
      return { ...a, id: "new", sessionId: "s-new" };
    });
    const next = await reconcileDeadPanes(() => layout, { ...sp, ...dead });
    assert.deepEqual(sp.killed, ["s-a", "s-new"]);
    assert.deepEqual(collectPanes(next), [b]);
  });

  it("kills the new PTY when the whole profile is gone", async () => {
    let layout: LayoutNode | null = { kind: "pane", pane: a };
    const sp = spawner(async () => {
      layout = null;
      return { ...a, id: "new", sessionId: "s-new" };
    });
    assert.equal(await reconcileDeadPanes(() => layout, { ...sp, ...dead }), null);
    assert.deepEqual(sp.killed, ["s-a", "s-new"]);
  });

  it("leaves a pane alone while its own restart runs, and placeholders", async () => {
    const layout = mapPanesInTree(tree(), (p) => (p.id === "b" ? { ...p, restoreFailed: true } : p));
    const sp = spawner();
    const next = await reconcileDeadPanes(() => layout, {
      ...sp,
      isAlive: async () => false,
      isRespawning: (id) => id === "a",
    });
    assert.equal(next, layout);
    assert.deepEqual(sp.killed, []);
  });
});
