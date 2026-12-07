import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { INVENTORY_TOOL_IDS } from "../tools.js";
import {
  buildToolFingerprints,
  fingerprintsMatch,
  resolveExecutable,
  stampExecutable,
  stampFile,
  type ToolFingerprint,
} from "./fingerprint.js";
import { authFollowsConfig } from "./tool-watch.js";

function fp(overrides: Partial<ToolFingerprint> = {}): ToolFingerprint {
  return {
    tool: "claude",
    executable: { command: "claude", path: "/bin/claude", mtimeMs: 10, size: 4 },
    configs: [{ path: "/tmp/claude.json", mtimeMs: 20, size: 2 }],
    authEnv: [],
    ...overrides,
  };
}

describe("inventory fingerprint", () => {
  it("resolves an executable on PATH and stamps its mtime", () => {
    const dir = mkdtempSync(join(tmpdir(), "aishelf-fp-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const exe = join(bin, "claude");
    writeFileSync(exe, "#!/bin/sh\necho ok\n");
    chmodSync(exe, 0o755);

    assert.equal(resolveExecutable("claude", { PATH: bin }), exe);
    const stamp = stampExecutable("claude", { PATH: bin });
    assert.equal(stamp.path, exe);
    assert.equal(typeof stamp.mtimeMs, "number");
    assert.equal(resolveExecutable("missing-tool", { PATH: bin }), null);
  });

  it("treats a missing file as an empty stamp and notices mtime changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "aishelf-fp-"));
    const file = join(dir, "settings.json");
    assert.equal(stampFile(join(dir, "nope.json")).mtimeMs, null);
    writeFileSync(file, "{}\n");
    const first = stampFile(file);
    assert.equal(typeof first.mtimeMs, "number");
    const later = (first.mtimeMs ?? 0) + 5_000;
    utimesSync(file, later / 1000, later / 1000);
    const second = stampFile(file);
    assert.notEqual(second.mtimeMs, first.mtimeMs);
    assert.equal(fingerprintsMatch(fp(), fp()), true);
    assert.equal(
      fingerprintsMatch(
        fp(),
        fp({ configs: [{ path: "/tmp/claude.json", mtimeMs: 21, size: 2 }] }),
      ),
      false,
    );
  });

  it("covers every inventory tool", () => {
    const stamped = buildToolFingerprints();
    assert.deepEqual(
      stamped.map((item) => item.tool),
      [...INVENTORY_TOOL_IDS],
    );
    assert.equal(authFollowsConfig("claude"), true);
    assert.equal(authFollowsConfig("cursor"), false);
  });
});
