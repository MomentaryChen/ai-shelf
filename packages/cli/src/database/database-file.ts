import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { getDatabasePath } from "../config/loader.js";
import { DatabaseError } from "../core/errors/app-error.js";
import { openDatabase, type SqliteDatabase } from "./db.js";
import { runMigrations } from "./migrations/run-migrations.js";

/** Tables every AI Shelf database has had since schema version 1. */
const CORE_TABLES = ["schema_migrations", "workspaces", "groups", "sessions"];

/** How long to wait for another connection to finish before calling the database busy. */
const EXCLUSIVE_TIMEOUT_MS = 1000;

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isBusy(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^SQLITE_(BUSY|LOCKED)/.test(code);
}

/**
 * The database as one self-contained file image. SQLite reads it in a single
 * transaction, so commits still in the `-wal` file are included even while
 * other connections or processes keep the database open.
 */
export function serializeDatabase(dbPath?: string): Buffer {
  const db = openDatabase(dbPath);
  try {
    return db.serialize();
  } finally {
    db.close();
  }
}

function listColumns(db: SqliteDatabase): Map<string, Set<string>> {
  const rows = db
    .prepare(
      `SELECT t.name AS tableName, c.name AS columnName
       FROM sqlite_master t, pragma_table_info(t.name) c
       WHERE t.type = 'table'`,
    )
    .all() as { tableName: string; columnName: string }[];
  const tables = new Map<string, Set<string>>();
  for (const { tableName, columnName } of rows) {
    const columns = tables.get(tableName) ?? new Set<string>();
    columns.add(columnName);
    tables.set(tableName, columns);
  }
  return tables;
}

/** Throw unless `db` has every table and column a freshly created database has. */
function assertCurrentSchema(db: SqliteDatabase): void {
  const reference = new Database(":memory:");
  try {
    runMigrations(reference);
    const actual = listColumns(db);
    for (const [table, columns] of listColumns(reference)) {
      for (const column of columns) {
        if (!actual.get(table)?.has(column)) {
          throw new Error(`incompatible schema, missing ${table}.${column}`);
        }
      }
    }
  } finally {
    reference.close();
  }
}

/**
 * Check that the file at `path` is an intact AI Shelf database and migrate it to
 * the current schema in place, leaving a single file without `-wal` / `-shm`.
 * Pass a private copy: a rejected file may be left partly migrated.
 *
 * A newer schema version is accepted as long as everything this build uses is
 * there, matching `runMigrations` (newer migrations are additive by design).
 */
export function prepareDatabaseFile(path: string): void {
  let db: SqliteDatabase | undefined;
  try {
    db = new Database(path, { fileMustExist: true });
    const problems = db.pragma("integrity_check(1)") as { integrity_check: string }[];
    if (problems[0]?.integrity_check !== "ok") {
      throw new Error(problems[0]?.integrity_check ?? "integrity check failed");
    }
    // Checked before migrating, which would add the tables to any SQLite file.
    const tables = listColumns(db);
    if (CORE_TABLES.some((table) => !tables.has(table))) {
      throw new Error("not an AI Shelf database");
    }
    runMigrations(db);
    assertCurrentSchema(db);
    db.pragma("journal_mode = DELETE");
  } catch (err) {
    throw new DatabaseError(`Invalid database: ${describe(err)}`, err);
  } finally {
    db?.close();
  }
}

/**
 * Fold the `-wal` file into the database so the main file is complete on its
 * own and safe to copy or replace. Leaving WAL mode needs exclusive access, so
 * this also proves that no other process has the database open.
 *
 * Returns false when the file cannot be read as a database (e.g. it is corrupt),
 * leaving any sidecars in place. Throws when another process is using it.
 */
export function detachDatabaseWal(dbPath: string = getDatabasePath()): boolean {
  if (!existsSync(dbPath)) return false;
  let db: SqliteDatabase | undefined;
  try {
    db = new Database(dbPath, { fileMustExist: true, timeout: EXCLUSIVE_TIMEOUT_MS });
    return db.pragma("journal_mode = DELETE", { simple: true }) === "delete";
  } catch (err) {
    if (!isBusy(err)) return false;
    throw new DatabaseError(
      "The database is in use by another AI Shelf process (such as the ai-shelf CLI). Close it and try again.",
      err,
    );
  } finally {
    db?.close();
  }
}
