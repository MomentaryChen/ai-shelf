import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProfileForest } from "../types.js";
import type { LayoutNode, PaneInfo } from "./split-tree.js";
import {
  buildDisplayLayout,
  shouldShowSavedTerminalPreview,
  withProfilePaneCount,
} from "./profile-pane-display.js";

function pane(id: string): PaneInfo {
  return { id, tool: "shell", sessionId: `s-${id}`, cwd: "/tmp" };
}

describe("buildDisplayLayout", () => {
  it("returns null when every pane is minimized", () => {
    const a = pane("a");
    const b = pane("b");
    const layout: LayoutNode = {
      kind: "split",
      id: "split-1",
      direction: "horizontal",
      ratio: 0.5,
      first: { kind: "pane", pane: a },
      second: { kind: "pane", pane: b },
    };
    assert.equal(buildDisplayLayout(layout, new Set(["a", "b"]), "a"), null);
  });

  it("returns null when layout is empty", () => {
    assert.equal(buildDisplayLayout(null, new Set(), null), null);
  });
});

describe("shouldShowSavedTerminalPreview", () => {
  it("hides saved terminals on the active profile after all live panes are gone", () => {
    assert.equal(shouldShowSavedTerminalPreview(0, true), false);
  });

  it("keeps a restore preview for inactive profiles with no live panes", () => {
    assert.equal(shouldShowSavedTerminalPreview(0, false), true);
  });

  it("does not use the saved preview while live panes exist", () => {
    assert.equal(shouldShowSavedTerminalPreview(2, false), false);
    assert.equal(shouldShowSavedTerminalPreview(1, true), false);
  });
});

describe("withProfilePaneCount", () => {
  const profile = (id: string, paneCount: number) => ({
    id,
    workspaceId: "w",
    name: id,
    defaultCwd: "",
    defaultTool: "shell",
    broadcastInput: false,
    accentColor: null,
    remote: null,
    paneCount,
    terminals: Array.from({ length: paneCount }, () => ({ tool: "shell", cwd: "/tmp" })),
    savedCommands: [],
    updatedAt: null,
  });
  const forest = (): ProfileForest => ({
    groups: [
      {
        id: "g",
        name: "G",
        profileCount: 2,
        updatedAt: null,
        profiles: [profile("a", 1), profile("b", 2)],
      },
    ],
    lastActiveGroupId: null,
    lastActiveProfileId: null,
    lastActiveByGroup: {},
  });

  it("drops the saved rows of a profile whose last pane closed, and no other's", () => {
    const before = forest();
    const [a, b] = withProfilePaneCount(before, "b", 0).groups[0]!.profiles;
    assert.equal(a, before.groups[0]!.profiles[0]);
    assert.equal(b!.paneCount, 0);
    assert.deepEqual(b!.terminals, []);
  });

  it("keeps the saved rows while panes are left", () => {
    const b = withProfilePaneCount(forest(), "b", 1).groups[0]!.profiles[1]!;
    assert.equal(b.paneCount, 1);
    assert.equal(b.terminals.length, 2);
  });

  it("returns the same forest when nothing changes", () => {
    const before = forest();
    assert.equal(withProfilePaneCount(before, "b", 2), before);
    assert.equal(withProfilePaneCount(before, "gone", 0), before);
    const empty = withProfilePaneCount(before, "b", 0);
    assert.equal(withProfilePaneCount(empty, "b", 0), empty);
  });
});
