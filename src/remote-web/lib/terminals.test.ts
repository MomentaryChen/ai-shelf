import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import { countWaiting, groupTerminals, shortenCwd, terminalStatusKind } from "./terminals.js";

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

describe("groupTerminals", () => {
  it("groups by profile in first-seen order", () => {
    const groups = groupTerminals([
      terminal({ sessionId: "a", profileKey: "w:1", profileName: "Work" }),
      terminal({ sessionId: "b", profileKey: "w:2", profileName: "Play", accentColor: "#f00" }),
      terminal({ sessionId: "c", profileKey: "w:1", profileName: "Work" }),
    ]);
    assert.deepEqual(
      groups.map((g) => [g.profileName, g.terminals.map((t) => t.sessionId)]),
      [
        ["Work", ["a", "c"]],
        ["Play", ["b"]],
      ],
    );
    assert.equal(groups[1]?.accentColor, "#f00");
  });

  it("keeps same-named profiles from different workspaces apart", () => {
    const groups = groupTerminals([
      terminal({ sessionId: "a", profileKey: "w1:p", profileName: "Default" }),
      terminal({ sessionId: "b", profileKey: "w2:p", profileName: "Default" }),
    ]);
    assert.equal(groups.length, 2);
  });

  it("returns nothing for an empty list", () => {
    assert.deepEqual(groupTerminals([]), []);
  });
});

describe("terminalStatusKind", () => {
  it("reports exited over any agent status", () => {
    assert.equal(
      terminalStatusKind(terminal({ alive: false, agentStatus: "waiting_input" })),
      "exited",
    );
  });

  it("maps the agent statuses", () => {
    assert.equal(terminalStatusKind(terminal({ agentStatus: "waiting_input" })), "waiting");
    assert.equal(terminalStatusKind(terminal({ agentStatus: "running" })), "running");
    assert.equal(terminalStatusKind(terminal({ agentStatus: "stalled" })), "stalled");
    assert.equal(terminalStatusKind(terminal({ agentStatus: "idle" })), "idle");
  });

  it("falls back to the shell command state without an agent", () => {
    assert.equal(terminalStatusKind(terminal({ commandRunning: true })), "running");
    assert.equal(terminalStatusKind(terminal({ commandRunning: false })), "idle");
    assert.equal(terminalStatusKind(terminal()), "idle");
  });
});

describe("countWaiting", () => {
  it("counts live terminals waiting for input", () => {
    assert.equal(
      countWaiting([
        terminal({ agentStatus: "waiting_input" }),
        terminal({ agentStatus: "running" }),
        terminal({ agentStatus: "waiting_input", alive: false }),
        terminal({ agentStatus: "waiting_input" }),
      ]),
      2,
    );
  });
});

describe("shortenCwd", () => {
  it("keeps the last two segments of a long path", () => {
    assert.equal(shortenCwd("/home/me/projects/app/src"), "…/app/src");
    assert.equal(shortenCwd("C:\\Users\\me\\projects\\app"), "…\\projects\\app");
  });

  it("leaves short paths alone", () => {
    assert.equal(shortenCwd("/home/me"), "/home/me");
    assert.equal(shortenCwd("C:\\"), "C:\\");
    assert.equal(shortenCwd("/"), "/");
    assert.equal(shortenCwd(""), "");
  });

  it("ignores a trailing separator", () => {
    assert.equal(shortenCwd("/home/me/projects/app/"), "…/projects/app");
  });

  it("honours the segment count", () => {
    assert.equal(shortenCwd("/a/b/c/d", 1), "…/d");
    assert.equal(shortenCwd("/a/b/c/d", 3), "…/b/c/d");
  });
});
