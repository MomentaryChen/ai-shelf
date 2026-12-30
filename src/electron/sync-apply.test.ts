import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { sqliteSkipReason } from "../../tests/helpers/sqlite-skip.mjs";
import type { SyncBundle } from "../shared/sync-types.js";
import { applyBackup, createZipBackup } from "./backup-service.js";
import { applySyncBundle } from "./sync-apply.js";
import { exportLocalSyncBundle } from "./sync-export.js";
import {
  closeWorkspaceContext,
  createProfile,
  createProfileGroup,
  deleteProfileGroup,
  getProfileForest,
  updateProfileGroup,
} from "./workspace-host.js";

const skip = sqliteSkipReason();

let dir: string;
let previousDir: string | undefined;

beforeEach(() => {
  previousDir = process.env.AISHELF_APP_DATA_DIR;
  dir = mkdtempSync(join(tmpdir(), "aishelf-sync-"));
  process.env.AISHELF_APP_DATA_DIR = dir;
});

afterEach(() => {
  closeWorkspaceContext();
  if (previousDir === undefined) delete process.env.AISHELF_APP_DATA_DIR;
  else process.env.AISHELF_APP_DATA_DIR = previousDir;
  rmSync(dir, { recursive: true, force: true });
});

const listed = () =>
  getProfileForest()
    .groups.flatMap((g) => g.profiles.map((p) => `${g.name}: ${p.name}`))
    .sort();

const names = (bundle: SyncBundle) => bundle.profiles.map((p) => p.name).sort();

function apply(bundle: SyncBundle, replace: boolean): void {
  assert.deepEqual(applySyncBundle(bundle, { replace }), { ok: true });
}

describe("compatibility copies in cloud sync and backups", { skip }, () => {
  for (const replace of [true, false]) {
    const how = replace ? "replacing" : "merging";

    it(`${how}: a synced group rename keeps its copies in step`, () => {
      const group = createProfileGroup("Work");
      createProfile("Api", { groupId: group.id });
      const before = exportLocalSyncBundle("a");
      assert.deepEqual(names(before), ["Api", "Work / Api"]);
      updateProfileGroup(group.id, "Job");
      const after = exportLocalSyncBundle("a");

      apply(before, true);
      assert.deepEqual(listed(), ["Work: Api"]);
      apply(after, replace);
      assert.deepEqual(names(exportLocalSyncBundle("a")), ["Api", "Job / Api"]);
      assert.deepEqual(listed(), ["Job: Api"]);
      deleteProfileGroup(group.id);
      assert.deepEqual(names(exportLocalSyncBundle("a")), []);
    });

    it(`${how}: a listed profile stays listed when the bundle brings its match`, () => {
      const work = createProfileGroup("Work");
      createProfile("Api", { groupId: work.id });
      const bundle = exportLocalSyncBundle("a");
      const bucket = bundle.profileGroups.find((g) => g.name === "Profiles");
      const copy = bundle.profiles.find((p) => p.name === "Work / Api");
      assert.ok(bucket && copy);
      // This device has the same row, but no group it could be a copy of.
      const local = {
        ...bundle,
        profileGroups: [bucket],
        profiles: [copy],
        layouts: bundle.layouts.filter((l) => l.profileId === copy.id),
      };
      apply(local, true);
      assert.deepEqual(listed(), ["Profiles: Work / Api"]);

      apply(bundle, replace);
      assert.deepEqual(listed(), ["Profiles: Work / Api", "Work: Api"]);
      deleteProfileGroup("Work");
      assert.deepEqual(listed(), ["Profiles: Work / Api"]);
    });
  }

  it("a restored backup still knows its copies", () => {
    const group = createProfileGroup("Work");
    createProfile("Api", { groupId: group.id });
    const backup = Buffer.from(createZipBackup("1.2.3", {}));
    deleteProfileGroup(group.id);

    applyBackup(backup);
    assert.deepEqual(listed(), ["Work: Api"]);
    updateProfileGroup("Work", "Job");
    assert.deepEqual(names(exportLocalSyncBundle("a")), ["Api", "Job / Api"]);
  });
});
