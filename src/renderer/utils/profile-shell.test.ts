import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveProfileShell } from "./profile-shell.js";
import { draftToRemote, remoteToDraft } from "./remote-ssh.js";

describe("resolveProfileShell", () => {
  it("uses the profile's distro whatever the global shell is", () => {
    const target = { kind: "wsl", distro: "personal" } as const;
    assert.deepEqual(resolveProfileShell(target, "pwsh", "", "win32"), {
      shell: "wsl",
      wslDistro: "personal",
    });
    assert.deepEqual(resolveProfileShell(target, "wsl", "Ubuntu", "win32"), {
      shell: "wsl",
      wslDistro: "personal",
    });
  });

  it("does not leak the global distro into a profile set to the WSL default", () => {
    assert.equal(resolveProfileShell({ kind: "wsl" }, "wsl", "Ubuntu", "win32").wslDistro, "");
  });

  it("keeps the global settings for local profiles and off Windows", () => {
    const global = { shell: "pwsh", wslDistro: "Ubuntu" };
    assert.deepEqual(resolveProfileShell(null, "pwsh", "Ubuntu", "win32"), global);
    assert.deepEqual(resolveProfileShell({ kind: "wsl" }, "pwsh", "Ubuntu", "linux"), global);
  });
});

describe("remote draft", () => {
  it("round-trips local, WSL and SSH targets", () => {
    for (const remote of [
      null,
      { kind: "wsl" },
      { kind: "wsl", distro: "personal" },
      { kind: "ssh", host: "box" },
    ] as const) {
      assert.deepEqual(draftToRemote(remoteToDraft(remote)), remote);
    }
  });
});
