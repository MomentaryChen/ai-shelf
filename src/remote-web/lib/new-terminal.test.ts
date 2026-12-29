import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  RemoteLaunchProfile,
  RemoteServerMessage,
  RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import { getMessages } from "./i18n.js";
import {
  CREATE_ANSWER_TIMEOUT_MS,
  CREATE_APPEAR_TIMEOUT_MS,
  NEW_TERMINAL_CLOSED,
  createdTerminalToOpen,
  findLauncher,
  findLaunchProfile,
  groupLaunchProfiles,
  launchProfileForShelf,
  newTerminalErrorText,
  newTerminalTimeoutMs,
  orderLaunchers,
  reduceNewTerminal,
  type NewTerminalEvent,
  type NewTerminalState,
} from "./new-terminal.js";

function profile(id: string, group = "Work"): RemoteLaunchProfile {
  return {
    id,
    profileKey: `w:${id}`,
    name: id.toUpperCase(),
    group,
    workspaceId: `g-${group}`,
    accentColor: null,
    launchers: [
      { id: "t-shell", tool: "shell", label: "Shell", isDefault: false },
      { id: "t-claude", tool: "claude", label: "Claude Code", isDefault: true },
    ],
  };
}

function terminal(sessionId: string): RemoteTerminalState {
  return {
    sessionId,
    label: sessionId,
    tool: "claude",
    cwd: "",
    profileKey: "w:a",
    profileName: "A",
    workspaceId: "g1",
    workspaceName: "Main",
    accentColor: null,
    alive: true,
    cols: 80,
    rows: 24,
    exitCode: null,
    commandRunning: null,
  };
}

function run(events: NewTerminalEvent[], from: NewTerminalState = NEW_TERMINAL_CLOSED) {
  return events.reduce(reduceNewTerminal, from);
}

const sending: NewTerminalState = {
  step: "sending",
  reqId: 7,
  profileId: "a",
  launcherId: "t-claude",
  direct: false,
};

describe("reduceNewTerminal", () => {
  it("goes profile, launcher, sending, opening", () => {
    const state = run([
      { type: "open" },
      { type: "pick_profile", profileId: "a" },
      { type: "pick_launcher", launcherId: "t-claude", reqId: 7, sent: true },
    ]);
    assert.deepEqual(state, sending);
    assert.deepEqual(
      reduceNewTerminal(state, {
        type: "message",
        message: { t: "created", reqId: 7, sessionId: "s9" },
      }),
      { step: "opening", sessionId: "s9" },
    );
  });

  it("starts at the launchers when opened from a shelf, and back closes it", () => {
    const state = run([{ type: "open", profileId: "a" }]);
    assert.deepEqual(state, { step: "launcher", profileId: "a", direct: true });
    assert.deepEqual(reduceNewTerminal(state, { type: "back" }), NEW_TERMINAL_CLOSED);
    assert.deepEqual(
      run([{ type: "open" }, { type: "pick_profile", profileId: "a" }, { type: "back" }]),
      { step: "profile" },
    );
  });

  it("shows the desktop's error and lets the user pick again", () => {
    const failed = reduceNewTerminal(sending, {
      type: "message",
      message: { t: "create_error", reqId: 7, code: "desktop_unavailable" },
    });
    assert.deepEqual(failed, {
      step: "error",
      code: "desktop_unavailable",
      profileId: "a",
      direct: false,
    });
    assert.deepEqual(reduceNewTerminal(failed, { type: "back" }), {
      step: "launcher",
      profileId: "a",
      direct: false,
    });
  });

  it("ignores an answer to another request", () => {
    const others: RemoteServerMessage[] = [
      { t: "created", reqId: 6, sessionId: "old" },
      { t: "create_error", reqId: 6, code: "failed" },
      { t: "terminals", terminals: [] },
    ];
    for (const message of others) {
      assert.equal(reduceNewTerminal(sending, { type: "message", message }), sending);
    }
  });

  it("says so when the request could not be sent or the connection dropped", () => {
    const unsent = run([
      { type: "open", profileId: "a" },
      { type: "pick_launcher", launcherId: "t-shell", reqId: 1, sent: false },
    ]);
    assert.deepEqual(unsent, { step: "error", code: "offline", profileId: "a", direct: true });
    const dropped = reduceNewTerminal(sending, { type: "disconnected" });
    assert.equal(dropped.step === "error" && dropped.code, "offline");
    // Nothing is in flight while the user is still choosing.
    const choosing: NewTerminalState = { step: "profile" };
    assert.equal(reduceNewTerminal(choosing, { type: "disconnected" }), choosing);
  });

  it("times out waiting for the answer, and gives up quietly on a terminal that never shows", () => {
    const late = reduceNewTerminal(sending, { type: "timeout" });
    assert.equal(late.step === "error" && late.code, "timeout");
    assert.deepEqual(
      reduceNewTerminal({ step: "opening", sessionId: "s9" }, { type: "timeout" }),
      NEW_TERMINAL_CLOSED,
    );
    assert.equal(newTerminalTimeoutMs(sending), CREATE_ANSWER_TIMEOUT_MS);
    assert.equal(
      newTerminalTimeoutMs({ step: "opening", sessionId: "s9" }),
      CREATE_APPEAR_TIMEOUT_MS,
    );
    assert.equal(newTerminalTimeoutMs({ step: "profile" }), null);
  });

  it("does not restart an open sheet or send twice", () => {
    assert.equal(reduceNewTerminal(sending, { type: "open" }), sending);
    assert.equal(
      reduceNewTerminal(sending, {
        type: "pick_launcher",
        launcherId: "t-shell",
        reqId: 8,
        sent: true,
      }),
      sending,
    );
    assert.deepEqual(reduceNewTerminal(sending, { type: "close" }), NEW_TERMINAL_CLOSED);
  });
});

describe("createdTerminalToOpen", () => {
  it("waits until the desktop lists the new terminal", () => {
    const opening: NewTerminalState = { step: "opening", sessionId: "s9" };
    assert.equal(createdTerminalToOpen(opening, [terminal("s1")]), null);
    assert.equal(createdTerminalToOpen(opening, [terminal("s1"), terminal("s9")]), "s9");
    assert.equal(createdTerminalToOpen(sending, [terminal("s9")]), null);
  });
});

describe("launch choices", () => {
  const profiles = [profile("a"), profile("b", "Home"), profile("c")];

  it("finds a shelf's offer by profile key and a choice by id", () => {
    assert.equal(launchProfileForShelf(profiles, "w:b")?.id, "b");
    assert.equal(launchProfileForShelf(profiles, "w:zz"), null);
    assert.equal(findLaunchProfile(profiles, "c")?.name, "C");
    assert.equal(findLauncher(findLaunchProfile(profiles, "a"), "t-claude")?.label, "Claude Code");
    assert.equal(findLauncher(findLaunchProfile(profiles, "nope"), "t-claude"), null);
  });

  it("groups profiles by workspace in the desktop's order", () => {
    assert.deepEqual(
      groupLaunchProfiles(profiles).map((g) => [g.name, g.profiles.map((p) => p.id)]),
      [
        ["Work", ["a", "c"]],
        ["Home", ["b"]],
      ],
    );
  });

  it("puts the profile's default launcher first", () => {
    assert.deepEqual(
      orderLaunchers(profile("a").launchers).map((l) => l.tool),
      ["claude", "shell"],
    );
  });
});

describe("newTerminalErrorText", () => {
  it("tells the user to open AI Shelf when no window can act", () => {
    assert.match(newTerminalErrorText("desktop_unavailable", getMessages("en")), /Open AI Shelf/);
    assert.match(newTerminalErrorText("desktop_unavailable", getMessages("zh")), /AI Shelf/);
  });

  it("has a distinct text for every code", () => {
    const codes = [
      "unknown_choice",
      "stale",
      "busy",
      "rate_limited",
      "too_many",
      "desktop_unavailable",
      "desktop_busy",
      "profile_full",
      "failed",
      "timeout",
      "offline",
    ] as const;
    for (const locale of ["en", "zh"] as const) {
      const texts = codes.map((code) => newTerminalErrorText(code, getMessages(locale)));
      assert.equal(new Set(texts).size, codes.length);
    }
  });
});
