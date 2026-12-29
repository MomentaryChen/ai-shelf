/**
 * Closing a terminal from a paired phone (Revision 5 of the design).
 *
 * Panes belong to the renderer, so the main process hands a `close` to the one
 * app window that declared the session and waits for its answer. The phone
 * names a session id and nothing else; the id is looked up in the registry
 * before anything is forwarded. No Electron imports, so it is unit-testable.
 */
import type {
  RemoteCloseErrorCode,
  RemoteCloseResult,
  RemoteCloseTerminalRequest,
} from "../../shared/remote-protocol.js";
import { appPageWindows } from "./remote-app-windows.js";
import type { RemoteLaunchWindow } from "./remote-launch.js";

/** A window a close request can be handed to. */
export interface RemoteCloseTarget {
  /** Its webContents id: the origin its terminals were declared under. */
  id: number;
  send(request: RemoteCloseTerminalRequest): void;
}

/**
 * The windows a close request may go to: those showing one of the app's own
 * pages right now (R13's check, as for `create`).
 */
export function remoteCloseTargets(
  windows: readonly RemoteLaunchWindow[],
  isAppPage: (url: string) => boolean,
  channel: string,
): RemoteCloseTarget[] {
  return appPageWindows(windows, isAppPage).map((win) => ({
    id: win.webContents.id,
    send: (request) => {
      win.webContents.send(channel, request);
    },
  }));
}

const REFUSALS: ReadonlyMap<string, RemoteCloseErrorCode> = new Map([
  ["busy", "desktop_busy"],
  ["unknown", "unknown_session"],
  ["failed", "failed"],
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface PendingClose {
  originId: number;
  stillWanted: () => boolean;
  timer: ReturnType<typeof setTimeout>;
  settle: (result: RemoteCloseResult) => void;
}

export interface RemoteCloseDispatcherOptions {
  /** The app windows that exist right now; asked for every request. */
  targets: () => RemoteCloseTarget[];
  /** How long a window gets to answer. Closing is quick; this only bounds a hung window. */
  timeoutMs?: number;
}

/** Hands a close to the window that declared the session and waits for its answer. */
export class RemoteCloseDispatcher {
  private readonly pending = new Map<number, PendingClose>();
  private readonly timeoutMs: number;
  private nextRequestId = 1;

  constructor(private readonly options: RemoteCloseDispatcherOptions) {
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  /**
   * Always settles: with the window's answer, `desktop_unavailable` or `timeout`.
   * `originId` is the window that declared the session, or null when none did.
   */
  request(
    sessionId: string,
    originId: number | null,
    /** False once the connection that asked is closed (revoked, held, dropped). */
    stillWanted: () => boolean = () => true,
  ): Promise<RemoteCloseResult> {
    if (originId === null) return Promise.resolve({ ok: false, code: "unknown_session" });
    // Only the declaring window, and only while it shows an app page.
    const target = this.options.targets().find((t) => t.id === originId);
    if (!target) return Promise.resolve({ ok: false, code: "desktop_unavailable" });
    const requestId = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise<RemoteCloseResult>((resolve) => {
      const timer = setTimeout(() => {
        this.finish(requestId, { ok: false, code: "timeout" });
      }, this.timeoutMs);
      timer.unref();
      this.pending.set(requestId, { originId, stillWanted, timer, settle: resolve });
      try {
        target.send({ requestId, sessionId });
      } catch {
        // The window went away between the lookup and the send.
        this.finish(requestId, { ok: false, code: "desktop_unavailable" });
      }
    });
  }

  /**
   * The window asks this just before it closes the pane (R22's rule): false
   * once the request timed out or the connection that asked is closed, so a
   * terminal is never closed after the phone was told it was not.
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
      this.finish(reply.requestId, { ok: true });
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

  private finish(requestId: number, result: RemoteCloseResult): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    pending.settle(result);
  }
}
