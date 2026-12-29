import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseRemoteJson,
  serializeRemoteJson,
} from "../database/repositories/group-layout-repository.js";
import { normalizeProfileRemote } from "./profile-remote.js";

describe("normalizeProfileRemote", () => {
  it("accepts a WSL target and drops unknown fields", () => {
    assert.deepEqual(normalizeProfileRemote({ kind: "wsl", distro: " personal ", host: "x" }), {
      kind: "wsl",
      distro: "personal",
    });
  });

  it("treats a blank distro as the WSL default", () => {
    assert.deepEqual(normalizeProfileRemote({ kind: "wsl" }), { kind: "wsl" });
    assert.deepEqual(normalizeProfileRemote({ kind: "wsl", distro: "" }), { kind: "wsl" });
  });

  it("rejects an unsafe distro instead of falling back to the default one", () => {
    assert.equal(normalizeProfileRemote({ kind: "wsl", distro: "--exec" }), null);
    assert.equal(normalizeProfileRemote({ kind: "wsl", distro: "a b" }), null);
    assert.equal(normalizeProfileRemote({ kind: "wsl", distro: 1 }), null);
  });

  it("still accepts SSH and rejects unknown kinds", () => {
    assert.deepEqual(normalizeProfileRemote({ kind: "ssh", host: "box" }), {
      kind: "ssh",
      host: "box",
    });
    assert.equal(normalizeProfileRemote({ kind: "docker" }), null);
    assert.equal(normalizeProfileRemote(null), null);
  });

  it("round-trips through the stored column", () => {
    const wsl = { kind: "wsl", distro: "personal" } as const;
    assert.deepEqual(parseRemoteJson(serializeRemoteJson(wsl)), wsl);
  });
});
