import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  commitSpawnedPane,
  insertSpawnedPane,
  respawnPaneInHost,
  type PaneSpawnHost,
} from "./pane-spawn-commit.js";
import {
  collectPanes,
  findPane,
  removePaneFromTree,
  splitPaneInTree,
  type LayoutNode,
  type PaneInfo,
} from "./split-tree.js";

const pane = (id: string, extra: Partial<PaneInfo> = {}): PaneInfo => ({
  id,
  tool: "claude",
  sessionId: `s-${id}`,
  cwd: "/work",
  ...extra,
});
const leaf = (p: PaneInfo): LayoutNode => ({ kind: "pane", pane: p });
const ids = (layout: LayoutNode | null | undefined) => collectPanes(layout ?? null).map((p) => p.id);

/** Profiles with a live layout each; one is on screen, the rest are stashed. */
function workspace(layouts: Record<string, LayoutNode | null>) {
  const state = { layouts, active: Object.keys(layouts)[0]!, killed: [] as string[] };
  const activations = new Map<string, Promise<void>>();
  const host = (profileId: string): PaneSpawnHost => ({
    kill: (sessionId) => state.killed.push(sessionId),
    settle: async () => {
      await activations.get(profileId);
    },
    read: () => state.layouts[profileId],
    write: (update) => {
      state.layouts[profileId] = update(state.layouts[profileId] ?? null);
    },
  });
  return { state, activations, host };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("commitSpawnedPane", () => {
  const add = (p: PaneInfo, target?: string, max = 8) => (prev: LayoutNode | null) =>
    insertSpawnedPane(prev, p, [target], "horizontal", max);

  it("puts the pane in the profile it was started for after a switch mid-spawn", async () => {
    const { state, host } = workspace({ a: leaf(pane("a1")), b: leaf(pane("b1")) });
    const target = host("a");
    state.active = "b";
    assert.equal(await commitSpawnedPane(target, "s-new", add(pane("new"), "a1")), true);
    assert.deepEqual(ids(state.layouts.a), ["a1", "new"]);
    assert.deepEqual(ids(state.layouts.b), ["b1"]);
    assert.deepEqual(state.killed, []);
  });

  it("waits for an activation in flight, which would overwrite the edit", async () => {
    const { state, activations, host } = workspace({ a: leaf(pane("a1")) });
    const activation = deferred<void>();
    activations.set("a", activation.promise);
    const done = commitSpawnedPane(host("a"), "s-new", add(pane("new"), "a1"));
    state.layouts.a = leaf(pane("a1", { sessionId: "s-a1-restarted" }));
    activation.resolve();
    assert.equal(await done, true);
    assert.deepEqual(collectPanes(state.layouts.a!).map((p) => p.sessionId), [
      "s-a1-restarted",
      "s-new",
    ]);
  });

  it("falls back to an existing pane when the target is missing", async () => {
    const { state, host } = workspace({ a: leaf(pane("a1")) });
    assert.equal(await commitSpawnedPane(host("a"), "s-new", add(pane("new"), "other")), true);
    assert.deepEqual(ids(state.layouts.a), ["a1", "new"]);
  });

  it("starts the layout when the profile has no pane left", async () => {
    const { state, host } = workspace({ a: null });
    assert.equal(await commitSpawnedPane(host("a"), "s-new", add(pane("new"), "a1")), true);
    assert.deepEqual(ids(state.layouts.a), ["new"]);
  });

  it("kills the PTY when the profile was deleted or is full", async () => {
    const { state, host } = workspace({ a: leaf(pane("a1")) });
    assert.equal(await commitSpawnedPane(host("gone"), "s-new", add(pane("new"))), false);
    assert.equal(await commitSpawnedPane(host("a"), "s-new2", add(pane("new2"), "a1", 1)), false);
    assert.deepEqual(state.killed, ["s-new", "s-new2"]);
    assert.deepEqual(ids(state.layouts.a), ["a1"]);
  });
});

describe("respawnPaneInHost", () => {
  const victim = pane("a1", { agentSessionId: "conv", taskId: "task", title: "Mine" });
  const tree = () => splitPaneInTree(leaf(victim), "a1", "horizontal", pane("a2"));

  it("replaces the pane in its own profile after a switch, keeping its links", async () => {
    const { state, host } = workspace({ a: tree(), b: leaf(pane("b1")) });
    const spawned = deferred<PaneInfo | null>();
    const done = respawnPaneInHost(host("a"), victim, "/work", () => spawned.promise);
    state.active = "b";
    spawned.resolve(pane("new", { agentSessionId: "conv" }));
    assert.equal(await done, "ok");
    const got = findPane(state.layouts.a!, "a1")!;
    assert.equal(got.sessionId, "s-new");
    assert.equal(got.agentSessionId, "conv");
    assert.equal(got.taskId, "task");
    assert.equal(got.title, "Mine");
    assert.deepEqual(ids(state.layouts.b), ["b1"]);
    assert.deepEqual(state.killed, ["s-a1"]);
  });

  it("kills the new PTY when the pane was closed while it started", async () => {
    const { state, host } = workspace({ a: tree() });
    const spawned = deferred<PaneInfo | null>();
    const done = respawnPaneInHost(host("a"), victim, "/work", () => spawned.promise);
    state.layouts.a = removePaneFromTree(state.layouts.a!, "a1");
    spawned.resolve(pane("new", { agentSessionId: "conv" }));
    assert.equal(await done, "gone");
    assert.deepEqual(ids(state.layouts.a), ["a2"]);
    assert.deepEqual(state.killed, ["s-a1", "s-new"]);
  });

  it("kills the new PTY when another restart already gave the pane one", async () => {
    const { state, host } = workspace({ a: tree() });
    const result = await respawnPaneInHost(host("a"), victim, "/work", async () => {
      state.layouts.a = leaf({ ...victim, sessionId: "s-other" });
      return pane("new", { agentSessionId: "conv" });
    });
    assert.equal(result, "gone");
    assert.equal(findPane(state.layouts.a!, "a1")!.sessionId, "s-other");
    assert.deepEqual(state.killed, ["s-a1", "s-new"]);
  });

  it("keeps the pane when nothing starts, or only a shell without its conversation", async () => {
    for (const next of [null, pane("sh", { tool: "shell" })]) {
      const { state, host } = workspace({ a: tree() });
      const result = await respawnPaneInHost(host("a"), victim, "/work", async () => next);
      assert.equal(result, "failed");
      assert.deepEqual(findPane(state.layouts.a!, "a1"), { ...victim, restoreFailed: true });
      assert.deepEqual(state.killed, next ? ["s-a1", "s-sh"] : ["s-a1"]);
    }
  });

  it("clears the placeholder mark when a retry works", async () => {
    const failed = { ...victim, restoreFailed: true };
    const { state, host } = workspace({ a: leaf(failed) });
    const next = pane("new", { agentSessionId: "conv" });
    assert.equal(await respawnPaneInHost(host("a"), failed, "/work", async () => next), "ok");
    assert.equal(findPane(state.layouts.a!, "a1")!.restoreFailed, undefined);
    assert.deepEqual(state.killed, []);
  });
});
