/**
 * What the home screen shows: the desktop's terminals as a list, one AI Shelf
 * workspace at a time. Everything here is a view over the two lists the
 * desktop sends (`terminals`, `launch`); nothing is sent back. No DOM.
 */
import type {
  RemoteLaunchProfile,
  RemotePreviewRun,
  RemoteTerminalPreview,
  RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import { shortenCwd, terminalStatusKind, type TerminalStatusKind } from "./terminals.js";

// ── Workspaces ──────────────────────────────────────────────────────────────

/** One AI Shelf workspace (profile group), as the switcher shows it. */
export interface HomeWorkspace {
  id: string;
  /** May be empty: terminals whose window did not name a workspace. */
  name: string;
  /** Open terminals in it. */
  count: number;
  /** Of those, how many wait for input. */
  waiting: number;
}

/**
 * Every workspace the desktop mentions, in its own order: first those of the
 * launch list (the sidebar's order, empty workspaces included), then any that
 * only a terminal names.
 */
export function buildWorkspaces(
  terminals: readonly RemoteTerminalState[],
  launchProfiles: readonly RemoteLaunchProfile[],
): HomeWorkspace[] {
  const byId = new Map<string, HomeWorkspace>();
  const touch = (id: unknown, name: unknown): HomeWorkspace => {
    const key = typeof id === "string" ? id : "";
    let workspace = byId.get(key);
    if (!workspace) {
      workspace = { id: key, name: "", count: 0, waiting: 0 };
      byId.set(key, workspace);
    }
    if (!workspace.name && typeof name === "string") workspace.name = name;
    return workspace;
  };
  for (const profile of launchProfiles) touch(profile.workspaceId, profile.group);
  for (const terminal of terminals) {
    const workspace = touch(terminal.workspaceId, terminal.workspaceName);
    workspace.count += 1;
    if (terminalStatusKind(terminal) === "waiting") workspace.waiting += 1;
  }
  return [...byId.values()];
}

/** Which workspace the home shows: one id, or all of them. */
export type WorkspaceSelection = { kind: "all" } | { kind: "one"; id: string };

export const ALL_WORKSPACES: WorkspaceSelection = { kind: "all" };

/** localStorage key of the remembered choice, next to the fit preference. */
export const WORKSPACE_PREFERENCE_KEY = "aishelf.remote.workspace";

/** The stored form of a choice. An id is prefixed, so no id can read as "all". */
export function serializeWorkspaceChoice(selection: WorkspaceSelection): string {
  return selection.kind === "all" ? "all" : `id:${selection.id}`;
}

/** Null for nothing stored, or anything this version did not write. */
export function parseWorkspaceChoice(raw: string | null | undefined): WorkspaceSelection | null {
  if (raw === "all") return ALL_WORKSPACES;
  if (typeof raw === "string" && raw.startsWith("id:") && raw.length <= 400) {
    return { kind: "one", id: raw.slice(3) };
  }
  return null;
}

/**
 * The workspace to show, given what the user last chose on this device.
 * - One workspace or none: everything, and no switcher.
 * - The remembered workspace while the desktop still has it; "All" if that was chosen.
 * - Nothing remembered, or the remembered one is gone: the first workspace
 *   with an open terminal, else the first. The stored choice is left alone, so
 *   a workspace that comes back is selected again.
 */
export function resolveWorkspaceSelection(
  remembered: WorkspaceSelection | null,
  workspaces: readonly HomeWorkspace[],
): WorkspaceSelection {
  if (workspaces.length <= 1) return ALL_WORKSPACES;
  if (remembered?.kind === "all") return ALL_WORKSPACES;
  if (remembered && workspaces.some((w) => w.id === remembered.id)) return remembered;
  const first = workspaces.find((w) => w.count > 0) ?? workspaces[0];
  return first ? { kind: "one", id: first.id } : ALL_WORKSPACES;
}

function inSelection(workspaceId: unknown, selection: WorkspaceSelection): boolean {
  return (
    selection.kind === "all" ||
    (typeof workspaceId === "string" ? workspaceId : "") === selection.id
  );
}

/** The launch choices of the selected workspace, for the "new terminal" sheet. */
export function launchProfilesIn(
  launchProfiles: readonly RemoteLaunchProfile[],
  selection: WorkspaceSelection,
): RemoteLaunchProfile[] {
  return launchProfiles.filter((profile) => inSelection(profile.workspaceId, selection));
}

/** Terminals waiting for input outside the selected workspace. */
export function waitingElsewhere(
  workspaces: readonly HomeWorkspace[],
  selection: WorkspaceSelection,
): number {
  if (selection.kind === "all") return 0;
  let count = 0;
  for (const workspace of workspaces) if (workspace.id !== selection.id) count += workspace.waiting;
  return count;
}

// ── Rows ────────────────────────────────────────────────────────────────────

export interface HomeRow {
  terminal: RemoteTerminalState;
  kind: TerminalStatusKind;
  /** One line under the label: what the screen last said, else where it runs. */
  secondary: string;
}

/** One profile heading with its rows. */
export interface HomeSection {
  profileKey: string;
  profileName: string;
  /** Shown with the heading when all workspaces are listed together. */
  workspaceName: string;
  accentColor: string | null;
  rows: HomeRow[];
  waiting: number;
}

/** Longest secondary text kept; the row cuts it to one line anyway. */
export const ROW_SECONDARY_MAX_CHARS = 160;

/**
 * What a full-screen program draws around and in front of its text: box
 * edges on both sides, and bullets, arrows and tree marks in front.
 */
const FRAME_EDGE = /^[\s\u2190-\u23ff\u2500-\u27bf|]+|[\s\u2500-\u259f|]+$/gu;
const HAS_WORD = /[\p{L}\p{N}]/u;

function lineText(line: readonly RemotePreviewRun[]): string {
  let text = "";
  for (const run of line) if (Array.isArray(run) && typeof run[0] === "string") text += run[0];
  return text.replace(FRAME_EDGE, "").replace(/\s+/gu, " ");
}

/**
 * The last line of a preview that says something: rows of only spaces, rules
 * and box edges are skipped, and a box's side edges are cut off the row kept.
 * Empty when the preview has no such line.
 */
export function lastPreviewLine(preview: RemoteTerminalPreview | undefined): string {
  const lines = preview && Array.isArray(preview.lines) ? preview.lines : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!Array.isArray(line)) continue;
    const text = lineText(line);
    if (HAS_WORD.test(text)) return text.slice(0, ROW_SECONDARY_MAX_CHARS);
  }
  return "";
}

/** A row's second line: the last thing on the terminal's screen, else its working folder. */
export function rowSecondaryText(terminal: RemoteTerminalState): string {
  return lastPreviewLine(terminal.preview) || shortenCwd(terminal.cwd ?? "");
}

/**
 * The list: every profile of the selected workspace, with its terminals. A
 * profile with nothing open is listed too, so a terminal can be started in
 * it. Within a profile the terminals that wait for input come first, the rest
 * keep the desktop's order; profiles with a waiting terminal come before the
 * others, which keep the sidebar's order.
 */
export function buildHomeSections(
  terminals: readonly RemoteTerminalState[],
  selection: WorkspaceSelection,
  launchProfiles: readonly RemoteLaunchProfile[] = [],
): HomeSection[] {
  const sections = new Map<string, HomeSection>();
  for (const terminal of terminals) {
    if (!inSelection(terminal.workspaceId, selection)) continue;
    // Two profiles can share a name; the key tells them apart.
    const key = terminal.profileKey || terminal.profileName;
    let section = sections.get(key);
    if (!section) {
      section = {
        profileKey: key,
        profileName: terminal.profileName,
        workspaceName: typeof terminal.workspaceName === "string" ? terminal.workspaceName : "",
        accentColor: terminal.accentColor,
        rows: [],
        waiting: 0,
      };
      sections.set(key, section);
    }
    const kind = terminalStatusKind(terminal);
    if (kind === "waiting") section.waiting += 1;
    section.rows.push({ terminal, kind, secondary: rowSecondaryText(terminal) });
  }
  // The sidebar's order; a profile the desktop no longer offers goes last.
  const order = new Map<string, number>();
  for (const profile of launchProfiles) {
    if (!order.has(profile.profileKey)) order.set(profile.profileKey, order.size);
    if (!inSelection(profile.workspaceId, selection) || sections.has(profile.profileKey)) continue;
    sections.set(profile.profileKey, {
      profileKey: profile.profileKey,
      profileName: profile.name,
      workspaceName: profile.group,
      accentColor: profile.accentColor,
      rows: [],
      waiting: 0,
    });
  }
  const place = (section: HomeSection) => order.get(section.profileKey) ?? order.size;
  // Array.prototype.sort is stable, so equals keep the desktop's order.
  for (const section of sections.values()) {
    section.rows.sort((a, b) => Number(b.kind === "waiting") - Number(a.kind === "waiting"));
  }
  return [...sections.values()].sort(
    (a, b) => Number(b.waiting > 0) - Number(a.waiting > 0) || place(a) - place(b),
  );
}

// ── Moving between terminals ────────────────────────────────────────────────

export interface ListPosition {
  /** Zero-based place in the list. */
  index: number;
  count: number;
  prev: string | null;
  next: string | null;
}

/**
 * Where a terminal sits in the list the user just saw: the selected
 * workspace's rows, top to bottom. A terminal outside that workspace (opened
 * by a reload, say) is placed among all terminals instead. No wrap-around:
 * the first has no `prev`, the last no `next`. Null when it is not listed.
 */
export function listPosition(
  terminals: readonly RemoteTerminalState[],
  selection: WorkspaceSelection,
  sessionId: string,
): ListPosition | null {
  for (const scope of selection.kind === "all" ? [selection] : [selection, ALL_WORKSPACES]) {
    const order = buildHomeSections(terminals, scope).flatMap((section) =>
      section.rows.map((row) => row.terminal.sessionId),
    );
    const index = order.indexOf(sessionId);
    if (index < 0) continue;
    return {
      index,
      count: order.length,
      prev: order[index - 1] ?? null,
      next: order[index + 1] ?? null,
    };
  }
  return null;
}
