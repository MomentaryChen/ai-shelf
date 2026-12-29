import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildRemoteTerminals,
  locateRemoteTerminal,
  remoteWorkspaceOf,
  withRemotePreviews,
  type RemoteTerminalProfile,
} from "./remote-terminals";

function pane(id: string, tool = "shell", sessionId = `s-${id}`) {
  return { id, tool, sessionId, cwd: "C:/work" };
}

const numbered = (panes: readonly { id: string; tool: string }[]) =>
  Object.fromEntries(panes.map((p, i) => [p.id, `${p.tool} ${i + 1}`]));

function profile(over: Partial<RemoteTerminalProfile>): RemoteTerminalProfile {
  return {
    profileKey: "w:p",
    profileName: "Demo",
    workspaceId: "g1",
    workspaceName: "Main",
    accentColor: null,
    panes: [],
    ...over,
  };
}

describe("buildRemoteTerminals", () => {
  it("lists every pane with its profile", () => {
    const out = buildRemoteTerminals(
      [profile({ panes: [pane("a"), pane("b", "claude")], accentColor: "#f00" })],
      numbered,
    );
    assert.deepEqual(out, [
      {
        sessionId: "s-a",
        label: "shell 1",
        tool: "shell",
        cwd: "C:/work",
        profileKey: "w:p",
        profileName: "Demo",
        workspaceId: "g1",
        workspaceName: "Main",
        accentColor: "#f00",
      },
      {
        sessionId: "s-b",
        label: "claude 2",
        tool: "claude",
        cwd: "C:/work",
        profileKey: "w:p",
        profileName: "Demo",
        workspaceId: "g1",
        workspaceName: "Main",
        accentColor: "#f00",
      },
    ]);
  });

  it("prefers the label the window already shows", () => {
    const out = buildRemoteTerminals(
      [profile({ panes: [pane("a")], labels: { a: "api server" } })],
      numbered,
    );
    assert.equal(out[0]?.label, "api server");
  });

  it("carries a non-idle agent status only", () => {
    const out = buildRemoteTerminals(
      [
        profile({
          panes: [pane("a"), pane("b")],
          agentStates: { a: "waiting_input", b: "idle" },
        }),
      ],
      numbered,
    );
    assert.equal(out[0]?.agentStatus, "waiting_input");
    assert.equal("agentStatus" in (out[1] ?? {}), false);
  });

  it("skips a pane whose PTY has not started", () => {
    const out = buildRemoteTerminals([profile({ panes: [pane("a", "shell", "")] })], numbered);
    assert.deepEqual(out, []);
  });

  it("lists a session once when two profiles hold it", () => {
    const out = buildRemoteTerminals(
      [
        profile({ panes: [pane("a")] }),
        profile({ profileKey: "w:q", profileName: "Other", panes: [pane("a")] }),
      ],
      numbered,
    );
    assert.equal(out.length, 1);
    assert.equal(out[0]?.profileName, "Demo");
  });
});

describe("withRemotePreviews", () => {
  it("adds a preview to the terminals that have one and leaves the rest alone", () => {
    const terminals = buildRemoteTerminals([profile({ panes: [pane("a"), pane("b")] })], numbered);
    const preview = { cols: 80, lines: [] };
    const out = withRemotePreviews(terminals, (id) => (id === "s-b" ? preview : undefined));
    assert.equal(out[0], terminals[0]);
    assert.deepEqual(out[1], { ...terminals[1], preview });
    assert.equal("preview" in terminals[1]!, false, "the declared list is not touched");
  });
});

describe("remoteWorkspaceOf", () => {
  const groups = [
    { id: "g1", name: "Work", profiles: [{ id: "api", workspaceId: "w1" }] },
    { id: "g2", name: "Home", profiles: [{ id: "blog", workspaceId: "w1" }] },
  ];

  it("names the workspace (profile group) that lists the profile", () => {
    assert.deepEqual(remoteWorkspaceOf(groups, "w1:blog"), {
      workspaceId: "g2",
      workspaceName: "Home",
    });
  });

  it("is empty for a profile no workspace lists", () => {
    assert.deepEqual(remoteWorkspaceOf(groups, "w1:gone"), { workspaceId: "", workspaceName: "" });
    assert.deepEqual(remoteWorkspaceOf([], ""), { workspaceId: "", workspaceName: "" });
  });
});

describe("locateRemoteTerminal", () => {
  const active = [pane("a"), pane("b")];
  const background = [{ workspaceId: "w1", profileId: "blog", pane: pane("c") }];

  it("finds a session in the profile on screen", () => {
    assert.deepEqual(locateRemoteTerminal("s-b", active, background), {
      where: "active",
      pane: active[1],
    });
  });

  it("finds a session in a stashed profile, with that profile's key", () => {
    assert.deepEqual(locateRemoteTerminal("s-c", active, background), {
      where: "stashed",
      profileKey: "w1:blog",
      pane: background[0]?.pane,
    });
  });

  it("finds nothing for a session this window does not have, or an empty id", () => {
    assert.equal(locateRemoteTerminal("s-x", active, background), null);
    assert.equal(locateRemoteTerminal("", [pane("z", "shell", "")], []), null);
    // A pane id is not a session id.
    assert.equal(locateRemoteTerminal("a", active, background), null);
  });
});
