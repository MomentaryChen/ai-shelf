import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { openDatabase } from "ai-shelf";
import {
  applyBackup,
  createJsonBackup,
  createZipBackup,
  parseBackupFile,
} from "./backup-service.js";
import { closeWorkspaceContext, createProfileGroup, getProfileForest } from "./workspace-host.js";

const INVENTORY = { "ai-inventory-sidebar-width": "240" };

/**
 * `pnpm install` builds better-sqlite3 for Electron, which plain Node cannot load, so
 * these tests are skipped in a normal checkout. CI installs the Node build and never skips.
 */
function sqliteSkipReason(): string | false {
  if (process.env.CI) return false;
  try {
    const require = createRequire(import.meta.resolve("ai-shelf"));
    const Sqlite = require("better-sqlite3") as new (path: string) => { close: () => void };
    new Sqlite(":memory:").close();
    return false;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ERR_DLOPEN_FAILED") throw err;
    return "better-sqlite3 is built for Electron, not for this Node";
  }
}

const skip = sqliteSkipReason();

const WORKSPACE_ID = "6f1c1a52-7d0e-4c55-9d8b-0a7f2f5b9e11";

let dir: string;
let previousDir: string | undefined;

const dbPath = () => join(dir, "workspaces.db");
const configPath = () => join(dir, "config.yaml");
const groupNames = () => getProfileForest().groups.map((g) => g.name);

function zipBackup(): Buffer {
  return Buffer.from(createZipBackup("1.2.3", INVENTORY));
}

/** A copy of `backup` with some of its files replaced. */
function withFiles(backup: Buffer, files: Record<string, Uint8Array>): Buffer {
  return Buffer.from(zipSync({ ...unzipSync(new Uint8Array(backup)), ...files }));
}

/** Database bytes produced by running `edit` on a scratch database. */
function databaseBytes(edit: (db: ReturnType<typeof openDatabase>) => void): Uint8Array {
  const path = join(dir, "scratch.db");
  const db = openDatabase(path);
  try {
    edit(db);
    return new Uint8Array(db.serialize());
  } finally {
    db.close();
    rmSync(path);
  }
}

function assertNoTempFiles(): void {
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.includes(".restore-")),
    [],
  );
}

/** `apply` must fail and leave the database and config as they were, still writable. */
function assertRejected(apply: () => unknown, error: RegExp): void {
  const names = groupNames();
  const config = readFileSync(configPath(), "utf-8");
  assert.throws(apply, error);
  assert.deepEqual(groupNames(), names);
  assert.equal(readFileSync(configPath(), "utf-8"), config);
  assertNoTempFiles();
  createProfileGroup("still-writable");
  assert.ok(groupNames().includes("still-writable"));
}

beforeEach(() => {
  previousDir = process.env.AISHELF_APP_DATA_DIR;
  dir = mkdtempSync(join(tmpdir(), "aishelf-backup-"));
  process.env.AISHELF_APP_DATA_DIR = dir;
});

afterEach(() => {
  closeWorkspaceContext();
  if (previousDir === undefined) delete process.env.AISHELF_APP_DATA_DIR;
  else process.env.AISHELF_APP_DATA_DIR = previousDir;
  rmSync(dir, { recursive: true, force: true });
});

describe("creating a backup", { skip }, () => {
  it("includes commits that are still in the WAL while another connection is open", () => {
    createProfileGroup("first");
    const other = openDatabase();
    try {
      other.pragma("wal_autocheckpoint = 0");
      other.prepare("UPDATE workspaces SET name = 'from-wal' WHERE name = 'first'").run();
      assert.ok(!readFileSync(dbPath()).includes("from-wal"), "the change must only be in the WAL");

      for (const backup of [
        zipBackup(),
        Buffer.from(JSON.stringify(createJsonBackup("1.2.3", {}))),
      ]) {
        assert.ok(parseBackupFile(backup).dbBytes.includes("from-wal"));
      }
    } finally {
      other.close();
    }
  });
});

describe("applying a backup", { skip }, () => {
  for (const format of ["zip", "json"] as const) {
    it(`restores the database and config from a ${format} backup`, () => {
      createProfileGroup("original");
      writeFileSync(configPath(), "logLevel: warn\n");
      const backup =
        format === "zip"
          ? zipBackup()
          : Buffer.from(JSON.stringify(createJsonBackup("1.2.3", INVENTORY)));

      createProfileGroup("later");
      writeFileSync(configPath(), "logLevel: error\n");

      const manifest = applyBackup(backup);
      assert.deepEqual(manifest.localStorage, INVENTORY);
      assert.ok(groupNames().includes("original"));
      assert.ok(!groupNames().includes("later"));
      assert.equal(readFileSync(configPath(), "utf-8"), "logLevel: warn\n");
      assertNoTempFiles();
    });
  }

  it("keeps a complete safety copy, including changes that were only in the WAL", () => {
    const backup = zipBackup();
    createProfileGroup("only-in-wal");
    assert.ok(!readFileSync(dbPath()).includes("only-in-wal"));

    applyBackup(backup);
    const copy = openDatabase(`${dbPath()}.bak`);
    try {
      assert.ok(copy.prepare("SELECT 1 FROM workspaces WHERE name = 'only-in-wal'").get());
    } finally {
      copy.close();
    }
  });

  it("migrates a backup from an older schema version", () => {
    const old = databaseBytes((db) => {
      db.exec(`
        INSERT INTO workspaces (id, name, created_at) VALUES ('${WORKSPACE_ID}', 'from-old-app', '2025-01-01');
        ALTER TABLE group_layouts DROP COLUMN remote_json;
        ALTER TABLE sessions DROP COLUMN owner_pid;
        DELETE FROM schema_migrations WHERE version > 10;
      `);
    });
    applyBackup(withFiles(zipBackup(), { "workspaces.db": old }));
    assert.ok(groupNames().includes("from-old-app"));
  });

  it("accepts a newer schema version that only adds to the current one", () => {
    const newer = databaseBytes((db) => {
      db.exec(`
        INSERT INTO workspaces (id, name, created_at) VALUES ('${WORKSPACE_ID}', 'from-new-app', '2027-01-01');
        ALTER TABLE workspaces ADD COLUMN from_the_future TEXT;
        INSERT INTO schema_migrations (version) VALUES (999);
      `);
    });
    applyBackup(withFiles(zipBackup(), { "workspaces.db": newer }));
    assert.ok(groupNames().includes("from-new-app"));
  });

  it("restores over a live database that is too damaged to open", () => {
    createProfileGroup("original");
    const backup = zipBackup();
    closeWorkspaceContext();
    writeFileSync(dbPath(), "damaged");

    applyBackup(backup);
    assert.ok(groupNames().includes("original"));
    assert.equal(readFileSync(`${dbPath()}.bak`, "utf-8"), "damaged");
  });

  it("restores when there is no live database yet", () => {
    createProfileGroup("original");
    const backup = zipBackup();
    closeWorkspaceContext();
    rmSync(dbPath());

    applyBackup(backup);
    assert.ok(groupNames().includes("original"));
  });
});

describe("rejecting a backup", { skip }, () => {
  beforeEach(() => {
    createProfileGroup("original");
  });

  it("rejects an empty database file", () => {
    const backup = withFiles(zipBackup(), { "workspaces.db": new Uint8Array() });
    assertRejected(() => applyBackup(backup), /not an AI Shelf database/);
  });

  it("rejects a database that is not SQLite", () => {
    const backup = withFiles(zipBackup(), { "workspaces.db": strToU8("garbage".repeat(500)) });
    assertRejected(() => applyBackup(backup), /Invalid backup/);
    assert.ok(!existsSync(`${dbPath()}.bak`), "a rejected backup must not replace the safety copy");
  });

  it("rejects a truncated database", () => {
    const backup = zipBackup();
    const { dbBytes } = parseBackupFile(backup);
    const truncated = new Uint8Array(dbBytes.subarray(0, Math.floor(dbBytes.length / 2)));
    assertRejected(
      () => applyBackup(withFiles(backup, { "workspaces.db": truncated })),
      /Invalid backup/,
    );
  });

  it("rejects a truncated backup file", () => {
    const backup = zipBackup();
    assertRejected(() => applyBackup(backup.subarray(0, backup.length / 2)), /./);
  });

  it("rejects a SQLite database from another app", () => {
    const foreign = databaseBytes((db) => {
      db.pragma("foreign_keys = OFF");
      db.exec("CREATE TABLE notes (body TEXT); DROP TABLE sessions;");
    });
    assertRejected(
      () => applyBackup(withFiles(zipBackup(), { "workspaces.db": foreign })),
      /not an AI Shelf database/,
    );
  });

  it("rejects a schema that lacks something this build needs", () => {
    const incompatible = databaseBytes((db) => {
      db.exec(`
        ALTER TABLE group_layouts DROP COLUMN remote_json;
        INSERT INTO schema_migrations (version) VALUES (999);
      `);
    });
    assertRejected(
      () => applyBackup(withFiles(zipBackup(), { "workspaces.db": incompatible })),
      /missing group_layouts\.remote_json/,
    );
  });

  it("rolls back the database and config when reopening fails", () => {
    const backup = withFiles(zipBackup(), {
      "config.yaml": strToU8("logLevel: [not, a, level]\n"),
    });
    createProfileGroup("after-backup");
    assertRejected(() => applyBackup(backup), /logLevel/);
    assert.ok(groupNames().includes("after-backup"));
  });

  it("rolls back when the restored data cannot be read", () => {
    const unreadable = databaseBytes((db) => {
      db.exec(
        "INSERT INTO workspaces (id, name, created_at) VALUES ('not-a-uuid', 'x', '2025-01-01')",
      );
    });
    assertRejected(
      () => applyBackup(withFiles(zipBackup(), { "workspaces.db": unreadable })),
      /uuid/i,
    );
  });

  it("refuses while another process has the database open", async () => {
    const backup = zipBackup();
    const script = `
      import { openDatabase } from "ai-shelf";
      const db = openDatabase();
      process.stdout.write("ready");
      process.stdin.on("end", () => db.close()).resume();
    `;
    const other = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: import.meta.dirname,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const exited = once(other, "exit");
    try {
      await Promise.race([
        once(other.stdout, "data"),
        exited.then(() => assert.fail("the other process exited early")),
      ]);
      assertRejected(() => applyBackup(backup), /in use by another AI Shelf process/);
    } finally {
      other.stdin.end();
      await exited;
    }
    applyBackup(backup);
    assert.ok(!groupNames().includes("still-writable"));
  });
});
