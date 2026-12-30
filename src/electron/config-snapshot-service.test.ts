import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";
import type { ProviderEntry } from "../inventory/types.js";
import {
  archiveKeyForFile,
  createConfigSnapshot,
  exportConfigSnapshotBundle,
  importConfigSnapshotBundle,
  restoreConfigSnapshot,
  type ConfigSnapshotManifest,
} from "./config-snapshot-service.js";

const ENV_KEYS = ["AISHELF_APP_DATA_DIR", "HOME", "USERPROFILE"] as const;

let root: string;
let previousEnv: (string | undefined)[];

/** Act as a machine whose home is `<root>/<name>`. */
function useMachine(name: string): void {
  const home = join(root, name);
  mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.AISHELF_APP_DATA_DIR = join(home, "app-data");
  assert.equal(homedir(), home);
}

const configFile = () => join(homedir(), ".claude.json");
const skillFile = (...rel: string[]) => join(homedir(), ".claude", "skills", "demo", ...rel);

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function createSample(): ConfigSnapshotManifest {
  write(configFile(), "config v1");
  write(skillFile("SKILL.md"), "skill v1");
  write(skillFile("scripts", "run.sh"), "run v1");
  const entry = {
    config: { paths: [configFile()], instructionFiles: [] },
    mcp: { configPaths: [] },
    skillDetails: [{ name: "demo", path: skillFile("SKILL.md") }],
  } as unknown as ProviderEntry;
  return createConfigSnapshot([entry], "original", "1.0.0");
}

function readBundle(bundle: Buffer): {
  manifest: ConfigSnapshotManifest;
  files: Record<string, string>;
} {
  const files = Object.fromEntries(
    Object.entries(unzipSync(new Uint8Array(bundle))).map(([key, bytes]) => [
      key,
      Buffer.from(bytes).toString("utf-8"),
    ]),
  );
  const manifest = JSON.parse(files["manifest.json"]) as ConfigSnapshotManifest;
  delete files["manifest.json"];
  return { manifest, files };
}

const SAMPLE_FILES = {
  "files/home/.claude.json": "config v1",
  "skills/demo/SKILL.md": "skill v1",
  "skills/demo/scripts/run.sh": "run v1",
};

function assertSampleRestored(): void {
  assert.equal(readFileSync(configFile(), "utf-8"), "config v1");
  assert.equal(readFileSync(skillFile("SKILL.md"), "utf-8"), "skill v1");
  assert.equal(readFileSync(skillFile("scripts", "run.sh"), "utf-8"), "run v1");
}

beforeEach(() => {
  previousEnv = ENV_KEYS.map((key) => process.env[key]);
  root = mkdtempSync(join(tmpdir(), "aishelf-snapshot-"));
  useMachine("al");
});

afterEach(() => {
  ENV_KEYS.forEach((key, i) => {
    const value = previousEnv[i];
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  });
  rmSync(root, { recursive: true, force: true });
});

describe("exportConfigSnapshotBundle", () => {
  it("exports the stored content after the live files changed or were deleted", () => {
    const snapshot = createSample();
    write(configFile(), "config v2");
    write(skillFile("added-later.md"), "new");
    rmSync(skillFile("scripts"), { recursive: true });

    const { manifest, files } = readBundle(exportConfigSnapshotBundle(snapshot.id));
    assert.deepEqual(files, SAMPLE_FILES);
    assert.deepEqual(manifest, snapshot);
  });

  it("re-exports an imported snapshot with its own identity and matching entries", () => {
    const original = createSample();
    const bundle = exportConfigSnapshotBundle(original.id);

    useMachine("alice");
    const imported = importConfigSnapshotBundle(bundle, "imported", "2.0.0");
    const { manifest, files } = readBundle(exportConfigSnapshotBundle(imported.id));

    assert.deepEqual(files, SAMPLE_FILES);
    assert.deepEqual(manifest, {
      ...original,
      id: imported.id,
      label: "imported",
      createdAt: imported.createdAt,
    });
    assert.notEqual(imported.id, original.id);
    for (const { archiveKey } of manifest.entries) {
      assert.ok(
        Object.keys(files).some((key) => key.startsWith(archiveKey)),
        archiveKey,
      );
    }
  });

  it("round-trips through a second machine and restores on a third", () => {
    const first = exportConfigSnapshotBundle(createSample().id);

    // "alice" starts with "al", the first machine's home.
    useMachine("alice");
    const onAlice = importConfigSnapshotBundle(first, "", "1.0.0");
    restoreConfigSnapshot(onAlice.id);
    assertSampleRestored();
    const second = exportConfigSnapshotBundle(onAlice.id);

    useMachine("bob");
    restoreConfigSnapshot(importConfigSnapshotBundle(second, "", "1.0.0").id);
    assertSampleRestored();
    assert.ok(existsSync(join(root, "bob", ".claude", "skills", "demo", "SKILL.md")));
  });

  it("fails when the stored bundle is missing instead of reading live files", () => {
    const { id } = createSample();
    rmSync(join(process.env.AISHELF_APP_DATA_DIR!, "config-snapshots", id, "bundle.zip"));
    assert.throws(() => exportConfigSnapshotBundle(id), /bundle missing/);
  });
});

describe("archiveKeyForFile", () => {
  it("does not treat a sibling with the same prefix as the home directory", () => {
    assert.equal(archiveKeyForFile(configFile()), "files/home/.claude.json");
    assert.match(archiveKeyForFile(join(root, "alice", ".claude.json")), /^files\/abs\//);
  });
});
