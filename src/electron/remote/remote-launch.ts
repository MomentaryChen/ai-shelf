/**
 * Starting a terminal from a paired phone (Revision 4 of the design).
 *
 * Panes belong to the renderer, so each app window declares which profiles it
 * can open a terminal in and with which tools. The main process hands the
 * phone ids it made up itself for those choices, looks an incoming pair of ids
 * up in the current list, and forwards the window's own values back to that
 * window. Nothing a phone sends is ever run, joined into a command or used as
 * a path. No Electron imports, so all of it is unit-testable.
 */
import { randomBytes } from "node:crypto";
import {
  REMOTE_LAUNCH_MAX_LAUNCHERS,
  REMOTE_LAUNCH_MAX_PROFILES,
  type RemoteCreateErrorCode,
  type RemoteCreateResult,
  type RemoteCreateTerminalRequest,
  type RemoteLaunchProfile,
  type RemoteLaunchProfileInfo,
  type RemoteLauncherInfo,
} from "../../shared/remote-protocol.js";
import { appPageWindows, type RemoteStateWindow } from "./remote-app-windows.js";

const MAX_TEXT = 120;
const MAX_TOOL = 80;
const MAX_KEY = 300;

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keep only well-formed profiles and launchers from what a renderer sent. */
export function sanitizeRemoteLaunchOptions(input: unknown): RemoteLaunchProfileInfo[] {
  if (!Array.isArray(input)) return [];
  const out: RemoteLaunchProfileInfo[] = [];
  const seenKeys = new Set<string>();
  for (const row of input as unknown[]) {
    if (out.length >= REMOTE_LAUNCH_MAX_PROFILES) break;
    if (!isRecord(row)) continue;
    const profileKey = typeof row.profileKey === "string" ? row.profileKey : "";
    if (!profileKey || profileKey.length > MAX_KEY || seenKeys.has(profileKey)) continue;
    if (!Array.isArray(row.launchers)) continue;
    const launchers: RemoteLauncherInfo[] = [];
    const seenTools = new Set<string>();
    for (const item of row.launchers as unknown[]) {
      if (launchers.length >= REMOTE_LAUNCH_MAX_LAUNCHERS) break;
      if (!isRecord(item)) continue;
      const tool = typeof item.tool === "string" ? item.tool : "";
      if (!tool || tool.length > MAX_TOOL || seenTools.has(tool)) continue;
      seenTools.add(tool);
      launchers.push({
        tool,
        label: text(item.label, MAX_TEXT) || tool,
        isDefault: item.isDefault === true,
      });
    }
    if (launchers.length === 0) continue;
    seenKeys.add(profileKey);
    out.push({
      profileKey,
      profileName: text(row.profileName, MAX_TEXT),
      groupId: text(row.groupId, MAX_KEY),
      groupName: text(row.groupName, MAX_TEXT),
      accentColor: typeof row.accentColor === "string" ? row.accentColor.slice(0, 40) : null,
      launchers,
    });
  }
  return out;
}

/** What a pair of ids from a phone stands for on the desktop. */
export interface RemoteLaunchChoice {
  /** webContents id of the window that declared the profile. */
  originId: number;
  profileKey: string;
  tool: string;
}

function randomLaunchId(): string {
  return randomBytes(12).toString("base64url");
}

/**
 * The choices every app window declared, under ids only this process knows
 * how to read. An id stays the same for as long as some window offers what it
 * names, so a list update does not invalidate a choice the user is looking at;
 * once nothing offers it the id is forgotten and never means anything again.
 */
export class RemoteLaunchCatalog {
  /** Origin webContents id → what that window declared, in its order. */
  private readonly byOrigin = new Map<number, RemoteLaunchProfileInfo[]>();
  private readonly profileIds = new Map<string, string>();
  private readonly toolIds = new Map<string, string>();

  constructor(private readonly newId: () => string = randomLaunchId) {}

  /** Replace one window's declaration. True when the offered list changed. */
  set(originId: number, profiles: RemoteLaunchProfileInfo[]): boolean {
    const before = JSON.stringify(this.list());
    if (profiles.length === 0) this.byOrigin.delete(originId);
    else this.byOrigin.set(originId, profiles);
    this.forgetUnused();
    return JSON.stringify(this.list()) !== before;
  }

  /** The window closed. True when the offered list changed. */
  dropOrigin(originId: number): boolean {
    return this.set(originId, []);
  }

  /** Every offered profile once; the first window to declare a profile owns it. */
  list(): RemoteLaunchProfile[] {
    return this.entries().map(({ profile }) => ({
      id: this.idIn(this.profileIds, profile.profileKey),
      profileKey: profile.profileKey,
      name: profile.profileName,
      group: profile.groupName,
      workspaceId: profile.groupId,
      accentColor: profile.accentColor,
      launchers: profile.launchers.map((launcher) => ({
        id: this.idIn(this.toolIds, launcher.tool),
        tool: launcher.tool,
        label: launcher.label,
        isDefault: launcher.isDefault,
      })),
    }));
  }

  /** Null unless both ids are in the current list and the profile offers the launcher. */
  resolve(
    profileId: string,
    launcherId: string,
    /** Windows that can act right now; another window offering the profile is used instead. */
    usable?: (originId: number) => boolean,
  ): RemoteLaunchChoice | null {
    for (const { originId, profile } of this.entries(usable)) {
      if (this.profileIds.get(profile.profileKey) !== profileId) continue;
      const launcher = profile.launchers.find((l) => this.toolIds.get(l.tool) === launcherId);
      return launcher ? { originId, profileKey: profile.profileKey, tool: launcher.tool } : null;
    }
    return null;
  }

  private entries(
    usable?: (originId: number) => boolean,
  ): Array<{ originId: number; profile: RemoteLaunchProfileInfo }> {
    const out: Array<{ originId: number; profile: RemoteLaunchProfileInfo }> = [];
    const seen = new Set<string>();
    for (const [originId, profiles] of this.byOrigin) {
      if (usable && !usable(originId)) continue;
      for (const profile of profiles) {
        if (seen.has(profile.profileKey)) continue;
        seen.add(profile.profileKey);
        out.push({ originId, profile });
      }
    }
    return out;
  }

  private idIn(ids: Map<string, string>, key: string): string {
    let id = ids.get(key);
    if (id === undefined) {
      id = this.newId();
      ids.set(key, id);
    }
    return id;
  }

  private forgetUnused(): void {
    const keys = new Set<string>();
    const tools = new Set<string>();
    for (const profiles of this.byOrigin.values()) {
      for (const profile of profiles) {
        keys.add(profile.profileKey);
        for (const launcher of profile.launchers) tools.add(launcher.tool);
      }
    }
    for (const key of [...this.profileIds.keys()]) if (!keys.has(key)) this.profileIds.delete(key);
    for (const tool of [...this.toolIds.keys()]) if (!tools.has(tool)) this.toolIds.delete(tool);
  }
}

/** A window a create request can be handed to. */
export interface RemoteLaunchTarget {
  /** Its webContents id: the origin its declarations were stored under. */
  id: number;
  send(request: RemoteCreateTerminalRequest): void;
}

/** As much of a BrowserWindow as forwarding a request needs. */
export interface RemoteLaunchWindow extends RemoteStateWindow {
  webContents: RemoteStateWindow["webContents"] & {
    id: number;
    send(channel: string, ...args: unknown[]): void;
  };
}

/**
 * The windows a create request may go to: those showing one of the app's own
 * pages right now (R13's check). A window hidden to the tray is still one; a
 * sign-in popup, or a window that has navigated away, is not.
 */
export function remoteLaunchTargets(
  windows: readonly RemoteLaunchWindow[],
  isAppPage: (url: string) => boolean,
  channel: string,
): RemoteLaunchTarget[] {
  return appPageWindows(windows, isAppPage).map((win) => ({
    id: win.webContents.id,
    send: (request) => {
      win.webContents.send(channel, request);
    },
  }));
}

const REFUSALS: ReadonlyMap<string, RemoteCreateErrorCode> = new Map([
  ["busy", "desktop_busy"],
  ["full", "profile_full"],
  ["unknown", "unknown_choice"],
  ["failed", "failed"],
]);

interface PendingCreate {
  originId: number;
  stillWanted: () => boolean;
  timer: ReturnType<typeof setTimeout>;
  settle: (result: RemoteCreateResult) => void;
}

export interface RemoteLaunchDispatcherOptions {
  /** The app windows that exist right now; asked for every request. */
  targets: () => RemoteLaunchTarget[];
  /** How long a window gets to answer. Activating a profile can restore several panes. */
  timeoutMs?: number;
}

/** Hands a resolved choice to the window that declared it and waits for its answer. */
export class RemoteLaunchDispatcher {
  private readonly pending = new Map<number, PendingCreate>();
  private readonly timeoutMs: number;
  private nextRequestId = 1;

  constructor(private readonly options: RemoteLaunchDispatcherOptions) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  /** Always settles: with the window's answer, `desktop_unavailable` or `timeout`. */
  request(
    choice: RemoteLaunchChoice,
    /** False once whoever asked is gone (revoked, held, disconnected). */
    stillWanted: () => boolean = () => true,
  ): Promise<RemoteCreateResult> {
    const target = this.options.targets().find((t) => t.id === choice.originId);
    if (!target) return Promise.resolve({ ok: false, code: "desktop_unavailable" });
    const requestId = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise<RemoteCreateResult>((resolve) => {
      const timer = setTimeout(() => {
        this.finish(requestId, { ok: false, code: "timeout" });
      }, this.timeoutMs);
      timer.unref();
      this.pending.set(requestId, {
        originId: choice.originId,
        stillWanted,
        timer,
        settle: resolve,
      });
      try {
        target.send({ requestId, profileKey: choice.profileKey, tool: choice.tool });
      } catch {
        // The window went away between the lookup and the send.
        this.finish(requestId, { ok: false, code: "desktop_unavailable" });
      }
    });
  }

  /** The ids of the windows a request could go to now. */
  targetIds(): Set<number> {
    return new Set(this.options.targets().map((t) => t.id));
  }

  /**
   * The window asks this just before it starts the terminal: false once the
   * request timed out or its device went away, so nothing starts late.
   */
  confirm(originId: number, requestId: unknown): boolean {
    if (typeof requestId !== "number") return false;
    const pending = this.pending.get(requestId);
    if (!pending || pending.originId !== originId) return false;
    try {
      return pending.stillWanted();
    } catch {
      return false;
    }
  }

  /** A window's answer. Ignored unless it is the window that was asked. */
  settle(originId: number, reply: unknown): void {
    if (!isRecord(reply) || typeof reply.requestId !== "number") return;
    const pending = this.pending.get(reply.requestId);
    if (!pending || pending.originId !== originId) return;
    if (reply.ok === true) {
      const { sessionId } = reply;
      const valid =
        typeof sessionId === "string" && sessionId.length > 0 && sessionId.length <= 200;
      this.finish(reply.requestId, valid ? { ok: true, sessionId } : { ok: false, code: "failed" });
      return;
    }
    const code = typeof reply.reason === "string" ? REFUSALS.get(reply.reason) : undefined;
    this.finish(reply.requestId, { ok: false, code: code ?? "failed" });
  }

  /** The window was destroyed: whatever it was asked will never be answered. */
  dropOrigin(originId: number): void {
    for (const [requestId, pending] of [...this.pending]) {
      if (pending.originId === originId) {
        this.finish(requestId, { ok: false, code: "desktop_unavailable" });
      }
    }
  }

  private finish(requestId: number, result: RemoteCreateResult): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    pending.settle(result);
  }
}
