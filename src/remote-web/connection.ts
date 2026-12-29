import {
  E2EE_BEAT_TIMEOUT_MS,
  monotonicNow,
  startClientHandshake,
  type E2eeClientHandshake,
  type E2eeCrypto,
  type E2eePrivateKey,
  type E2eeSession,
} from "../shared/remote-e2ee.js";
import {
  REMOTE_CLOSE_DECRYPT,
  REMOTE_CLOSE_HANDSHAKE,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_WS_PATH,
  parseRemoteServerMessage,
  type RemoteClientMessage,
  type RemoteClientMessageDraft,
  type RemoteServerMessage,
} from "../shared/remote-protocol.js";
import type { SessionResult } from "./api.js";
import { reconnectDelayMs } from "./lib/backoff.js";

export type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "offline";

/** Why the connection gave up for good. */
export type StopReason =
  /** The desktop said so inside the encrypted channel. The keys have been deleted. */
  | "revoked"
  /** As `revoked`, in answer to this phone's own sign-out. */
  | "signed_out"
  | "unsupported_version"
  /** The encrypted channel could not be set up, several times running. The keys are kept. */
  | "insecure"
  /** The desktop no longer knows this browser's cookie. The keys are kept. */
  | "unpaired";

/** Something the user should be told that does not change the connection's state. */
export type ConnectionNotice =
  /** The desktop refused the last input as too old (R5): it was not typed. */
  "input_not_sent";

/** The part of a browser `WebSocket` this uses; `ws` in Node fits it too. */
export interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- DOM and ws event types both fit
  onopen: ((event: any) => void) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onmessage: ((event: any) => void) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onclose: ((event: any) => void) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onerror: ((event: any) => void) | null;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

/** Everything the connection takes from the page around it. */
export interface ConnectionEnv {
  createSocket(): SocketLike;
  /** Only labels the waiting state; an attempt is made regardless. */
  isOnline(): boolean;
  /**
   * `wake`: the page is in front again or the network is back. `offline`: the
   * browser says the network went away. Returns the unsubscribe.
   */
  listen(handlers: { wake: () => void; offline: () => void }): () => void;
  retryDelayMs(attempt: number): number;
}

export interface ConnectionIdentity {
  crypto: E2eeCrypto;
  deviceId: string;
  deviceKey: E2eePrivateKey;
  devicePub: Uint8Array;
  desktopPub: Uint8Array;
}

export interface ConnectionTuning {
  /** Longest wait for `welcome` after starting to connect. */
  connectTimeoutMs: number;
  /** Wait for the answer when probing a socket that may have died while the phone slept. */
  wakePongTimeoutMs: number;
  /** The desktop sends a beat every 2 s; this long with nothing at all means the socket is dead. */
  silenceTimeoutMs: number;
  /** Handshake or decryption failures in a row before giving up with `insecure`. */
  maxSecureFailures: number;
}

export interface RemoteConnectionOptions {
  identity: ConnectionIdentity;
  /** `clear()` is called for exactly one thing: an encrypted `revoked` from the desktop. */
  keyStore: { clear(): Promise<void> };
  /** Asked after a failed connect: a refused upgrade does not say why it was refused. */
  checkSession: () => Promise<SessionResult>;
  onStopped: (reason: StopReason) => void;
  /** Defaults to the browser. */
  env?: ConnectionEnv;
  tuning?: Partial<ConnectionTuning>;
}

const SOCKET_OPEN = 1;
/** Messages that change something on the desktop and so carry `ack` (R5). */
const ACKED: ReadonlySet<string> = new Set([
  "attach",
  "detach",
  "input",
  "resize",
  "signout",
  "create",
  "close",
]);
/** A `stale` error is about input only if some was sent this recently. */
const RECENT_INPUT_MS = 20_000;

const DEFAULT_TUNING: ConnectionTuning = {
  connectTimeoutMs: 12_000,
  wakePongTimeoutMs: 4_000,
  silenceTimeoutMs: E2EE_BEAT_TIMEOUT_MS,
  maxSecureFailures: 3,
};

type Timer = ReturnType<typeof setTimeout>;

/** One WebSocket and the encrypted channel on it. A new one is made for every attempt. */
interface Link {
  ws: SocketLike;
  phase:
    | "opening"
    /** `hs1` sent; the next frame must be `hs2`. */
    | "hs2"
    /** `hs2` is being turned into keys; nothing may arrive meanwhile. */
    | "finishing"
    | "open";
  handshake: E2eeClientHandshake | null;
  session: E2eeSession | null;
  welcomed: boolean;
  sendTail: Promise<void>;
  receiveTail: Promise<void>;
  lastFrameAt: number;
}

function ignore(): void {
  // The rejection is handled where the promise is awaited in its queue.
}

function frameBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  }
  return null;
}

/** The connection's surroundings in a browser tab. */
export function browserConnectionEnv(): ConnectionEnv {
  return {
    createSocket() {
      const scheme = location.protocol === "https:" ? "wss:" : "ws:";
      return new WebSocket(`${scheme}//${location.host}${REMOTE_WS_PATH}`) as unknown as SocketLike;
    },
    isOnline: () => navigator.onLine !== false,
    listen({ wake, offline }) {
      const onVisibility = (): void => {
        if (document.visibilityState === "visible") wake();
      };
      const onPageShow = (event: PageTransitionEvent): void => {
        // Restored from the back/forward cache: the socket was closed on the way in.
        if (event.persisted) wake();
      };
      document.addEventListener("visibilitychange", onVisibility);
      window.addEventListener("online", wake);
      window.addEventListener("offline", offline);
      window.addEventListener("pageshow", onPageShow);
      return () => {
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("online", wake);
        window.removeEventListener("offline", offline);
        window.removeEventListener("pageshow", onPageShow);
      };
    },
    retryDelayMs: (attempt) => reconnectDelayMs(attempt),
  };
}

/**
 * One encrypted WebSocket to the desktop, kept alive across network drops and
 * the phone going to sleep. Subscribers re-attach their terminal on every
 * `connected`.
 *
 * Every (re)connect runs the handshake again with a fresh ephemeral key.
 * After the two handshake frames only binary ciphertext is sent or accepted.
 * Counters are taken synchronously, in `send` and in the socket's `message`
 * handler; one promise queue per direction keeps frames in that order
 * whatever the crypto provider's timing (R7).
 */
export class RemoteConnection {
  private readonly env: ConnectionEnv;
  private readonly tuning: ConnectionTuning;

  private link: Link | null = null;
  private stopped = false;
  private disposed = false;
  private stopReported = false;
  private started = false;
  private attempt = 0;
  /** Handshake and decryption failures since the last `welcome`. */
  private secureFailures = 0;
  private signingOut = false;
  private status: ConnectionStatus = "connecting";
  private unlisten: (() => void) | null = null;

  private retryTimer: Timer | undefined;
  private connectTimer: Timer | undefined;
  private silenceTimer: Timer | undefined;
  private pongTimer: Timer | undefined;
  private pingId = 0;
  private awaitingPong: number | null = null;
  private lastInputAt = Number.NEGATIVE_INFINITY;

  private readonly messageListeners = new Set<(message: RemoteServerMessage) => void>();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();
  private readonly noticeListeners = new Set<(notice: ConnectionNotice) => void>();

  constructor(private readonly options: RemoteConnectionOptions) {
    this.env = options.env ?? browserConnectionEnv();
    this.tuning = { ...DEFAULT_TUNING, ...options.tuning };
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.unlisten = this.env.listen({
      wake: () => this.wake(),
      offline: () => {
        if (!this.isConnected) this.setStatus("offline");
      },
    });
    this.open();
  }

  /** Close for good (unmount). No further events are delivered. */
  dispose(): void {
    this.disposed = true;
    this.stopped = true;
    this.messageListeners.clear();
    this.statusListeners.clear();
    this.noticeListeners.clear();
    this.shutdown();
  }

  get isConnected(): boolean {
    const link = this.link;
    return link !== null && link.welcomed && link.ws.readyState === SOCKET_OPEN;
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  /**
   * Encrypt and send. Messages that change something get their `ack` here, at
   * the moment of sending. False when the frame was not sent; callers drop it
   * (the server resends state on attach).
   */
  send(message: RemoteClientMessageDraft): boolean {
    const link = this.link;
    if (!link || !link.welcomed) return false;
    return this.sendOn(link, message);
  }

  /**
   * Ask the desktop to unpair this phone. It answers with an encrypted
   * `revoked`, and only that deletes the keys. False when not connected.
   */
  signOut(): boolean {
    if (!this.send({ t: "signout" })) return false;
    this.signingOut = true;
    return true;
  }

  subscribe(listener: (message: RemoteServerMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onNotice(listener: (notice: ConnectionNotice) => void): () => void {
    this.noticeListeners.add(listener);
    return () => this.noticeListeners.delete(listener);
  }

  // ── Sending ───────────────────────────────────────────────────────────────

  private sendOn(link: Link, draft: RemoteClientMessageDraft): boolean {
    const session = link.session;
    if (!session || link.ws.readyState !== SOCKET_OPEN) return false;
    // All of this before anything is awaited: how much of the desktop's output
    // this phone had seen, and the frame's own number.
    const message = (
      ACKED.has(draft.t) ? { ...draft, ack: session.opener.count } : draft
    ) as RemoteClientMessage;
    const sealed = session.sealer.sealText(JSON.stringify(message));
    sealed.catch(ignore);
    if (message.t === "input" || message.t === "signout") this.lastInputAt = monotonicNow();
    link.sendTail = link.sendTail.then(async () => {
      try {
        const bytes = await sealed;
        if (this.link === link && link.ws.readyState === SOCKET_OPEN) link.ws.send(bytes);
      } catch {
        // A counter is spent with no frame behind it: the desktop can never catch up.
        this.drop(link);
      }
    });
    return true;
  }

  // ── Connecting ────────────────────────────────────────────────────────────

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    for (const listener of [...this.statusListeners]) listener(status);
  }

  private waitingStatus(): ConnectionStatus {
    return this.env.isOnline() ? "reconnecting" : "offline";
  }

  private open(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    if (this.stopped || this.link) return;

    // `onLine` only labels the state; the attempt is made regardless, because
    // some devices report offline while the tailnet is perfectly reachable.
    this.setStatus(
      this.attempt === 0 && this.status === "connecting" ? "connecting" : this.waitingStatus(),
    );

    let ws: SocketLike;
    try {
      ws = this.env.createSocket();
      ws.binaryType = "arraybuffer";
    } catch {
      this.scheduleRetry();
      return;
    }
    const link: Link = {
      ws,
      phase: "opening",
      handshake: null,
      session: null,
      welcomed: false,
      sendTail: Promise.resolve(),
      receiveTail: Promise.resolve(),
      lastFrameAt: monotonicNow(),
    };
    this.link = link;
    this.connectTimer = setTimeout(() => this.drop(link), this.tuning.connectTimeoutMs);

    // A fresh ephemeral key for this socket; made while the socket opens.
    const { crypto, deviceId, deviceKey, devicePub, desktopPub } = this.options.identity;
    const handshake = startClientHandshake(crypto, { deviceId, deviceKey, devicePub, desktopPub });
    handshake.catch(ignore);

    ws.onopen = () => {
      handshake.then(
        (started) => {
          if (this.link !== link || link.phase !== "opening") return;
          link.handshake = started;
          link.phase = "hs2";
          try {
            ws.send(started.hs1);
          } catch {
            this.drop(link);
          }
        },
        // The stored keys do not make a handshake: no retry will fix that by itself.
        () => this.secureFailure(link),
      );
    };
    ws.onmessage = (event: { data?: unknown }) => {
      this.receive(link, event.data);
    };
    ws.onclose = (event: { code?: unknown }) => {
      const code = typeof event?.code === "number" ? event.code : 0;
      // Frames that arrived before the close are still being decrypted, and one
      // of them may be the `revoked` that explains it: let them finish first.
      void link.receiveTail.then(() => {
        if (code === REMOTE_CLOSE_DECRYPT || code === REMOTE_CLOSE_HANDSHAKE) {
          this.secureFailure(link);
        } else {
          this.drop(link);
        }
      });
    };
    // `close` always follows `error`; the retry is scheduled there.
    ws.onerror = null;
  }

  /** One WebSocket message, in arrival order. Nothing here is awaited. */
  private receive(link: Link, data: unknown): void {
    if (this.link !== link) return;
    link.lastFrameAt = monotonicNow();

    if (link.phase === "hs2") {
      const handshake = link.handshake;
      if (typeof data !== "string" || !handshake) {
        this.secureFailure(link);
        return;
      }
      link.phase = "finishing";
      handshake.finish(data).then(
        (session) => {
          if (this.link !== link) return;
          link.session = session;
          link.phase = "open";
          // The first encrypted frame; the desktop says nothing until it decrypts.
          this.sendOn(link, { t: "hello", v: REMOTE_PROTOCOL_VERSION });
        },
        () => this.secureFailure(link),
      );
      return;
    }

    const session = link.session;
    const bytes = link.phase === "open" ? frameBytes(data) : null;
    if (!session || !bytes) {
      // A frame before the keys exist, or cleartext after them: not our desktop talking.
      this.secureFailure(link);
      return;
    }
    // The counter is taken here, in arrival order.
    const opened = session.opener.openText(bytes);
    opened.catch(ignore);
    link.receiveTail = link.receiveTail.then(async () => {
      let text: string;
      try {
        text = await opened;
      } catch {
        // WebSocket is ordered and reliable, so this is tampering or a wrong key.
        this.secureFailure(link);
        return;
      }
      if (this.link !== link) return;
      const message = parseRemoteServerMessage(text);
      if (message) await this.handleMessage(link, message);
    });
  }

  private async handleMessage(link: Link, message: RemoteServerMessage): Promise<void> {
    switch (message.t) {
      case "beat":
        // R5: answered at once, and never shown to anyone.
        this.sendOn(link, { t: "beat", n: message.n });
        return;
      case "welcome":
        if (message.v !== REMOTE_PROTOCOL_VERSION) {
          this.stop("unsupported_version");
          return;
        }
        clearTimeout(this.connectTimer);
        link.welcomed = true;
        this.attempt = 0;
        this.secureFailures = 0;
        this.watchSilence(link);
        // Listeners get the list before `connected`, so a terminal that
        // re-attaches on the status change already knows what exists.
        this.emit(message);
        this.setStatus("connected");
        return;
      case "pong":
        if (message.id === this.awaitingPong) {
          this.awaitingPong = null;
          clearTimeout(this.pongTimer);
        }
        return;
      case "error":
        if (message.code === "revoked") {
          // The one message that deletes the keys (R7). It arrived encrypted
          // under them, so it is the paired desktop saying it.
          const reason: StopReason = this.signingOut ? "signed_out" : "revoked";
          this.quiesce();
          try {
            await this.options.keyStore.clear();
          } catch {
            // The desktop has dropped the device either way.
          }
          this.stop(reason);
          return;
        }
        if (message.code === "unsupported_version") {
          this.stop("unsupported_version");
          return;
        }
        if (message.code === "stale") {
          // A refused sign-out did not happen; a later `revoked` is not its answer.
          this.signingOut = false;
          if (monotonicNow() - this.lastInputAt <= RECENT_INPUT_MS) {
            this.lastInputAt = Number.NEGATIVE_INFINITY;
            for (const listener of [...this.noticeListeners]) listener("input_not_sent");
          }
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

  // ── Liveness ──────────────────────────────────────────────────────────────

  /** The desktop beats every 2 s, so a long silence means the socket died quietly. */
  private watchSilence(link: Link): void {
    clearInterval(this.silenceTimer);
    const limit = this.tuning.silenceTimeoutMs;
    this.silenceTimer = setInterval(
      () => {
        if (monotonicNow() - link.lastFrameAt > limit) this.drop(link);
      },
      Math.max(50, Math.floor(limit / 4)),
    );
  }

  private ping(timeoutMs: number): void {
    const link = this.link;
    if (!link || !link.welcomed || this.awaitingPong !== null) return;
    const id = (this.pingId = (this.pingId + 1) % Number.MAX_SAFE_INTEGER);
    if (!this.sendOn(link, { t: "ping", id })) {
      this.drop(link);
      return;
    }
    this.awaitingPong = id;
    this.pongTimer = setTimeout(() => this.drop(link), timeoutMs);
  }

  // ── Ending a socket ───────────────────────────────────────────────────────

  private clearSocketTimers(): void {
    clearTimeout(this.connectTimer);
    clearInterval(this.silenceTimer);
    clearTimeout(this.pongTimer);
    this.connectTimer = undefined;
    this.silenceTimer = undefined;
    this.pongTimer = undefined;
    this.awaitingPong = null;
  }

  private release(ws: SocketLike): void {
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

  /** Forget the current socket. Its keys go with it. */
  private detach(): Link | null {
    const link = this.link;
    this.link = null;
    this.signingOut = false;
    this.clearSocketTimers();
    if (link) this.release(link.ws);
    return link;
  }

  /** The socket is dead or presumed dead for an ordinary reason: forget it and retry. */
  private drop(link: Link): void {
    if (this.link !== link) return;
    const wasWelcomed = link.welcomed;
    this.detach();
    if (this.stopped) return;

    this.scheduleRetry();
    if (!wasWelcomed) this.verifySession();
  }

  /**
   * The encrypted channel failed: a bad `hs2`, a frame that did not decrypt,
   * or the desktop closing with 4002/4003. Retried like any drop, but only a
   * few times in a row: after that something is wrong that waiting will not
   * fix, and the user decides (R7). The keys are not touched.
   */
  private secureFailure(link: Link): void {
    if (this.link !== link) return;
    this.detach();
    if (this.stopped) return;

    this.secureFailures += 1;
    if (this.secureFailures >= this.tuning.maxSecureFailures) {
      this.stop("insecure");
      return;
    }
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    this.setStatus(this.waitingStatus());
    const delay = this.env.retryDelayMs(this.attempt);
    this.attempt += 1;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.open(), delay);
  }

  /**
   * A browser hides the HTTP status of a refused upgrade, so ask the session
   * endpoint. An unknown cookie ends the retries; it does not delete the keys.
   */
  private verifySession(): void {
    void this.options.checkSession().then((result) => {
      if (result.kind === "unpaired") this.stop("unpaired");
      else if (result.kind === "outdated") this.stop("unsupported_version");
    }, ignore);
  }

  /** Stop reading and retrying, keeping listeners for the `onStopped` that follows. */
  private quiesce(): void {
    this.stopped = true;
    this.shutdown();
  }

  private stop(reason: StopReason): void {
    this.stopped = true;
    this.shutdown();
    if (this.disposed || this.stopReported) return;
    this.stopReported = true;
    this.options.onStopped(reason);
  }

  private shutdown(): void {
    this.unlisten?.();
    this.unlisten = null;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.detach();
  }

  /** The page is in front again or the network is back: do not wait out the backoff. */
  private wake(): void {
    if (this.stopped) return;
    const link = this.link;
    if (link) {
      // A socket can look open for minutes after the phone slept through its death.
      if (link.welcomed) this.ping(this.tuning.wakePongTimeoutMs);
      return;
    }
    this.attempt = 0;
    this.open();
  }
}
