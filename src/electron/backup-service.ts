import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { zipSync, unzipSync, strToU8 } from "fflate";
import {
  detachDatabaseWal,
  getAppDataDir,
  getDatabasePath,
  prepareDatabaseFile,
  serializeDatabase,
} from "ai-shelf";
import { BACKUP_FORMAT_VERSION } from "../shared/backup-keys.js";
import { backupFile } from "../utils/config.js";
import { closeWorkspaceContext, getProfileForest, getWorkspaceContext } from "./workspace-host.js";

export interface BackupManifest {
  formatVersion: typeof BACKUP_FORMAT_VERSION;
  appVersion: string;
  exportedAt: string;
  localStorage: Record<string, string>;
}

interface JsonBackupFile extends BackupManifest {
  configYaml: string | null;
  databaseBase64: string;
}

function getConfigPath(): string {
  return join(getAppDataDir(), "config.yaml");
}

function readConfigYaml(): string | null {
  const path = getConfigPath();
  if (!existsSync(path)) return null;
  return readFileSync(path, "utf-8");
}

function removeWalShm(dbPath: string): void {
  for (const suffix of ["-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
}

/** A backup file may hold any version, not only the one the type names. */
function validateManifest(manifest: { formatVersion: number }): void {
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error(`Unsupported backup format version: ${manifest.formatVersion}`);
  }
}

function buildManifest(appVersion: string, localStorage: Record<string, string>): BackupManifest {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion,
    exportedAt: new Date().toISOString(),
    localStorage,
  };
}

export function createZipBackup(
  appVersion: string,
  localStorage: Record<string, string>,
): Uint8Array {
  const manifest = buildManifest(appVersion, localStorage);
  const dbBytes = serializeDatabase();
  const configYaml = readConfigYaml();

  const files: Record<string, Uint8Array> = {
    "manifest.json": strToU8(JSON.stringify(manifest, null, 2)),
    "workspaces.db": new Uint8Array(dbBytes),
  };
  if (configYaml !== null) {
    files["config.yaml"] = strToU8(configYaml);
  }
  return zipSync(files);
}

export function createJsonBackup(
  appVersion: string,
  localStorage: Record<string, string>,
): JsonBackupFile {
  const dbBytes = serializeDatabase();
  return {
    ...buildManifest(appVersion, localStorage),
    configYaml: readConfigYaml(),
    databaseBase64: dbBytes.toString("base64"),
  };
}

function parseJsonBackup(data: Buffer): {
  manifest: BackupManifest;
  dbBytes: Buffer;
  configYaml: string | null;
} {
  const parsed = JSON.parse(data.toString("utf-8")) as JsonBackupFile;
  validateManifest(parsed);
  if (!parsed.databaseBase64) {
    throw new Error("Invalid backup: missing database");
  }
  return {
    manifest: parsed,
    dbBytes: Buffer.from(parsed.databaseBase64, "base64"),
    configYaml: parsed.configYaml ?? null,
  };
}

function parseZipBackup(data: Buffer): {
  manifest: BackupManifest;
  dbBytes: Buffer;
  configYaml: string | null;
} {
  const unzipped = unzipSync(new Uint8Array(data));
  const manifestRaw = unzipped["manifest.json"];
  if (!manifestRaw) throw new Error("Invalid backup: missing manifest.json");

  const manifest = JSON.parse(new TextDecoder().decode(manifestRaw)) as BackupManifest;
  validateManifest(manifest);

  const dbRaw = unzipped["workspaces.db"];
  if (!dbRaw) throw new Error("Invalid backup: missing workspaces.db");

  const configRaw = unzipped["config.yaml"];
  return {
    manifest,
    dbBytes: Buffer.from(dbRaw),
    configYaml: configRaw ? new TextDecoder().decode(configRaw) : null,
  };
}

export function parseBackupFile(data: Buffer): {
  manifest: BackupManifest;
  dbBytes: Buffer;
  configYaml: string | null;
} {
  const trimmed = data.toString("utf-8", 0, Math.min(data.length, 16)).trimStart();
  if (trimmed.startsWith("{")) {
    return parseJsonBackup(data);
  }
  return parseZipBackup(data);
}

const RENAME_ATTEMPTS = 5;

/**
 * Rename over an existing file. On Windows a virus scanner or indexer can hold
 * a just-written file for a moment, so retry there.
 */
function replaceFile(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      const transient = process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(code);
      if (!transient || attempt >= RENAME_ATTEMPTS) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 50);
    }
  }
}

/** Write the incoming database beside the live one, then validate and migrate that copy. */
function stageDatabase(stagedPath: string, dbPath: string, dbBytes: Buffer): void {
  const mode = existsSync(dbPath) ? statSync(dbPath).mode & 0o777 : undefined;
  writeFileSync(stagedPath, dbBytes, { mode });
  try {
    prepareDatabaseFile(stagedPath);
  } catch (err) {
    throw new Error(`Invalid backup: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Copy the live database to `<db>.bak`. Call with the workspace context closed.
 * Returns the function that puts the original back.
 */
function backUpDatabase(dbPath: string, tempPath: string): () => void {
  if (!existsSync(dbPath)) {
    return () => {
      rmSync(dbPath, { force: true });
      removeWalShm(dbPath);
    };
  }

  const bakPath = `${dbPath}.bak`;
  // A database too damaged to open is kept as it is, with its WAL alongside.
  const keepWal = !detachDatabaseWal(dbPath) && existsSync(`${dbPath}-wal`);
  removeWalShm(bakPath);
  copyFileSync(dbPath, bakPath);
  if (keepWal) copyFileSync(`${dbPath}-wal`, `${bakPath}-wal`);

  return () => {
    copyFileSync(bakPath, tempPath);
    removeWalShm(dbPath);
    replaceFile(tempPath, dbPath);
    if (keepWal) copyFileSync(`${bakPath}-wal`, `${dbPath}-wal`);
  };
}

/** Copy config.yaml to `config.yaml.bak` and return the function that puts it back. */
function backUpConfig(configPath: string): () => void {
  if (!existsSync(configPath)) return () => rmSync(configPath, { force: true });
  const original = readFileSync(configPath);
  backupFile(configPath);
  return () => writeFileSync(configPath, original);
}

/**
 * Replace the database (and config.yaml, when the backup has one) with the
 * backup's. The live files are untouched until the backup has been validated,
 * and both are put back if replacing or reopening them fails.
 */
export function applyBackup(data: Buffer): BackupManifest {
  const { manifest, dbBytes, configYaml } = parseBackupFile(data);

  const configPath = getConfigPath();
  const livePath = getDatabasePath();
  // Replace the file itself, not a symlink pointing at it.
  const dbPath = existsSync(livePath) ? realpathSync(livePath) : livePath;
  const stagedPath = `${dbPath}.restore-${randomUUID()}`;

  try {
    stageDatabase(stagedPath, dbPath, dbBytes);

    closeWorkspaceContext();
    let undoDatabase: () => void;
    let undoConfig: () => void;
    try {
      undoDatabase = backUpDatabase(dbPath, stagedPath + ".undo");
      undoConfig = backUpConfig(configPath);
    } catch (err) {
      reopenAfterFailure();
      throw err;
    }

    try {
      removeWalShm(dbPath);
      replaceFile(stagedPath, dbPath);
      if (configYaml !== null) writeFileSync(configPath, configYaml, "utf-8");
      // Opening the context does not read any rows, so load the profiles as well.
      getProfileForest();
    } catch (err) {
      rollBack(err as Error, [undoDatabase, undoConfig], dbPath);
      throw err;
    }
  } finally {
    for (const path of [stagedPath, `${stagedPath}.undo`]) {
      rmSync(path, { force: true });
      removeWalShm(path);
    }
  }

  return manifest;
}

/** Reopen the original data without hiding the error that got us here. */
function reopenAfterFailure(): void {
  try {
    getWorkspaceContext();
  } catch (err) {
    console.error("[backup] Could not reopen the workspace database:", err);
  }
}

/** Run every undo step, even if one fails, then reopen. */
function rollBack(cause: Error, undoSteps: (() => void)[], dbPath: string): void {
  closeWorkspaceContext();
  const failures: string[] = [];
  for (const undo of undoSteps) {
    try {
      undo();
    } catch (err) {
      failures.push((err as Error).message);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `${cause.message} (the previous data could not be put back: ${failures.join("; ")}; ` +
        `copies are in ${dbPath}.bak and config.yaml.bak)`,
      { cause },
    );
  }
  reopenAfterFailure();
}
