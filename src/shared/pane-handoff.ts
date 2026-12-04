/**
 * Turn one pane's diff or reply into a new prompt for a different conversation.
 *
 * This is not session resume. The destination keeps its own transcript; the text
 * is a user message. Pure string helpers so the cap and the path-only fallback
 * can be tested without a PTY or a git repo.
 */

/** Whole prompt, intro included. Past this, patches are replaced by paths. */
export const HANDOFF_MAX_CHARS = 60_000;

/**
 * How many file patches to fetch before the rest are paths only.
 * Each patch is its own git process.
 */
export const HANDOFF_DIFF_PATCH_LIMIT = 40;

export type HandoffKind = "diff" | "assistant" | "command";

export interface HandoffDiffFile {
  path: string;
  status: "A" | "M" | "D";
  /** Unified diff. Null when this file is listed by path only. */
  patch: string | null;
  /** The patch source already cut this diff (line cap). */
  patchTruncated: boolean;
}

export interface ComposedDiffHandoff {
  text: string;
  /** Paths that appear without a patch. */
  pathsOnly: string[];
  /** An included patch was already cut by the diff source. */
  patchTruncated: boolean;
}

export interface ComposedTextHandoff {
  text: string;
  truncated: boolean;
}

function fileBlock(file: HandoffDiffFile, truncatedLabel: string): string {
  const heading = `${file.status} ${file.path}`;
  const patch = file.patch?.trimEnd() ?? "";
  if (!patch) return heading;
  return file.patchTruncated ? `${heading}\n${truncatedLabel}\n${patch}` : `${heading}\n${patch}`;
}

function renderDiff(
  header: string,
  patched: readonly HandoffDiffFile[],
  pathsOnly: readonly HandoffDiffFile[],
  truncatedLabel: string,
  pathsOnlyIntro: string,
): string {
  const parts = [header];
  for (const file of patched) parts.push(fileBlock(file, truncatedLabel));
  if (pathsOnly.length > 0) {
    const lines = pathsOnly.map((file) => `${file.status} ${file.path}`).join("\n");
    parts.push(`${pathsOnlyIntro}\n${lines}`);
  }
  return parts.join("\n\n");
}

/**
 * Bundle file patches into one prompt. Files without a patch, and any patched
 * files that do not fit in `maxChars`, are listed by path at the end. The
 * earliest files keep their patches.
 */
export function composeDiffHandoff(input: {
  intro: string;
  place: string;
  truncatedLabel: string;
  pathsOnlyIntro: string;
  files: readonly HandoffDiffFile[];
  maxChars?: number;
}): ComposedDiffHandoff {
  const max = input.maxChars ?? HANDOFF_MAX_CHARS;
  const header = `${input.intro.trim()}\n\n${input.place.trim()}`;
  const patched = input.files.filter((file) => file.patch?.trim());
  const bare = input.files.filter((file) => !file.patch?.trim());
  for (let keep = patched.length; keep >= 0; keep--) {
    const included = patched.slice(0, keep);
    const dropped = [...patched.slice(keep), ...bare];
    const text = renderDiff(header, included, dropped, input.truncatedLabel, input.pathsOnlyIntro);
    if (text.length <= max) {
      return {
        text,
        pathsOnly: dropped.map((file) => file.path),
        patchTruncated: included.some((file) => file.patchTruncated),
      };
    }
  }
  return {
    text: header.slice(0, max),
    pathsOnly: input.files.map((file) => file.path),
    patchTruncated: false,
  };
}

/** Wrap a reply or command output. Cuts the body when the whole prompt is past the cap. */
export function composeTextHandoff(input: {
  intro: string;
  body: string;
  truncatedNote: string;
  maxChars?: number;
}): ComposedTextHandoff {
  const max = input.maxChars ?? HANDOFF_MAX_CHARS;
  const intro = input.intro.trim();
  const body = input.body.trim();
  const full = `${intro}\n\n${body}`;
  if (full.length <= max) return { text: full, truncated: false };
  const note = input.truncatedNote.trim();
  const room = Math.max(0, max - intro.length - note.length - 4);
  return { text: `${intro}\n\n${body.slice(0, room)}\n\n${note}`, truncated: true };
}

/** Put a handoff under a task's existing prompt. Blank sides are dropped. */
export function appendHandoffToPrompt(existing: string, handoff: string): string {
  const base = existing.replace(/\s+$/, "");
  const extra = handoff.trim();
  if (!base) return extra;
  if (!extra) return base;
  return `${base}\n\n${extra}`;
}

/** Last assistant reply can be read only for a Claude pane pinned to a session. */
export function handoffAssistantAvailable(pane: {
  tool: string;
  agentSessionId?: string;
}): boolean {
  return pane.tool === "claude" && Boolean(pane.agentSessionId);
}

/** A running agent would swallow or interrupt a pasted prompt. */
export function handoffDestinationBlocked(status: string | undefined): boolean {
  return status === "running";
}

/** Two panes pinned to one session id share a transcript. Sending there is resume, not a handoff. */
export function sharesTranscript(a?: string, b?: string): boolean {
  return Boolean(a && b && a === b);
}
