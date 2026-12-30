import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { isAppPageSender, senderOriginLabel, type SenderFrame } from "./app-page-policy.js";

/** As much of an IPC event as the guard reads. */
interface GuardedEvent {
  readonly senderFrame: SenderFrame | null;
}

type InvokeListener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

/** A hostile page can make up channel names; do not let it fill memory or the log. */
const MAX_LOGGED = 200;

function isIpcEvent(value: unknown): value is GuardedEvent {
  return typeof value === "object" && value !== null && "sender" in value;
}

/**
 * Refuse IPC that does not come from one of the app's own pages.
 *
 * A window keeps its preload (`window.api`) when it navigates, and sign-in may
 * take a window to a third-party page. Call this once, before any handler is
 * registered: it covers every `ipcMain.handle` made after it, and every
 * `ipcMain.on` listener, because Electron delivers those through `ipcMain.emit`.
 */
export function installIpcGuard(
  ipc: Pick<IpcMain, "handle" | "handleOnce" | "emit">,
  isAppPage: (url: string) => boolean,
  warn: (message: string) => void = console.warn,
): void {
  const logged = new Set<string>();

  const allowed = (event: GuardedEvent, channel: string): boolean => {
    const frame = event.senderFrame;
    if (isAppPageSender(frame, isAppPage)) return true;
    const origin = senderOriginLabel(frame);
    const key = `${origin} ${channel}`;
    if (!logged.has(key) && logged.size < MAX_LOGGED) {
      logged.add(key);
      warn(`[ipc-guard] refused ${JSON.stringify(channel)} from ${origin}`);
    }
    return false;
  };

  const guard =
    (channel: string, listener: InvokeListener): InvokeListener =>
    (event, ...args) => {
      if (!allowed(event, channel)) {
        throw new Error(`forbidden: ${channel} is only available to AI Shelf pages`);
      }
      return listener(event, ...args);
    };

  const handle = ipc.handle.bind(ipc);
  ipc.handle = (channel, listener) => handle(channel, guard(channel, listener));
  const handleOnce = ipc.handleOnce.bind(ipc);
  ipc.handleOnce = (channel, listener) => handleOnce(channel, guard(channel, listener));

  const emit = ipc.emit.bind(ipc);
  ipc.emit = (channel, ...args: unknown[]) => {
    const event = args[0];
    // Emitter bookkeeping such as "newListener" carries no IPC event.
    if (isIpcEvent(event) && !allowed(event, String(channel))) return false;
    return emit(channel, ...args);
  };
}
