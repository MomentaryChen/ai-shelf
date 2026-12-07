import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { ProviderEntry } from "./types.js";
import {
  parseInventorySnapshot,
  readInventorySnapshotFile,
  writeInventorySnapshotFile,
  type InventorySnapshot,
} from "./snapshot-store.js";

function entry(): ProviderEntry {
  return {
    tool: "claude",
    provider: "Anthropic Claude",
    available: true,
    auth: "ok",
    version: "1.2.3",
    skills: ["review"],
    mcp: { supported: true, servers: ["fs"], configPaths: ["/tmp/mcp.json"] },
    capabilities: { streaming: true, toolCalls: true },
    config: { paths: ["/tmp/settings.json"], instructionFiles: [] },
  };
}

function snapshot(): InventorySnapshot {
  return {
    version: 1,
    tools: [
      {
        fingerprint: {
          tool: "claude",
          executable: { command: "claude", path: "/bin/claude", mtimeMs: 5, size: 9 },
          configs: [{ path: "/tmp/settings.json", mtimeMs: 6, size: 2 }],
          authEnv: [],
        },
        entry: entry(),
      },
    ],
  };
}

describe("inventory snapshot store", () => {
  it("round-trips a snapshot through the app data file", () => {
    const dir = mkdtempSync(join(tmpdir(), "aishelf-snap-"));
    const file = join(dir, "nested", "inventory-scan.json");
    writeInventorySnapshotFile(file, snapshot());
    assert.deepEqual(readInventorySnapshotFile(file), snapshot());
    assert.equal(readFileSync(file, "utf8").includes("sk-"), false);
  });

  it("ignores a corrupt or empty snapshot", () => {
    const dir = mkdtempSync(join(tmpdir(), "aishelf-snap-"));
    const file = join(dir, "inventory-scan.json");
    writeFileSync(file, "{not json", "utf8");
    assert.equal(readInventorySnapshotFile(file), null);
    assert.equal(parseInventorySnapshot({ version: 2, tools: [] }), null);
    assert.equal(
      parseInventorySnapshot({ version: 1, tools: [{ fingerprint: {}, entry: {} }] }),
      null,
    );
  });
});
