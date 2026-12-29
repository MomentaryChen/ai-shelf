import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import { buildShelves, layoutShelfRows, shelfPosition, swipeDirection } from "./shelves.js";

function terminal(overrides: Partial<RemoteTerminalState> = {}): RemoteTerminalState {
  return {
    sessionId: "s1",
    label: "Claude",
    tool: "claude",
    cwd: "/home/me/app",
    profileKey: "w1:p1",
    profileName: "Work",
    accentColor: null,
    alive: true,
    cols: 80,
    rows: 24,
    exitCode: null,
    commandRunning: null,
    ...overrides,
  };
}

const waiting = { agentStatus: "waiting_input" } as const;
const running = { agentStatus: "running" } as const;

function ids(shelf: { cards: { terminal: RemoteTerminalState; wide: boolean }[] }): string[] {
  return shelf.cards.map((card) => `${card.terminal.sessionId}${card.wide ? "*" : ""}`);
}

describe("buildShelves", () => {
  it("makes one shelf per profile", () => {
    const shelves = buildShelves([
      terminal({ sessionId: "a", profileKey: "w:1", profileName: "ai-shelf" }),
      terminal({ sessionId: "b", profileKey: "w:2", profileName: "optim", accentColor: "#f00" }),
      terminal({ sessionId: "c", profileKey: "w:1", profileName: "ai-shelf" }),
    ]);
    assert.deepEqual(
      shelves.map((s) => s.profileName),
      ["ai-shelf", "optim"],
    );
    assert.equal(shelves[1]?.accentColor, "#f00");
  });

  it("puts waiting terminals first on their shelf, each across both columns", () => {
    const [shelf] = buildShelves([
      terminal({ sessionId: "a", ...running }),
      terminal({ sessionId: "b", ...waiting }),
      terminal({ sessionId: "c", ...running }),
      terminal({ sessionId: "d", ...waiting }),
    ]);
    assert.ok(shelf);
    assert.deepEqual(ids(shelf), ["b*", "d*", "a", "c"]);
    assert.equal(shelf.waiting, 2);
  });

  it("gives an odd quiet terminal the whole last row", () => {
    const [three] = buildShelves([
      terminal({ sessionId: "a" }),
      terminal({ sessionId: "b" }),
      terminal({ sessionId: "c" }),
    ]);
    assert.ok(three);
    assert.deepEqual(ids(three), ["a", "b", "c*"]);

    const [one] = buildShelves([terminal({ sessionId: "a" })]);
    assert.ok(one);
    assert.deepEqual(ids(one), ["a*"]);
  });

  it("does not count an exited terminal as waiting", () => {
    const [shelf] = buildShelves([
      terminal({ sessionId: "a", ...running }),
      terminal({ sessionId: "b", ...waiting, alive: false }),
    ]);
    assert.ok(shelf);
    assert.deepEqual(ids(shelf), ["a", "b"]);
    assert.equal(shelf.cards[1]?.kind, "exited");
  });

  it("moves shelves with a waiting terminal to the top and keeps the rest in order", () => {
    const shelves = buildShelves([
      terminal({ sessionId: "a", profileKey: "1", profileName: "one" }),
      terminal({ sessionId: "b", profileKey: "2", profileName: "two" }),
      terminal({ sessionId: "c", profileKey: "3", profileName: "three", ...waiting }),
      terminal({ sessionId: "d", profileKey: "4", profileName: "four" }),
    ]);
    assert.deepEqual(
      shelves.map((s) => s.profileName),
      ["three", "one", "two", "four"],
    );
  });

  it("returns nothing for an empty list", () => {
    assert.deepEqual(buildShelves([]), []);
  });
});

describe("layoutShelfRows", () => {
  it("pairs neighbouring single-terminal shelves and leaves an odd one whole", () => {
    const rows = layoutShelfRows(
      buildShelves([
        terminal({ sessionId: "a", profileKey: "1", ...waiting }),
        terminal({ sessionId: "b", profileKey: "1" }),
        terminal({ sessionId: "c", profileKey: "2" }),
        terminal({ sessionId: "d", profileKey: "3" }),
        terminal({ sessionId: "e", profileKey: "4" }),
      ]),
    );
    assert.deepEqual(
      rows.map((row) =>
        row.kind === "pair" ? row.shelves.map((s) => s.profileKey) : row.shelf.profileKey,
      ),
      ["1", ["2", "3"], "4"],
    );
  });

  it("never pairs a shelf whose only terminal is waiting", () => {
    const rows = layoutShelfRows(
      buildShelves([
        terminal({ sessionId: "a", profileKey: "1", ...waiting }),
        terminal({ sessionId: "b", profileKey: "2" }),
      ]),
    );
    assert.deepEqual(
      rows.map((row) => row.kind),
      ["full", "full"],
    );
  });
});

describe("shelfPosition", () => {
  const list = [
    terminal({ sessionId: "a", profileKey: "1" }),
    terminal({ sessionId: "x", profileKey: "2" }),
    terminal({ sessionId: "b", profileKey: "1", ...waiting }),
    terminal({ sessionId: "c", profileKey: "1" }),
  ];

  it("walks the shelf in the desktop's order, whatever is waiting", () => {
    assert.deepEqual(shelfPosition(list, "b"), { index: 1, count: 3, prev: "a", next: "c" });
  });

  it("stops at both ends and never leaves the shelf", () => {
    assert.deepEqual(shelfPosition(list, "a"), { index: 0, count: 3, prev: null, next: "b" });
    assert.deepEqual(shelfPosition(list, "c"), { index: 2, count: 3, prev: "b", next: null });
    assert.deepEqual(shelfPosition(list, "x"), { index: 0, count: 1, prev: null, next: null });
  });

  it("is null for a terminal that is gone", () => {
    assert.equal(shelfPosition(list, "nope"), null);
  });
});

describe("swipeDirection", () => {
  it("goes to the next terminal when the finger moves left", () => {
    assert.equal(swipeDirection(-80, 5), 1);
    assert.equal(swipeDirection(80, -5), -1);
  });

  it("ignores short or slanted drags", () => {
    assert.equal(swipeDirection(-40, 0), 0);
    assert.equal(swipeDirection(-80, 40), 0);
    assert.equal(swipeDirection(0, 200), 0);
  });
});
