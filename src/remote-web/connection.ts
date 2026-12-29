import {
  REMOTE_PROTOCOL_VERSION,
  REMOTE_WS_PATH,
  parseRemoteServerMessage,
  type RemoteClientMessageDraft,
  type RemoteServerMessage,
} from "../shared/remote-protocol.js";
import type { SessionResult } from "./api.js";
import { reconnectDelayMs } from "./lib/backoff.js";

export type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "offline";

/** Why the connection gave up for good. */
export type StopReason = "revoked" | "unsupported_version";

const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
/** Shorter wait when probing a socket that may have died while the phone slept. */
const WAKE_PONG_TIMEOUT_MS = 4_000;
/** Longest wait for `welcome` after starting to connect. */
const CONNECT_TIMEOUT_MS = 12_000;

export interface RemoteConnectionOptions {
  /** Asked after a failed connect: a refused upgrade does not say why it was refused. */
  checkSession: () => Promise<SessionResult>;
  onStopped: (reason: StopReason) => void;
}

function socketUrl(): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}${REMOTE_WS_PATH}`;
}

/**
 * One WebSocket to the desktop, kept alive across network drops and the phone
 * going to sleep. Subscribers re-attach their terminal on every `connected`.
 */
export class RemoteConnection {
  private ws: WebSocket | null = null;
  private welcomed = false;
  private stopped = false;
  private started = false;
  private attempt = 0;
  private status: ConnectionStatus = "connecting";

  private retryTimer: number | undefined;
  private connectTimer: number | undefined;
  private pingTimer: number | undefined;
  private pongTimer: number | undefined;
  private pingId = 0;
  private awaitingPong: number | null = null;

  private readonly messageListeners = new Set<(message: RemoteServerMessage) => void>();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();

  constructor(private readonly options: RemoteConnectionOptions) {}

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
    window.addEventListener("pageshow", this.onPageShow);
    this.open();
  }

  /** Close for good (sign-out, unmount). No further events are delivered. */
  dispose(): void {
    this.stopped = true;
    this.messageListeners.clear();
    this.statusListeners.clear();
    this.shutdown();
  }

  get isConnected(): boolean {
    return this.welcomed && this.ws?.readyState === WebSocket.OPEN;
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  /** False when the frame was not sent; callers drop it (the server resends state on attach). */
  send(message: RemoteClientMessageDraft): boolean {
    if (!this.isConnected) return false;
    return this.sendRaw(message);
  }

  subscribe(listener: (message: RemoteServerMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private sendRaw(message: RemoteClientMessageDraft): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    for (const listener of [...this.statusListeners]) listener(status);
  }

  private waitingStatus(): ConnectionStatus {
    return navigator.onLine === false ? "offline" : "reconnecting";
  }

  private open(): void {
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    if (this.stopped || this.ws) return;

    // `onLine` only labels the state; the attempt is made regardless, because
    // some devices report offline while the tailnet is perfectly reachable.
    this.setStatus(
      this.attempt === 0 && this.status === "connecting" ? "connecting" : this.waitingStatus(),
    );

    let ws: WebSocket;
    try {
      ws = new WebSocket(socketUrl());
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    this.welcomed = false;
    this.connectTimer = window.setTimeout(() => this.drop(ws), CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.sendRaw({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    };
    ws.onmessage = (event: MessageEvent) => {
      if (this.ws !== ws || typeof event.data !== "string") return;
      const message = parseRemoteServerMessage(event.data);
      if (message) this.handleMessage(message);
    };
    ws.onclose = () => this.drop(ws);
    // `close` always follows `error`; the retry is scheduled there.
    ws.onerror = null;
  }

  private handleMessage(message: RemoteServerMessage): void {
    switch (message.t) {
      case "welcome":
        if (message.v !== REMOTE_PROTOCOL_VERSION) {
          this.stop("unsupported_version");
          return;
        }
        window.clearTimeout(this.connectTimer);
        this.welcomed = true;
        this.attempt = 0;
        this.startPinging();
        // Listeners get the list before `connected`, so a terminal that
        // re-attaches on the status change already knows what exists.
        this.emit(message);
        this.setStatus("connected");
        return;
      case "pong":
        if (message.id === this.awaitingPong) {
          this.awaitingPong = null;
          window.clearTimeout(this.pongTimer);
        }
        return;
      case "error":
        if (message.code === "revoked") {
          this.stop("revoked");
          return;
        }
        if (message.code === "unsupported_version") {
          this.stop("unsupported_version");
          return;
        }
        break;
      default:
        break;
    }
    this.emit(message);
  }

  private emit(message: RemoteServerMessage): void {
    for (const listener of [...this.messageListeners]) listener(message);
  }

  private startPinging(): void {
    window.clearInterval(this.pingTimer);
    this.pingTimer = window.setInterval(() => this.ping(PONG_TIMEOUT_MS), PING_INTERVAL_MS);
  }

  private ping(timeoutMs: number): void {
    const ws = this.ws;
    if (!ws || !this.welcomed || this.awaitingPong !== null) return;
    const id = (this.pingId = (this.pingId + 1) % Number.MAX_SAFE_INTEGER);
    if (!this.sendRaw({ t: "ping", id })) {
      this.drop(ws);
      return;
    }
    this.awaitingPong = id;
    this.pongTimer = window.setTimeout(() => this.drop(ws), timeoutMs);
  }

  private clearSocketTimers(): void {
    window.clearTimeout(this.connectTimer);
    window.clearInterval(this.pingTimer);
    window.clearTimeout(this.pongTimer);
    this.connectTimer = undefined;
    this.pingTimer = undefined;
    this.pongTimer = undefined;
    this.awaitingPong = null;
  }

  private release(ws: WebSocket): void {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      ws.close();
    } catch {
      // Already closed.
    }
  }

  /** The socket is dead or presumed dead: forget it and retry. */
  private drop(ws: WebSocket): void {
    if (this.ws !== ws) return;
    const wasWelcomed = this.welcomed;
    this.ws = null;
    this.welcomed = false;
    this.clearSocketTimers();
    this.release(ws);
    if (this.stopped) return;

    this.scheduleRetry();
    if (!wasWelcomed) this.verifySession();
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    this.setStatus(this.waitingStatus());
    const delay = reconnectDelayMs(this.attempt);
    this.attempt += 1;
    window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.open(), delay);
  }

  /** A browser hides the HTTP status of a refused upgrade, so ask the session endpoint. */
  private verifySession(): void {
    void this.options.checkSession().then((result) => {
      if (result.kind === "unpaired") this.stop("revoked");
    });
  }

  private stop(reason: StopReason): void {
    if (this.stopped) return;
    this.stopped = true;
    this.shutdown();
    this.options.onStopped(reason);
  }

  private shutdown(): void {
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("offline", this.onOffline);
    window.removeEventListener("pageshow", this.onPageShow);
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.clearSocketTimers();
    const ws = this.ws;
    this.ws = null;
    this.welcomed = false;
    if (ws) this.release(ws);
  }

  /** The page is in front again or the network is back: do not wait out the backoff. */
  private wake(): void {
    if (this.stopped) return;
    if (this.ws) {
      // A socket can look open for minutes after the phone slept through its death.
      if (this.welcomed) this.ping(WAKE_PONG_TIMEOUT_MS);
      return;
    }
    this.attempt = 0;
    this.open();
  }

  private readonly onVisibility = (): void => {
    if (document.visibilityState === "visible") this.wake();
  };

  private readonly onOnline = (): void => {
    this.wake();
  };

  private readonly onOffline = (): void => {
    if (!this.isConnected) this.setStatus("offline");
  };

  private readonly onPageShow = (event: PageTransitionEvent): void => {
    // Restored from the back/forward cache: the socket was closed on the way in.
    if (event.persisted) this.wake();
  };
}
