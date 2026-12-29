import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  RemoteLaunchProfile,
  RemotePreviewRun,
  RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import {
  ALL_WORKSPACES,
  ROW_SECONDARY_MAX_CHARS,
  buildHomeSections,
  buildWorkspaces,
  lastPreviewLine,
  launchProfilesIn,
  listPosition,
  parseWorkspaceChoice,
  resolveWorkspaceSelection,
  rowSecondaryText,
  serializeWorkspaceChoice,
  waitingElsewhere,
  type WorkspaceSelection,
} from "./home.js";

function terminal(sessionId: string, over: Partial<RemoteTerminalState> = {}): RemoteTerminalState {
  return {
    sessionId,
    label: sessionId,
    tool: "claude",
    cwd: "/home/me/projects/app",
    profileKey: "w:api",
    profileName: "api",
    workspaceId: "g1",
    workspaceName: "Work",
    accentColor: null,
    alive: true,
    cols: 80,
    rows: 24,
    exitCode: null,
    commandRunning: null,
    ...over,
  };
}

function offer(id: string, workspaceId: string, group: string): RemoteLaunchProfile {
  return {
    id,
    profileKey: `w:${id}`,
    name: id,
    group,
    workspaceId,
    accentColor: null,
    launchers: [{ id: "t", tool: "shell", label: "Shell", isDefault: true }],
  };
}

const one = (id: string): WorkspaceSelection => ({ kind: "one", id });
const waiting = { agentStatus: "waiting_input" } as const;
const home = {
  workspaceId: "g2",
  workspaceName: "Home",
  profileKey: "w:blog",
  profileName: "blog",
};

function line(...texts: string[]): RemotePreviewRun[] {
  return texts.map((text): RemotePreviewRun => [text, null, null]);
}

describe("buildWorkspaces", () => {
  it("lists the desktop's workspaces in sidebar order, empty ones included", () => {
    const workspaces = buildWorkspaces(
      [terminal("a", home), terminal("b"), terminal("c", { ...home, ...waiting })],
      [offer("api", "g1", "Work"), offer("blog", "g2", "Home"), offer("x", "g3", "Empty")],
    );
    assert.deepEqual(workspaces, [
      { id: "g1", name: "Work", count: 1, waiting: 0 },
      { id: "g2", name: "Home", count: 2, waiting: 1 },
      { id: "g3", name: "Empty", count: 0, waiting: 0 },
    ]);
  });

  it("adds a workspace only a terminal names, after the offered ones", () => {
    const workspaces = buildWorkspaces(
      [terminal("a", { workspaceId: "g9", workspaceName: "Late" })],
      [offer("api", "g1", "Work")],
    );
    assert.deepEqual(
      workspaces.map((w) => w.id),
      ["g1", "g9"],
    );
  });

  it("files terminals without a workspace under one unnamed entry", () => {
    const old = {
      workspaceId: undefined,
      workspaceName: undefined,
    } as unknown as RemoteTerminalState;
    const workspaces = buildWorkspaces(
      [terminal("a", old), terminal("b", { workspaceId: "", workspaceName: "" })],
      [],
    );
    assert.deepEqual(workspaces, [{ id: "", name: "", count: 2, waiting: 0 }]);
  });

  it("does not count an exited terminal as waiting", () => {
    const workspaces = buildWorkspaces([terminal("a", { ...waiting, alive: false })], []);
    assert.equal(workspaces[0]?.waiting, 0);
  });
});

describe("remembered workspace", () => {
  const workspaces = buildWorkspaces(
    [terminal("a", home)],
    [offer("api", "g1", "Work"), offer("blog", "g2", "Home")],
  );

  it("round-trips a choice through its stored form", () => {
    for (const choice of [ALL_WORKSPACES, one("g2"), one("all"), one("")]) {
      assert.deepEqual(parseWorkspaceChoice(serializeWorkspaceChoice(choice)), choice);
    }
  });

  it("reads nothing from an empty or foreign value", () => {
    for (const raw of [null, undefined, "", "g2", "ALL", `id:${"x".repeat(500)}`]) {
      assert.equal(parseWorkspaceChoice(raw), null);
    }
  });

  it("shows the remembered workspace while the desktop still has it", () => {
    assert.deepEqual(resolveWorkspaceSelection(one("g1"), workspaces), one("g1"));
    assert.deepEqual(resolveWorkspaceSelection(ALL_WORKSPACES, workspaces), ALL_WORKSPACES);
  });

  it("starts on the first workspace that has a terminal when nothing is remembered", () => {
    assert.deepEqual(resolveWorkspaceSelection(null, workspaces), one("g2"));
    const empty = buildWorkspaces([], [offer("api", "g1", "Work"), offer("blog", "g2", "Home")]);
    assert.deepEqual(resolveWorkspaceSelection(null, empty), one("g1"));
  });

  it("falls back the same way when the remembered workspace is gone", () => {
    assert.deepEqual(resolveWorkspaceSelection(one("deleted"), workspaces), one("g2"));
  });

  it("shows everything, whatever was remembered, when there is one workspace or none", () => {
    const single = buildWorkspaces([terminal("a")], [offer("api", "g1", "Work")]);
    assert.equal(single.length, 1);
    assert.deepEqual(resolveWorkspaceSelection(one("g2"), single), ALL_WORKSPACES);
    assert.deepEqual(resolveWorkspaceSelection(null, []), ALL_WORKSPACES);
  });

  it("counts the terminals waiting in the workspaces that are not on screen", () => {
    const busy = buildWorkspaces(
      [terminal("a", waiting), terminal("b", { ...home, ...waiting }), terminal("c", home)],
      [],
    );
    assert.equal(waitingElsewhere(busy, one("g1")), 1);
    assert.equal(waitingElsewhere(busy, one("g2")), 1);
    assert.equal(waitingElsewhere(busy, ALL_WORKSPACES), 0);
  });

  it("offers only the selected workspace's profiles for a new terminal", () => {
    const offers = [offer("api", "g1", "Work"), offer("blog", "g2", "Home")];
    assert.deepEqual(
      launchProfilesIn(offers, one("g2")).map((p) => p.id),
      ["blog"],
    );
    assert.equal(launchProfilesIn(offers, ALL_WORKSPACES).length, 2);
  });
});

describe("buildHomeSections", () => {
  const terminals = [
    terminal("a1"),
    terminal("a2", waiting),
    terminal("a3"),
    terminal("b1", home),
    terminal("c1", { profileKey: "w:web", profileName: "web" }),
    terminal("c2", { profileKey: "w:web", profileName: "web", ...waiting }),
    terminal("d1", { profileKey: "w:ops", profileName: "ops" }),
  ];
  const ids = (selection: WorkspaceSelection) =>
    buildHomeSections(terminals, selection).map((s) => [
      s.profileName,
      s.rows.map((r) => r.terminal.sessionId),
    ]);

  it("shows only the selected workspace, grouped by profile", () => {
    assert.deepEqual(ids(one("g2")), [["blog", ["b1"]]]);
    assert.deepEqual(ids(one("nope")), []);
  });

  it("lists every profile of the workspace, the ones with nothing open too", () => {
    // Sidebar order: ops, db, web, api; another workspace's profile is left out.
    const offers = [
      offer("ops", "g1", "Work"),
      offer("db", "g1", "Work"),
      offer("web", "g1", "Work"),
      offer("api", "g1", "Work"),
      offer("blog", "g2", "Home"),
    ];
    const sections = buildHomeSections(terminals, one("g1"), offers);
    assert.deepEqual(
      sections.map((s) => [s.profileKey, s.rows.length]),
      // Waiting first (web, api in sidebar order), then the rest in sidebar order.
      [
        ["w:web", 2],
        ["w:api", 3],
        ["w:ops", 1],
        ["w:db", 0],
      ],
    );
    assert.equal(sections[3]?.workspaceName, "Work");
    assert.deepEqual(
      buildHomeSections([], one("g2"), offers).map((s) => s.profileKey),
      ["w:blog"],
    );
  });

  it("puts waiting terminals first in a profile and keeps the desktop's order otherwise", () => {
    assert.deepEqual(ids(one("g1"))[0], ["api", ["a2", "a1", "a3"]]);
  });

  it("puts profiles with a waiting terminal first, the rest in the desktop's order", () => {
    assert.deepEqual(
      ids(one("g1")).map(([name]) => name),
      ["api", "web", "ops"],
    );
    assert.deepEqual(
      ids(ALL_WORKSPACES).map(([name]) => name),
      ["api", "web", "blog", "ops"],
    );
  });

  it("carries the state, the waiting count and the workspace name of each section", () => {
    const [api] = buildHomeSections(terminals, ALL_WORKSPACES);
    assert.equal(api?.waiting, 1);
    assert.equal(api?.workspaceName, "Work");
    assert.deepEqual(
      api?.rows.map((r) => r.kind),
      ["waiting", "idle", "idle"],
    );
  });

  it("keeps same-named profiles with different keys apart", () => {
    const sections = buildHomeSections(
      [
        terminal("a", { profileKey: "w1:p", profileName: "Default" }),
        terminal("b", { profileKey: "w2:p", profileName: "Default" }),
      ],
      ALL_WORKSPACES,
    );
    assert.equal(sections.length, 2);
  });
});

describe("row secondary text", () => {
  it("is the last line of the preview that says something", () => {
    const preview = {
      cols: 80,
      lines: [line("$ pnpm test"), line("  12 passing ", "(3s)"), line("   "), []],
    };
    assert.equal(lastPreviewLine(preview), "12 passing (3s)");
    assert.equal(rowSecondaryText(terminal("a", { preview })), "12 passing (3s)");
  });

  it("skips rules and box edges, and cuts a box's sides off the line it keeps", () => {
    const preview = {
      cols: 80,
      lines: [
        line("╭──────────────────────╮"),
        line("│ > Allow this edit?   │"),
        line("╰──────────────────────╯"),
        line("────────────────────────"),
        line("  | "),
      ],
    };
    assert.equal(lastPreviewLine(preview), "> Allow this edit?");
  });

  it("drops the bullet or tree mark a tool puts in front of a line, not a prompt", () => {
    assert.equal(
      lastPreviewLine({ cols: 80, lines: [line("  ⎿  Running… (12s)")] }),
      "Running… (12s)",
    );
    assert.equal(
      lastPreviewLine({ cols: 80, lines: [line("● Bash(pnpm test)")] }),
      "Bash(pnpm test)",
    );
    assert.equal(lastPreviewLine({ cols: 80, lines: [line("> fix the bug")] }), "> fix the bug");
    assert.equal(lastPreviewLine({ cols: 80, lines: [line("$ ls -la")] }), "$ ls -la");
  });

  it("keeps CJK text and caps a very long line", () => {
    assert.equal(
      lastPreviewLine({ cols: 80, lines: [line("要允許這次編輯嗎？")] }),
      "要允許這次編輯嗎？",
    );
    const long = lastPreviewLine({ cols: 500, lines: [line("x".repeat(900))] });
    assert.equal(long.length, ROW_SECONDARY_MAX_CHARS);
  });

  it("falls back to the working folder without a usable preview", () => {
    assert.equal(rowSecondaryText(terminal("a")), "…/projects/app");
    assert.equal(
      rowSecondaryText(terminal("a", { preview: { cols: 80, lines: [line("───"), []] } })),
      "…/projects/app",
    );
    assert.equal(
      rowSecondaryText(terminal("a", { cwd: "C:\\Users\\me\\work\\api" })),
      "…\\work\\api",
    );
    assert.equal(rowSecondaryText(terminal("a", { cwd: "" })), "");
  });

  it("survives a preview of the wrong shape", () => {
    const bad = {
      cols: 80,
      lines: [
        null,
        "text",
        [
          ["ok", null, null],
          [7, null, null],
        ],
      ],
    };
    assert.equal(lastPreviewLine(bad as never), "ok");
    assert.equal(lastPreviewLine({ cols: 80 } as never), "");
    assert.equal(lastPreviewLine(undefined), "");
  });
});

describe("listPosition", () => {
  const terminals = [
    terminal("a1"),
    terminal("a2", waiting),
    terminal("b1", home),
    terminal("c1", { profileKey: "w:web", profileName: "web" }),
  ];

  it("follows the list of the selected workspace, top to bottom", () => {
    // As listed: a2 (waiting), a1, then web's c1.
    assert.deepEqual(listPosition(terminals, one("g1"), "a1"), {
      index: 1,
      count: 3,
      prev: "a2",
      next: "c1",
    });
  });

  it("does not wrap at either end", () => {
    assert.equal(listPosition(terminals, one("g1"), "a2")?.prev, null);
    assert.equal(listPosition(terminals, one("g1"), "c1")?.next, null);
    assert.deepEqual(listPosition(terminals, one("g2"), "b1"), {
      index: 0,
      count: 1,
      prev: null,
      next: null,
    });
  });

  it("never leaves the selected workspace", () => {
    const order: string[] = [];
    let id: string | null = "a2";
    while (id) {
      order.push(id);
      id = listPosition(terminals, one("g1"), id)?.next ?? null;
    }
    assert.deepEqual(order, ["a2", "a1", "c1"]);
  });

  it("covers every workspace when all are shown", () => {
    assert.equal(listPosition(terminals, ALL_WORKSPACES, "b1")?.count, 4);
  });

  it("places a terminal outside the selected workspace among all terminals", () => {
    assert.equal(listPosition(terminals, one("g1"), "b1")?.count, 4);
  });

  it("is null for a terminal that is not listed", () => {
    assert.equal(listPosition(terminals, one("g1"), "gone"), null);
  });
});
