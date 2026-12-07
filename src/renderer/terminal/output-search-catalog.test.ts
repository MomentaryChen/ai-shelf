import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PtySessionSearchHit } from "../../shared/pty-output-search.js";
import {
  collectOutputSearchTargets,
  outputSearchRows,
  type OutputSearchProfilePanes,
} from "./output-search-catalog.js";
import type { PaneInfo } from "./split-tree.js";

function pane(partial: Pick<PaneInfo, "id" | "sessionId" | "tool"> & Partial<PaneInfo>): PaneInfo {
  return { cwd: "", ...partial };
}

const profiles: OutputSearchProfilePanes[] = [
  {
    workspaceId: "w1",
    profileId: "p1",
    profileName: "Alpha",
    groupName: "Work",
    panes: [
      pane({ id: "a", sessionId: "s-a", tool: "claude", title: "api" }),
      pane({ id: "b", sessionId: "s-b", tool: "claude" }),
      pane({ id: "c", sessionId: "s-b", tool: "claude", title: "dup" }),
    ],
  },
  {
    workspaceId: "w2",
    profileId: "p2",
    profileName: "Beta",
    groupName: "Home",
    panes: [pane({ id: "d", sessionId: "s-d", tool: "claude", title: "notes" })],
  },
];

describe("collectOutputSearchTargets", () => {
  it("lists profile and pane, numbers untitled panes, and drops duplicate sessions", () => {
    const targets = collectOutputSearchTargets(profiles);
    assert.deepEqual(
      targets.map((t) => [t.profileName, t.paneLabel, t.sessionId]),
      [
        ["Alpha", "api", "s-a"],
        ["Alpha", "Claude", "s-b"],
        ["Beta", "notes", "s-d"],
      ],
    );
  });
});

describe("outputSearchRows", () => {
  it("keeps the profile and pane on each hit and skips unknown sessions", () => {
    const targets = collectOutputSearchTargets(profiles);
    const hits: PtySessionSearchHit[] = [
      {
        sessionId: "s-d",
        lineCount: 4,
        line: 2,
        col: 1,
        size: 3,
        lineText: "xfoo y",
        before: "x",
        after: " y",
      },
      {
        sessionId: "gone",
        lineCount: 1,
        line: 0,
        col: 0,
        size: 1,
        lineText: "z",
        before: "",
        after: "",
      },
    ];
    const rows = outputSearchRows(targets, hits);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.profileName, "Beta");
    assert.equal(rows[0]?.paneLabel, "notes");
    assert.equal(rows[0]?.paneId, "d");
    assert.equal(rows[0]?.matchText, "foo");
    assert.equal(rows[0]?.key, "s-d:2:1:3");
  });
});
