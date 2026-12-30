/**
 * Cheap identity of a tool: resolved executable plus config-file mtimes.
 * Statting these is enough to decide whether the last scan can be reused.
 */
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { TOOL_WATCHES } from "./tool-watch.js";

export type FileStamp = {
  path: string;
  /** Null when the path is missing or not a file. */
  mtimeMs: number | null;
  size: number | null;
};

export type ExecutableStamp = {
  command: string;
  /** Absolute path when the command resolves on PATH; null when it does not. */
  path: string | null;
  mtimeMs: number | null;
  size: number | null;
};

export type ToolFingerprint = {
  /** Canonical inventory id (`cursor`, not `agent`). */
  tool: string;
  executable: ExecutableStamp;
  configs: FileStamp[];
  /** Names of auth env vars that are set. Values are never recorded. */
  authEnv: string[];
};

function pathExts(env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== "win32") return [""];
  const raw = env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD";
  const exts = raw.split(";").filter((ext) => ext.length > 0);
  return exts.length > 0 ? exts : [""];
}

function isRunnableFile(file: string): boolean {
  try {
    const st = statSync(file);
    if (!st.isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Resolve `command` the way `execFile` would, without spawning it. */
export function resolveExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!command) return null;
  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    return isRunnableFile(command) ? command : null;
  }
  const pathEnv = env["PATH"] ?? env["Path"] ?? "";
  const exts = pathExts(env);
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, command + ext);
      if (isRunnableFile(candidate)) return candidate;
    }
  }
  return null;
}

export function stampFile(filePath: string): FileStamp {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return { path: filePath, mtimeMs: null, size: null };
    return { path: filePath, mtimeMs: Math.round(st.mtimeMs), size: st.size };
  } catch {
    return { path: filePath, mtimeMs: null, size: null };
  }
}

export function stampExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): ExecutableStamp {
  const resolved = resolveExecutable(command, env);
  if (!resolved) return { command, path: null, mtimeMs: null, size: null };
  const file = stampFile(resolved);
  return { command, path: resolved, mtimeMs: file.mtimeMs, size: file.size };
}

export function presentAuthEnv(names: readonly string[], env: NodeJS.ProcessEnv): string[] {
  return names.filter((name) => !!env[name]).sort();
}

function uniqueSorted(paths: readonly string[]): string[] {
  return [...new Set(paths)].sort();
}

/**
 * Stamp every watched tool. `extraPaths` adds files a previous scan actually
 * found (project MCP configs, and so on) on top of the stable candidate list.
 */
export function buildToolFingerprints(
  extraPaths?: ReadonlyMap<string, readonly string[]>,
  env: NodeJS.ProcessEnv = process.env,
): ToolFingerprint[] {
  return TOOL_WATCHES.map((watch) => {
    const paths = uniqueSorted([...watch.configPaths(), ...(extraPaths?.get(watch.tool) ?? [])]);
    return {
      tool: watch.tool,
      executable: stampExecutable(watch.command, env),
      configs: paths.map(stampFile),
      authEnv: presentAuthEnv(watch.authEnv, env),
    };
  });
}

function sameNames(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function sameFileStamps(a: readonly FileStamp[], b: readonly FileStamp[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    // Never true: the lengths match. Tells the compiler both exist.
    if (left === undefined || right === undefined) return false;
    if (left.path !== right.path || left.mtimeMs !== right.mtimeMs || left.size !== right.size) {
      return false;
    }
  }
  return true;
}

export function sameExecutable(a: ExecutableStamp, b: ExecutableStamp): boolean {
  return (
    a.command === b.command && a.path === b.path && a.mtimeMs === b.mtimeMs && a.size === b.size
  );
}

/** Config files and auth-env presence. Executable identity is ignored. */
export function configUnchanged(prev: ToolFingerprint, next: ToolFingerprint): boolean {
  return sameFileStamps(prev.configs, next.configs) && sameNames(prev.authEnv, next.authEnv);
}

export function fingerprintsMatch(prev: ToolFingerprint, next: ToolFingerprint): boolean {
  return (
    prev.tool === next.tool &&
    sameExecutable(prev.executable, next.executable) &&
    configUnchanged(prev, next)
  );
}
