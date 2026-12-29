import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildRemoteLaunchOptions,
  resolveRemoteCreateRequest,
  type RemoteLaunchSourceProfile,
} from "./remote-launch-options";

const TOOLS = [
  { tool: "shell", label: "Shell" },
  { tool: "claude", label: "Claude Code" },
];

function profile(id: string, over: Partial<RemoteLaunchSourceProfile> = {}) {
  return { id, workspaceId: "w1", name: id, accentColor: null, defaultTool: "claude", ...over };
}

describe("buildRemoteLaunchOptions", () => {
  it("offers every profile with the shell and the installed tools", () => {
    const out = buildRemoteLaunchOptions(
      [{ id: "g1", name: "Work", profiles: [profile("api", { accentColor: "#f00" })] }],
      TOOLS,
      (p) => p.defaultTool,
    );
    assert.deepEqual(out, [
      {
        profileKey: "w1:api",
        profileName: "api",
        groupId: "g1",
        groupName: "Work",
        accentColor: "#f00",
        launchers: [
          { tool: "shell", label: "Shell", isDefault: false },
          { tool: "claude", label: "Claude Code", isDefault: true },
        ],
      },
    ]);
  });

  it("marks the first tool when the profile's default is not on offer", () => {
    const out = buildRemoteLaunchOptions(
      [{ id: "g1", name: "Work", profiles: [profile("api", { defaultTool: "codex" })] }],
      TOOLS,
      (p) => p.defaultTool,
    );
    assert.deepEqual(
      out[0]?.launchers.map((l) => l.isDefault),
      [true, false],
    );
  });

  it("lists a profile once and nothing without tools", () => {
    const groups = [
      { id: "ga", name: "A", profiles: [profile("x")] },
      { id: "gb", name: "B", profiles: [profile("x"), profile("y")] },
    ];
    const out = buildRemoteLaunchOptions(groups, TOOLS, (p) => p.defaultTool);
    assert.deepEqual(
      out.map((p) => [p.profileKey, p.groupId, p.groupName]),
      [
        ["w1:x", "ga", "A"],
        ["w1:y", "gb", "B"],
      ],
    );
    assert.deepEqual(
      buildRemoteLaunchOptions(groups, [], (p) => p.defaultTool),
      [],
    );
  });
});

describe("resolveRemoteCreateRequest", () => {
  const profiles = [profile("api"), profile("web", { workspaceId: "w2" })];

  it("finds the profile and tool the request names", () => {
    const hit = resolveRemoteCreateRequest({ profileKey: "w2:web", tool: "claude" }, profiles, TOOLS);
    assert.equal(hit?.profile.id, "web");
    assert.equal(hit?.tool, "claude");
  });

  it("refuses a profile or a tool this window does not offer", () => {
    assert.equal(
      resolveRemoteCreateRequest({ profileKey: "w1:gone", tool: "claude" }, profiles, TOOLS),
      null,
    );
    assert.equal(
      resolveRemoteCreateRequest({ profileKey: "w1:api", tool: "rm -rf /" }, profiles, TOOLS),
      null,
    );
    // The key is the whole pair, not a profile id that happens to exist elsewhere.
    assert.equal(
      resolveRemoteCreateRequest({ profileKey: "w1:web", tool: "claude" }, profiles, TOOLS),
      null,
    );
  });
});
