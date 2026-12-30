/**
 * Remote access service: owns the local server, the paired devices and the
 * settings IPC, and adapts the PTY layer in main.ts to `RemotePtyBridge`.
 */
import {
  app,
  BrowserWindow,
  ipcMain,
  safeStorage,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import QRCode from "qrcode";
import { monotonicNow, type E2eeKeyPair } from "../../shared/remote-e2ee.js";
import {
  REMOTE_IPC,
  type RemoteAccessState,
  type RemotePairingConfirmResult,
  type RemotePairingOffer,
  type RemotePtyBridge,
  type RemotePtyEvent,
  type RemotePtySnapshot,
  type RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import {
  loadRemoteIdentity,
  normalizeRemoteBaseUrl,
  readRemoteAccessPrefs,
  resetRemoteIdentity,
  writeRemoteAccessPrefs,
  type RemoteAccessPrefs,
  type RemoteKeyProtector,
} from "./remote-access-store.js";
import { lanAddresses, pairingBaseFor } from "./lan-addresses.js";
import { appPageWindows } from "./remote-app-windows.js";
import {
  RemoteLaunchCatalog,
  RemoteLaunchDispatcher,
  remoteLaunchTargets,
  sanitizeRemoteLaunchOptions,
} from "./remote-launch.js";
import { RemoteAuth } from "./remote-pairing.js";
import { createRemoteServer, type RemoteServer } from "./remote-server.js";
import { RemoteCloseDispatcher, remoteCloseTargets } from "./remote-close.js";
import { RemoteTerminalRegistry, sanitizeRemoteTerminals } from "./remote-terminal-registry.js";
import { detectTailscaleBaseUrl } from "./tailscale-detect.js";

export type RemotePtyMeta = Omit<RemotePtySnapshot, "buffer" | "endSeq">;

/** What main.ts lends this module. */
export interface RemotePtyAccess {
  /** Null for a session main has never seen. Must not materialize the buffer. */
  meta(sessionId: string): RemotePtyMeta | null;
  /** Buffer and endSeq read in one synchronous step, pending tail left alone. */
  snapshot(sessionId: string): RemotePtySnapshot | null;
  write(sessionId: string, data: string): boolean;
  resize(sessionId: string, cols: number, rows: number, phoneSized: boolean): boolean;
}

export interface RemoteAccessDeps {
  pty: RemotePtyAccess;
  /** Built phone bundle (dist/remote). */
  staticRoot: string;
  /**
   * True for the app's own pages. A sign-in redirect can take a window with
   * the preload to a third-party page, and these handlers can open the machine to a new device.
   */
  isAppPage: (url: string) => boolean;
}

/** Hooks main.ts calls from its PTY broadcast functions. */
export interface RemoteAccessTap {
  data(sessionId: string, data: string, endSeq: number): void;
  exit(sessionId: string, exitCode: number): void;
  meta(sessionId: string): void;
  stop(): Promise<void>;
}

/** Fixed, so the `tailscale serve` mapping the user set up keeps working. */
const PROD_REMOTE_PORT = 47_834;
const DEV_REMOTE_PORT = 47_835;

/**
 * A phone does not need megabytes of scrollback to draw the current screen, and
 * parsing them stalls the page. Cut on the raw string, as the buffer trim does.
 */
const SNAPSHOT_MAX_CHARS = 1024 * 1024;

const TAILSCALE_RECHECK_MS = 30_000;

function resolveRemotePort(): number {
  const raw = process.env.AI_SHELF_REMOTE_PORT?.trim();
  if (raw) {
    const port = Number(raw);
    if (Number.isInteger(port) && port > 0 && port <= 65_535) return port;
  }
  return app.isPackaged ? PROD_REMOTE_PORT : DEV_REMOTE_PORT;
}

/**
 * R8: the OS keystore wraps the desktop key only where it is a real one. On
 * Linux without a keyring Electron falls back to a fixed password
 * (`basic_text`), which protects nothing; the key is then stored as it is.
 */
const keyProtector: RemoteKeyProtector = {
  available() {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      return (
        process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text"
      );
    } catch {
      return false;
    }
  },
  wrap: (plain) => safeStorage.encryptString(Buffer.from(plain).toString("base64")),
  unwrap: (wrapped) => Buffer.from(safeStorage.decryptString(Buffer.from(wrapped)), "base64"),
};

function hostnameOf(origin: string | null): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).hostname;
  } catch {
    return null;
  }
}

export function initRemoteAccess(deps: RemoteAccessDeps): RemoteAccessTap {
  const prefsPath = join(app.getPath("userData"), "remote-access.json");
  const prefs: RemoteAccessPrefs = readRemoteAccessPrefs(prefsPath);
  const registry = new RemoteTerminalRegistry();
  const launchCatalog = new RemoteLaunchCatalog();
  const launchDispatcher = new RemoteLaunchDispatcher({
    // Asked per request, with the page check R13 uses: a hidden window (closed
    // to the tray) still counts, a sign-in popup never does.
    targets: () =>
      remoteLaunchTargets(BrowserWindow.getAllWindows(), deps.isAppPage, REMOTE_IPC.createTerminal),
  });
  const closeDispatcher = new RemoteCloseDispatcher({
    targets: () =>
      remoteCloseTargets(BrowserWindow.getAllWindows(), deps.isAppPage, REMOTE_IPC.closeTerminal),
  });
  const listeners = new Set<(event: RemotePtyEvent) => void>();
  const watchedOrigins = new Set<number>();

  let server: RemoteServer | null = null;
  let port: number | null = null;
  let error: string | null = null;
  let detectedBaseUrl: string | null = null;
  let detectedAt = Number.NEGATIVE_INFINITY;
  let detecting: Promise<void> | null = null;
  /** Start and stop never overlap. */
  let serverQueue: Promise<void> = Promise.resolve();
  let broadcastQueued = false;

  function savePrefs(): void {
    try {
      writeRemoteAccessPrefs(prefsPath, prefs);
    } catch (err) {
      console.warn("[remote-access] could not save", err instanceof Error ? err.message : err);
    }
  }

  /**
   * The desktop identity key `D`. A stored one is read now, so that devices
   * paired to a key that can no longer be unwrapped are gone before anything
   * uses them; a first one is only made when remote access is first used.
   */
  let identity: E2eeKeyPair | null = null;
  if (prefs.identity) {
    const loaded = loadRemoteIdentity(prefs, keyProtector);
    identity = loaded.identity;
    if (loaded.regenerated) {
      console.warn("[remote-access] the stored key could not be read; paired devices were removed");
    }
    if (loaded.changed) savePrefs();
  }

  function ensureIdentity(): E2eeKeyPair {
    if (!identity) {
      identity = loadRemoteIdentity(prefs, keyProtector).identity;
      savePrefs();
    }
    return identity;
  }

  const auth = new RemoteAuth({
    load: () => prefs.devices,
    save: (devices) => {
      prefs.devices = devices;
      savePrefs();
      queueBroadcast();
    },
    desktopPublicKey: () => ensureIdentity().publicKey,
    onDropped: (deviceIds) => {
      for (const id of deviceIds) server?.disconnectDevice(id);
      // `save` has already run with the shorter list; this needs its own.
      if (unhold(deviceIds)) savePrefs();
    },
    onPairingChanged: queueBroadcast,
  });

  /** Forget the hold on devices that are no longer paired. True when something changed. */
  function unhold(deviceIds: readonly string[]): boolean {
    const kept = prefs.held.filter((id) => !deviceIds.includes(id));
    if (kept.length === prefs.held.length) return false;
    prefs.held = kept;
    return true;
  }

  function fromApp(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    const url = event.senderFrame?.url;
    return typeof url === "string" && deps.isAppPage(url);
  }

  function emit(event: RemotePtyEvent): void {
    // These run inside the desktop's own PTY broadcast; a fault here must not
    // cost a desktop window its output or exit event.
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        console.warn("[remote-access]", err instanceof Error ? err.message : err);
      }
    }
  }

  const bridge: RemotePtyBridge = {
    listTerminals(): RemoteTerminalState[] {
      const out: RemoteTerminalState[] = [];
      for (const info of registry.list()) {
        const meta = deps.pty.meta(info.sessionId);
        if (meta) out.push({ ...info, ...meta });
      }
      return out;
    },
    snapshot(sessionId) {
      // Only what a desktop window has open, never an arbitrary session id.
      if (!registry.get(sessionId)) return null;
      const snap = deps.pty.snapshot(sessionId);
      if (!snap || snap.buffer.length <= SNAPSHOT_MAX_CHARS) return snap;
      return { ...snap, buffer: snap.buffer.slice(-SNAPSHOT_MAX_CHARS) };
    },
    write(sessionId, data) {
      return registry.get(sessionId) ? deps.pty.write(sessionId, data) : false;
    },
    resize(sessionId, cols, rows, phoneSized) {
      return registry.get(sessionId) ? deps.pty.resize(sessionId, cols, rows, phoneSized) : false;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    launchOptions: () => launchCatalog.list(),
    createTerminal(profileId, launcherId, stillWanted) {
      // The ids mean only what the catalog says they mean; the window is sent
      // its own profile key and tool id back, never anything from the phone.
      const known = launchCatalog.resolve(profileId, launcherId);
      if (!known) return Promise.resolve({ ok: false, code: "unknown_choice" });
      // Prefer a window that can act now when more than one offers the profile.
      const targets = launchDispatcher.targetIds();
      const choice = launchCatalog.resolve(profileId, launcherId, (id) => targets.has(id)) ?? known;
      return launchDispatcher.request(choice, stillWanted);
    },
    closeTerminal(sessionId, stillWanted) {
      // Only what a desktop window has open, and only that window is asked.
      return closeDispatcher.request(sessionId, registry.originOf(sessionId), stillWanted);
    },
  };

  /** Forget a window's terminals and launch choices once it is destroyed. */
  function watchOrigin(event: IpcMainEvent): number {
    const originId = event.sender.id;
    if (!watchedOrigins.has(originId)) {
      watchedOrigins.add(originId);
      event.sender.once("destroyed", () => {
        watchedOrigins.delete(originId);
        if (registry.dropOrigin(originId)) emit({ kind: "terminals" });
        if (launchCatalog.dropOrigin(originId)) emit({ kind: "launch" });
        launchDispatcher.dropOrigin(originId);
        closeDispatcher.dropOrigin(originId);
      });
    }
    return originId;
  }

  // `at` and `detectedAt` are monotonic times: they only measure how old a result is.
  let lanCache: { at: number; hosts: string[] } = { at: Number.NEGATIVE_INFINITY, hosts: [] };

  /** This machine's local network addresses; empty unless the user allowed plain HTTP. */
  function lanHosts(): string[] {
    if (!prefs.lan) return [];
    // Asked on every request, and the list only changes when a network does.
    if (monotonicNow() - lanCache.at > 5_000) {
      lanCache = { at: monotonicNow(), hosts: lanAddresses(networkInterfaces()) };
    }
    return lanCache.hosts;
  }

  function lanUrls(): string[] {
    const usedPort = port ?? resolveRemotePort();
    return lanHosts().map((host) => `http://${host}:${String(usedPort)}`);
  }

  /** An HTTPS address wins; the plain-HTTP local network one is the fallback. */
  function effectiveBaseUrl(): string | null {
    return prefs.baseUrl ?? detectedBaseUrl ?? lanUrls()[0] ?? null;
  }

  function state(): RemoteAccessState {
    const connected = new Set(server?.connectedDeviceIds() ?? []);
    return {
      enabled: prefs.enabled,
      listening: server !== null,
      port: port ?? resolveRemotePort(),
      baseUrl: prefs.baseUrl,
      detectedBaseUrl,
      lanEnabled: prefs.lan,
      lanUrls: lanUrls(),
      devices: auth.listDevices().map((d) => ({
        id: d.id,
        name: d.name,
        userAgent: d.userAgent,
        createdAt: d.createdAt,
        lastSeenAt: d.lastSeenAt,
        connected: connected.has(d.id),
        held: prefs.held.includes(d.id),
        insecureContext: d.insecureContext,
      })),
      connectedCount: connected.size,
      pairingRequest: auth.pendingPairing(),
      error,
    };
  }

  function queueBroadcast(): void {
    if (broadcastQueued) return;
    broadcastQueued = true;
    setImmediate(() => {
      broadcastQueued = false;
      const payload = state();
      // A window can be on a sign-in site; the device list is for the app's own pages only.
      for (const win of appPageWindows(BrowserWindow.getAllWindows(), deps.isAppPage)) {
        win.webContents.send(REMOTE_IPC.stateChanged, payload);
      }
    });
  }

  function refreshTailscale(force = false): Promise<void> {
    if (detecting) return detecting;
    if (!force && monotonicNow() - detectedAt < TAILSCALE_RECHECK_MS) return Promise.resolve();
    detecting = detectTailscaleBaseUrl()
      .then((url) => {
        if (url !== detectedBaseUrl) {
          detectedBaseUrl = url;
          queueBroadcast();
        }
      })
      .catch(() => {})
      .finally(() => {
        detectedAt = monotonicNow();
        detecting = null;
      });
    return detecting;
  }

  function startServer(): Promise<void> {
    serverQueue = serverQueue.then(async () => {
      if (server || !prefs.enabled) return;
      const next = createRemoteServer({
        bridge,
        auth,
        identity: ensureIdentity,
        staticRoot: deps.staticRoot,
        port: resolveRemotePort(),
        allowedHosts: () => {
          // Tailscale may come up after the app; a refused request is the cue to look again.
          if (!detectedBaseUrl) void refreshTailscale();
          return [hostnameOf(prefs.baseUrl), hostnameOf(detectedBaseUrl)].filter(
            (h): h is string => h !== null,
          );
        },
        lanHosts: prefs.lan ? lanHosts : undefined,
        onConnectionsChanged: queueBroadcast,
        isHeld: (deviceId) => prefs.held.includes(deviceId),
      });
      try {
        const started = await next.start();
        server = next;
        port = started.port;
        error = null;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
      queueBroadcast();
    });
    return serverQueue;
  }

  function stopServer(): Promise<void> {
    serverQueue = serverQueue.then(async () => {
      const current = server;
      server = null;
      port = null;
      error = null;
      await auth.cancelPairing();
      if (current) await current.stop().catch(() => {});
      queueBroadcast();
    });
    return serverQueue;
  }

  ipcMain.handle(REMOTE_IPC.getState, (event) => {
    if (!fromApp(event)) throw new Error("forbidden");
    if (prefs.enabled) void refreshTailscale();
    return state();
  });

  ipcMain.handle(REMOTE_IPC.setEnabled, async (event, enabled: unknown) => {
    if (!fromApp(event)) throw new Error("forbidden");
    prefs.enabled = enabled === true;
    savePrefs();
    if (prefs.enabled) {
      await Promise.all([startServer(), refreshTailscale(true)]);
    } else {
      await stopServer();
    }
    return state();
  });

  ipcMain.handle(REMOTE_IPC.setLanEnabled, async (event, enabled: unknown) => {
    if (!fromApp(event)) throw new Error("forbidden");
    const next = enabled === true;
    if (next !== prefs.lan) {
      prefs.lan = next;
      lanCache = { at: Number.NEGATIVE_INFINITY, hosts: [] };
      savePrefs();
      if (prefs.enabled) {
        // The listening address changes, so the server has to come up again.
        await stopServer();
        await startServer();
      }
    }
    return state();
  });

  ipcMain.handle(REMOTE_IPC.setBaseUrl, (event, baseUrl: unknown) => {
    if (!fromApp(event)) throw new Error("forbidden");
    prefs.baseUrl = normalizeRemoteBaseUrl(baseUrl);
    savePrefs();
    queueBroadcast();
    return state();
  });

  ipcMain.handle(
    REMOTE_IPC.createPairing,
    async (event, via: unknown): Promise<RemotePairingOffer | { error: string }> => {
      if (!fromApp(event)) throw new Error("forbidden");
      if (!prefs.enabled || !server) return { error: "not-enabled" };
      if (!prefs.baseUrl) await refreshTailscale();
      const base = pairingBaseFor(via, prefs.lan ? lanUrls() : [], effectiveBaseUrl());
      if (!base) return { error: "no-address" };
      let offer;
      try {
        offer = await auth.createPairingOffer();
      } catch {
        return { error: "no-key" };
      }
      const { secret, desktopKey, expiresAt } = offer;
      // In the fragment: neither part reaches a server log or a Referer
      // header. `dk` is the desktop's public key (R2), so the phone knows who
      // it is pairing with before it sends anything.
      const url = `${base}/#pair=${secret}&dk=${desktopKey}`;
      try {
        const qrDataUrl = await QRCode.toDataURL(url, {
          errorCorrectionLevel: "M",
          margin: 2,
          width: 360,
        });
        return { url, qrDataUrl, expiresAt };
      } catch {
        await auth.cancelPairing();
        return { error: "qr-failed" };
      }
    },
  );

  ipcMain.handle(REMOTE_IPC.cancelPairing, async (event) => {
    if (!fromApp(event)) throw new Error("forbidden");
    await auth.cancelPairing();
  });

  ipcMain.handle(
    REMOTE_IPC.confirmPairing,
    async (event, code: unknown): Promise<RemotePairingConfirmResult> => {
      if (!fromApp(event)) throw new Error("forbidden");
      if (!prefs.enabled || !server) return { result: "none" };
      return auth.confirmPairing(code);
    },
  );

  ipcMain.handle(REMOTE_IPC.resetIdentity, async (event) => {
    if (!fromApp(event)) throw new Error("forbidden");
    await auth.cancelPairing();
    // Devices first: `revokeAll` saves, and the new key must be what is on disk last.
    for (const id of auth.revokeAll()) server?.disconnectDevice(id);
    identity = resetRemoteIdentity(prefs, keyProtector);
    savePrefs();
    queueBroadcast();
    return state();
  });

  ipcMain.handle(REMOTE_IPC.revokeDevice, (event, deviceId: unknown) => {
    if (!fromApp(event)) throw new Error("forbidden");
    if (typeof deviceId === "string") {
      unhold([deviceId]);
      auth.revoke(deviceId);
      server?.disconnectDevice(deviceId);
      queueBroadcast();
    }
    return state();
  });

  // Ends the device's connections now and keeps it out, still paired: its
  // phone retries on its own, so closing the sockets alone would last a second.
  ipcMain.handle(REMOTE_IPC.disconnectDevice, (event, deviceId: unknown) => {
    if (!fromApp(event)) throw new Error("forbidden");
    if (typeof deviceId === "string" && auth.listDevices().some((d) => d.id === deviceId)) {
      if (!prefs.held.includes(deviceId)) {
        prefs.held.push(deviceId);
        savePrefs();
      }
      server?.dropDevice(deviceId);
      queueBroadcast();
    }
    return state();
  });

  ipcMain.handle(REMOTE_IPC.allowDevice, (event, deviceId: unknown) => {
    if (!fromApp(event)) throw new Error("forbidden");
    if (typeof deviceId === "string" && unhold([deviceId])) {
      savePrefs();
      queueBroadcast();
    }
    return state();
  });

  ipcMain.on(REMOTE_IPC.terminalsSync, (event, payload: unknown) => {
    if (!fromApp(event)) return;
    const originId = watchOrigin(event);
    if (registry.set(originId, sanitizeRemoteTerminals(payload))) emit({ kind: "terminals" });
  });

  ipcMain.on(REMOTE_IPC.launchOptionsSync, (event, payload: unknown) => {
    if (!fromApp(event)) return;
    const originId = watchOrigin(event);
    if (launchCatalog.set(originId, sanitizeRemoteLaunchOptions(payload))) {
      emit({ kind: "launch" });
    }
  });

  ipcMain.handle(REMOTE_IPC.createTerminalConfirm, (event, requestId: unknown) => {
    if (!fromApp(event)) return false;
    return launchDispatcher.confirm(event.sender.id, requestId);
  });

  ipcMain.on(REMOTE_IPC.createTerminalResult, (event, payload: unknown) => {
    if (!fromApp(event)) return;
    launchDispatcher.settle(event.sender.id, payload);
  });

  ipcMain.handle(REMOTE_IPC.closeTerminalConfirm, (event, requestId: unknown) => {
    if (!fromApp(event)) return false;
    return closeDispatcher.confirm(event.sender.id, requestId);
  });

  ipcMain.on(REMOTE_IPC.closeTerminalResult, (event, payload: unknown) => {
    if (!fromApp(event)) return;
    closeDispatcher.settle(event.sender.id, payload);
  });

  if (prefs.enabled) {
    void startServer();
    void refreshTailscale(true);
  }
  // At login the app can start before Tailscale is running. Without its
  // hostname every phone request is refused, so keep looking until it appears.
  setInterval(() => {
    if (prefs.enabled && !prefs.baseUrl && !detectedBaseUrl) void refreshTailscale();
  }, TAILSCALE_RECHECK_MS).unref();

  return {
    data(sessionId, data, endSeq) {
      if (listeners.size === 0) return;
      emit({ kind: "data", sessionId, data, endSeq });
    },
    exit(sessionId, exitCode) {
      if (listeners.size === 0) return;
      emit({ kind: "exit", sessionId, exitCode });
      emit({ kind: "terminals" });
    },
    meta(sessionId) {
      if (listeners.size === 0) return;
      const meta = deps.pty.meta(sessionId);
      if (!meta) return;
      emit({ kind: "meta", sessionId, ...meta });
      // The list carries size and command state too, for phones not attached to this one.
      emit({ kind: "terminals" });
    },
    stop: stopServer,
  };
}
