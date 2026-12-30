import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  claudeProjectDirMatches,
  isValidAgentSessionId,
  sameAgentCwd,
} from "../shared/agent-session-resume.js";
import { codexSessionIdFromName, parseCodexLine } from "../shared/codex-transcript.js";
import { cursorProjectSlug, resolveCursorProjectSlug } from "../shared/cursor-transcript.js";

/**
 * Claude Code config dir as the pane's process will see it: `CLAUDE_CONFIG_DIR`
 * from the PTY env when set to an absolute path, else `~/.claude`.
 */
export function claudeConfigDirForEnv(env: Record<string, string | undefined>): string {
  const raw = env.CLAUDE_CONFIG_DIR?.trim();
  return raw && isAbsolute(raw) ? raw : join(homedir(), ".claude");
}

/** True when `<config>/projects/<encoded cwd>/<sessionId>.jsonl` exists. */
export function claudeTranscriptExists(configDir: string, cwd: string, sessionId: string): boolean {
  return findClaudeTranscript(configDir, cwd, sessionId) !== null;
}

/** Path of `<config>/projects/<encoded cwd>/<sessionId>.jsonl`, or null when it is missing. */
export function findClaudeTranscript(
  configDir: string,
  cwd: string,
  sessionId: string,
): string | null {
  if (!isValidAgentSessionId(sessionId)) return null;
  const projectsDir = join(configDir, "projects");
  let names: string[];
  try {
    names = readdirSync(projectsDir);
  } catch {
    return null;
  }
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  for (const name of names) {
    if (!claudeProjectDirMatches(name, cwd, caseInsensitive)) continue;
    const file = join(projectsDir, name, `${sessionId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return null;
}

const CODEX_HEAD_BYTES = 65_536;
const CODEX_SESSION_DEPTH = 3;

function caseInsensitiveFs(): boolean {
  return process.platform === "win32" || process.platform === "darwin";
}

function readHeadText(filePath: string, maxBytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.alloc(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    return buf.toString("utf8", 0, n);
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
}

/** `session_meta.cwd` from the start of a rollout, or null when it is missing. */
export function readCodexRolloutCwd(filePath: string): string | null {
  const text = readHeadText(filePath, CODEX_HEAD_BYTES);
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.trim()) continue;
    // The last line may be cut off when the file is larger than the head.
    if (i === lines.length - 1 && !text.endsWith("\n") && text.length >= CODEX_HEAD_BYTES) break;
    const info = parseCodexLine(line);
    if (!info || info.kind === "skip") continue;
    if (info.kind === "meta") return info.cwd;
    return null;
  }
  return null;
}

export interface CodexRolloutRef {
  id: string;
  path: string;
  mtimeMs: number;
}

function walkCodexSessionFiles(
  home: string,
  onFile: (file: CodexRolloutRef) => boolean,
): void {
  const visit = (dir: string, depth: number): boolean => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return false;
    }
    for (const name of names) {
      const filePath = join(dir, name);
      if (name.endsWith(".jsonl")) {
        const id = codexSessionIdFromName(name);
        if (!id || !isValidAgentSessionId(id)) continue;
        let mtimeMs = 0;
        try {
          const st = statSync(filePath);
          if (!st.isFile()) continue;
          mtimeMs = st.mtimeMs;
        } catch {
          continue;
        }
        if (onFile({ id, path: filePath, mtimeMs })) return true;
        continue;
      }
      if (depth >= CODEX_SESSION_DEPTH) continue;
      try {
        if (statSync(filePath).isDirectory() && visit(filePath, depth + 1)) return true;
      } catch {
        /* not a directory */
      }
    }
    return false;
  };
  visit(join(home, "sessions"), 0);
}

/** Rollout files under `$CODEX_HOME/sessions`. One entry per session id (newest file). */
export function listCodexRollouts(home: string): CodexRolloutRef[] {
  const byId = new Map<string, CodexRolloutRef>();
  walkCodexSessionFiles(home, (file) => {
    const prev = byId.get(file.id);
    if (!prev || file.mtimeMs >= prev.mtimeMs) byId.set(file.id, file);
    return false;
  });
  return [...byId.values()];
}

const STAT_BATCH = 32;

export interface CodexRolloutFile extends CodexRolloutRef {
  size: number;
}

/** Same files in the same order as `listCodexRollouts`, without blocking on a large history. */
export async function listCodexRolloutFiles(home: string): Promise<CodexRolloutFile[]> {
  const byId = new Map<string, CodexRolloutFile>();
  const visit = async (dir: string, depth: number): Promise<void> => {
    const names = await readdir(dir).catch(() => []);
    for (let i = 0; i < names.length; i += STAT_BATCH) {
      const batch = await Promise.all(
        names.slice(i, i + STAT_BATCH).map(async (name) => {
          const path = join(dir, name);
          const isRollout = name.endsWith(".jsonl");
          const id = isRollout ? codexSessionIdFromName(name) : null;
          if (isRollout ? !id || !isValidAgentSessionId(id) : depth >= CODEX_SESSION_DEPTH) {
            return null;
          }
          const st = await stat(path).catch(() => null);
          return st && { id, path, st };
        }),
      );
      for (const item of batch) {
        if (!item) continue;
        const { id, path, st } = item;
        if (!id) {
          if (st.isDirectory()) await visit(path, depth + 1);
          continue;
        }
        if (!st.isFile()) continue;
        const prev = byId.get(id);
        if (!prev || st.mtimeMs >= prev.mtimeMs) {
          byId.set(id, { id, path, mtimeMs: st.mtimeMs, size: st.size });
        }
      }
    }
  };
  await visit(join(home, "sessions"), 0);
  return [...byId.values()];
}

/**
 * True when a rollout for `sessionId` exists and its saved cwd is `cwd`.
 * A missing cwd, or a cwd that differs, is not resumed — Codex would prompt.
 */
export function codexTranscriptExists(home: string, cwd: string, sessionId: string): boolean {
  if (!isValidAgentSessionId(sessionId)) return false;
  const want = sessionId.toLowerCase();
  const caseInsensitive = caseInsensitiveFs();
  const found: { file: CodexRolloutRef | null } = { file: null };
  walkCodexSessionFiles(home, (file) => {
    if (file.id === want && (!found.file || file.mtimeMs >= found.file.mtimeMs)) found.file = file;
    return false;
  });
  if (!found.file) return false;
  const saved = readCodexRolloutCwd(found.file.path);
  return !!saved && sameAgentCwd(saved, cwd, caseInsensitive);
}

function listSubdirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/**
 * True when the Cursor agent transcript for `sessionId` is the one for `cwd`.
 * A slug that maps to more than one directory is not resumed.
 */
export function cursorTranscriptExists(
  projectsDir: string,
  cwd: string,
  sessionId: string,
): boolean {
  if (!isValidAgentSessionId(sessionId)) return false;
  const slug = cursorProjectSlug(cwd);
  if (!slug) return false;
  const file = join(projectsDir, slug, "agent-transcripts", sessionId, `${sessionId}.jsonl`);
  if (!existsSync(file)) return false;
  const caseInsensitive = caseInsensitiveFs();
  const resolved = resolveCursorProjectSlug(slug, listSubdirs, {
    platform: process.platform === "win32" ? "win32" : "posix",
    caseInsensitive,
  });
  return resolved !== null && sameAgentCwd(resolved, cwd, caseInsensitive);
}
