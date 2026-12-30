/**
 * Protocol and per-socket state for remote access, with no real sockets and
 * no cryptography in it: a connection sees decrypted frames coming in and
 * `send`, `bufferedAmount`, `ackVerdict` and `close` going out, so the whole
 * state machine runs against fakes in tests. remote-channel.ts is the
 * encrypted channel underneath; remote-server.ts wires both to `ws`.
 *
 * A connection only exists once the phone's first frame has decrypted, so
 * everything here is talking to a device that holds its key.
 */
import { ptyBytesAfter } from "../../shared/pty-attach-replay.js";
import {
  E2EE_BEAT_TIMEOUT_MS,
  monotonicNow,
  type E2eeAckVerdict,
} from "../../shared/remote-e2ee.js";
import {
  REMOTE_CLOSE_BEAT,
  REMOTE_CLOSE_POLICY,
  REMOTE_CLOSE_REVOKED,
  REMOTE_PROTOCOL_VERSION,
  parseRemoteClientMessage,
  type RemoteCloseErrorCode,
  type RemoteCloseResult,
  type RemoteCreateErrorCode,
  type RemoteCreateResult,
  type RemoteErrorCode,
  type RemotePtyBridge,
  type RemotePtyEvent,
  type RemoteServerMessage,
  type RemoteTerminalState,
} from "../../shared/remote-protocol.js";

export { REMOTE_CLOSE_BEAT, REMOTE_CLOSE_POLICY, REMOTE_CLOSE_REVOKED };

export interface RemoteHubLimits {
  /** Attached sessions per socket. */
  maxAttached: number;
  /** Invalid frames tolerated before the socket is closed. */
  maxBadFrames: number;
  /** Above this many buffered bytes a socket stops receiving `data`. */
  highWaterBytes: number;
  /** A stalled socket resyncs once its buffer is back under this. */
  lowWaterBytes: number;
  /** Minimum gap between two `terminals` broadcasts. */
  terminalsCoalesceMs: number;
  /** A socket whose newest answered `beat` was sent longer ago than this is closed. */
  beatTimeoutMs: number;
  /**
   * Minimum gap, per socket, between two `terminals` messages that differ only
   * in previews. A terminal opening, closing or changing state is not held back.
   */
  previewCoalesceMs: number;
  /** `create` requests one device may make per `createWindowMs`, whatever their outcome. */
  createPerWindow: number;
  createWindowMs: number;
  /** Terminals started by one device that may be open at once. */
  maxCreatedTerminals: number;
  /**
   * How long a terminal a device started counts as open before it has to be in
   * the terminal list: the window declares it a moment after it answers.
   */
  createdGraceMs: number;
  /** `close` requests one device may make per `closeWindowMs`, whatever their outcome. */
  closePerWindow: number;
  closeWindowMs: number;
}

export const DEFAULT_REMOTE_HUB_LIMITS: RemoteHubLimits = {
  maxAttached: 8,
  maxBadFrames: 3,
  highWaterBytes: 4 * 1024 * 1024,
  lowWaterBytes: 512 * 1024,
  terminalsCoalesceMs: 100,
  beatTimeoutMs: E2EE_BEAT_TIMEOUT_MS,
  previewCoalesceMs: 1000,
  createPerWindow: 4,
  createWindowMs: 60_000,
  maxCreatedTerminals: 8,
  createdGraceMs: 30_000,
  closePerWindow: 10,
  closeWindowMs: 60_000,
};

/** The socket as the hub sees it. */
export interface RemoteHubSocket {
  /** Encrypts and sends, in call order. */
  send(msg: RemoteServerMessage): void;
  /** Bytes accepted by `send` that have not reached the network yet. */
  bufferedAmount(): number;
  /**
   * R5: judge the `ack` of a message that changes something, against the
   * send times of the frames that went out through `send`.
   */
  ackVerdict(ack: number): E2eeAckVerdict;
  /** Closes once everything handed to `send` has gone out. */
  close(code: number, reason: string): void;
}

/** What a connection tells its owner. */
export interface RemoteHubConnectionHooks {
  /** The phone answered a beat: it is there and holds its key. */
  onAlive?: () => void;
  /** The phone asked to be unpaired. The owner revokes the device, which closes this socket. */
  onSignOut?: () => void;
}

export interface RemoteHubDevice {
  id: string;
  name: string;
}

/** A `create` that passed the freshness check, as the connection hands it to the hub. */
export interface RemoteCreateAsk {
  reqId: number;
  profileId: string;
  launcherId: string;
}

/** What one device has asked for; kept across its sockets, so reconnecting resets nothing. */
interface DeviceCreation {
  inFlight: boolean;
  /** When each recent request was made. */
  recent: number[];
  /** Session id → when it was started, for the terminals this device opened. */
  opened: Map<string, number>;
}

/** What one device has asked to be closed; kept across its sockets like `DeviceCreation`. */
interface DeviceClosing {
  inFlight: boolean;
  /** When each recent request was made. */
  recent: number[];
}

interface Attachment {
  /** `endSeq` of everything this socket was sent for the session. */
  sentSeq: number;
  /** Output is being dropped; a snapshot is owed once the socket drains. */
  stalled: boolean;
  /** A snapshot went out before, so the next one replaces drawn output. */
  drawn: boolean;
  /** The desktop's size: what the PTY had before this connection resized it. */
  sizeBefore?: { cols: number; rows: number };
  /** The size this connection last set. */
  sizeSet?: { cols: number; rows: number };
}

/** The list without its previews, to tell a preview-only change from a real one. */
function terminalsShape(terminals: RemoteTerminalState[]): string {
  return JSON.stringify(terminals, (key, value: unknown) =>
    key === "preview" ? undefined : value,
  );
}

export class RemoteHubConnection {
  private readonly attached = new Map<string, Attachment>();
  private helloDone = false;
  private closed = false;
  private badFrames = 0;
  private terminalsOwed = false;
  private beatSeq = 0;
  /** Beats not answered yet: `n` → when it was sent. */
  private readonly beatsOut = new Map<number, number>();
  /** When the newest answered beat was sent; the `hello` time before any. */
  private aliveAt = 0;
  /** `terminalsShape` and time of the list this socket was last sent. */
  private lastShape: string | null = null;
  private lastTerminalsAt = Number.NEGATIVE_INFINITY;
  private previewTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly device: RemoteHubDevice,
    private readonly socket: RemoteHubSocket,
    private readonly bridge: RemotePtyBridge,
    private readonly limits: RemoteHubLimits,
    private readonly now: () => number,
    private readonly hooks: RemoteHubConnectionHooks,
    private readonly onDispose: (conn: RemoteHubConnection) => void,
    private readonly onCreate: (conn: RemoteHubConnection, ask: RemoteCreateAsk) => void,
    private readonly onClose: (conn: RemoteHubConnection, sessionId: string) => void,
  ) {}

  /** `hello` was accepted. */
  get ready(): boolean {
    return this.helloDone && !this.closed;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  attachedSessionIds(): string[] {
    return [...this.attached.keys()];
  }

  /** Some output was dropped and a resync is pending. */
  get stalled(): boolean {
    if (this.terminalsOwed) return true;
    for (const a of this.attached.values()) if (a.stalled) return true;
    return false;
  }

  /** The plaintext of one frame from the client, already decrypted and in order. */
  handleFrame(raw: string): void {
    if (this.closed) return;
    const msg = parseRemoteClientMessage(raw);

    if (!this.helloDone) {
      if (!msg || msg.t !== "hello") {
        this.fail("bad_message", "expected hello");
        return;
      }
      if (msg.v !== REMOTE_PROTOCOL_VERSION) {
        this.fail("unsupported_version", "unsupported protocol version");
        return;
      }
      this.helloDone = true;
      this.aliveAt = this.now();
      const terminals = this.bridge.listTerminals();
      this.socket.send({
        t: "welcome",
        v: REMOTE_PROTOCOL_VERSION,
        deviceName: this.device.name,
        terminals,
      });
      this.lastShape = terminalsShape(terminals);
      this.lastTerminalsAt = this.now();
      this.sendLaunch();
      return;
    }

    if (!msg || msg.t === "hello") {
      this.badFrame();
      return;
    }

    switch (msg.t) {
      case "attach":
        if (this.isFresh(msg.ack, msg.sessionId)) this.attach(msg.sessionId);
        return;
      case "detach":
        if (this.isFresh(msg.ack, msg.sessionId)) this.release(msg.sessionId);
        return;
      case "input":
        if (!this.isFresh(msg.ack, msg.sessionId)) return;
        if (!this.attached.has(msg.sessionId)) {
          this.error("not_attached", msg.sessionId);
        } else if (!this.bridge.write(msg.sessionId, msg.data)) {
          this.error("unknown_session", msg.sessionId);
        }
        return;
      case "resize":
        if (!this.isFresh(msg.ack, msg.sessionId)) return;
        if (!this.attached.has(msg.sessionId)) {
          this.error("not_attached", msg.sessionId);
        } else {
          this.resize(msg.sessionId, msg.cols, msg.rows);
        }
        return;
      case "beat":
        this.beatAnswered(msg.n);
        return;
      case "signout":
        if (this.isFresh(msg.ack)) this.hooks.onSignOut?.();
        return;
      case "create":
        this.create(msg);
        return;
      case "close":
        this.closeTerminal(msg.sessionId, msg.ack);
        return;
      case "ping":
        this.socket.send({ t: "pong", id: msg.id });
        return;
    }
  }

  /** What this phone may start, when the bridge can start anything at all. */
  sendLaunch(): void {
    if (!this.ready || !this.bridge.launchOptions) return;
    this.socket.send({ t: "launch", profiles: this.bridge.launchOptions() });
  }

  /** The answer to a `create`. Dropped when the socket has gone meanwhile. */
  sendCreateResult(
    reqId: number,
    result: { sessionId: string } | { code: RemoteCreateErrorCode },
  ): void {
    if (!this.ready) return;
    this.socket.send(
      "sessionId" in result
        ? { t: "created", reqId, sessionId: result.sessionId }
        : { t: "create_error", reqId, code: result.code },
    );
  }

  /**
   * R5 applies as to any message that changes something, but a refused
   * `create` is answered under its own `reqId`, so the phone knows which
   * request did not happen.
   */
  private create(msg: RemoteCreateAsk & { ack: number }): void {
    const verdict = this.socket.ackVerdict(msg.ack);
    if (verdict === "invalid") {
      this.badFrame();
      return;
    }
    if (verdict !== "fresh") {
      this.sendCreateResult(msg.reqId, { code: "stale" });
      return;
    }
    this.onCreate(this, {
      reqId: msg.reqId,
      profileId: msg.profileId,
      launcherId: msg.launcherId,
    });
  }

  /** The answer to a `close`. Dropped when the socket has gone meanwhile. */
  sendCloseResult(sessionId: string, code: RemoteCloseErrorCode | null): void {
    if (!this.ready) return;
    this.socket.send(
      code === null ? { t: "closed", sessionId } : { t: "close_error", sessionId, code },
    );
  }

  /**
   * R5 as for `create`: a `close` that was held back on the way closes nothing
   * and is answered under its session, so the phone knows which one is still open.
   */
  private closeTerminal(sessionId: string, ack: number): void {
    const verdict = this.socket.ackVerdict(ack);
    if (verdict === "invalid") {
      this.badFrame();
      return;
    }
    if (verdict !== "fresh") {
      this.sendCloseResult(sessionId, "stale");
      return;
    }
    this.onClose(this, sessionId);
  }

  /**
   * Liveness (R5): close when the phone has gone quiet, otherwise send the
   * next `beat`. The owner calls this every `E2EE_BEAT_INTERVAL_MS`.
   */
  beat(): void {
    if (!this.ready) return;
    const now = this.now();
    if (now - this.aliveAt > this.limits.beatTimeoutMs) {
      this.shut(REMOTE_CLOSE_BEAT, "beat timeout");
      return;
    }
    this.beatSeq += 1;
    this.beatsOut.set(this.beatSeq, now);
    this.socket.send({ t: "beat", n: this.beatSeq });
  }

  /** A `data`, `exit` or `meta` event from the bridge. */
  handleEvent(event: Extract<RemotePtyEvent, { sessionId: string }>): void {
    if (!this.ready) return;
    const a = this.attached.get(event.sessionId);
    if (!a) return;

    if (event.kind === "data") {
      if (a.stalled) return;
      if (this.socket.bufferedAmount() > this.limits.highWaterBytes) {
        a.stalled = true;
        return;
      }
      const data = ptyBytesAfter(a.sentSeq, event);
      if (!data) return;
      a.sentSeq = event.endSeq;
      this.socket.send({ t: "data", sessionId: event.sessionId, data, endSeq: event.endSeq });
      return;
    }

    // Small and rare, and the client needs them even while output is paused.
    if (event.kind === "exit") {
      this.socket.send({ t: "exit", sessionId: event.sessionId, exitCode: event.exitCode });
    } else {
      this.socket.send({
        t: "meta",
        sessionId: event.sessionId,
        alive: event.alive,
        cols: event.cols,
        rows: event.rows,
        exitCode: event.exitCode,
        commandRunning: event.commandRunning,
      });
    }
  }

  sendTerminals(terminals: RemoteTerminalState[]): void {
    if (!this.ready) return;
    const shape = terminalsShape(terminals);
    if (shape === this.lastShape) {
      // Only previews moved: they refresh every couple of seconds per terminal,
      // so several terminals would otherwise mean a full list every few hundred ms.
      const wait = this.lastTerminalsAt + this.limits.previewCoalesceMs - this.now();
      if (wait > 0) {
        this.previewTimer ??= setTimeout(() => {
          this.previewTimer = null;
          if (this.ready) this.pushTerminals(this.bridge.listTerminals());
        }, wait);
        this.previewTimer.unref();
        return;
      }
    }
    this.pushTerminals(terminals, shape);
  }

  private pushTerminals(terminals: RemoteTerminalState[], shape = terminalsShape(terminals)): void {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = null;
    if (this.socket.bufferedAmount() > this.limits.highWaterBytes) {
      this.terminalsOwed = true;
      return;
    }
    this.terminalsOwed = false;
    this.lastShape = shape;
    this.lastTerminalsAt = this.now();
    this.socket.send({ t: "terminals", terminals });
  }

  /**
   * Call whenever the socket may have drained. Sends the snapshots owed to
   * stalled sessions, one at a time so a large buffer cannot pile up again.
   */
  poll(): void {
    if (!this.ready || !this.stalled) return;
    if (this.socket.bufferedAmount() > this.limits.lowWaterBytes) return;

    if (this.terminalsOwed) this.pushTerminals(this.bridge.listTerminals());
    for (const [sessionId, a] of this.attached) {
      if (!a.stalled) continue;
      if (this.socket.bufferedAmount() > this.limits.highWaterBytes) return;
      this.sendSnapshot(sessionId, a);
    }
  }

  /** Tell the client its device was revoked and cut it off. */
  revoke(): void {
    if (this.closed) return;
    this.socket.send({ t: "error", code: "revoked" });
    this.shut(REMOTE_CLOSE_REVOKED, "revoked");
  }

  /** The socket is gone (or about to be); forget everything about it. */
  dispose(): void {
    for (const sessionId of [...this.attached.keys()]) this.release(sessionId);
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = null;
    if (this.closed) return;
    this.closed = true;
    this.onDispose(this);
  }

  private sizeOf(sessionId: string): { cols: number; rows: number; alive: boolean } | null {
    return this.bridge.listTerminals().find((t) => t.sessionId === sessionId) ?? null;
  }

  private resize(sessionId: string, cols: number, rows: number): void {
    const a = this.attached.get(sessionId);
    if (!a) return;
    const now = this.sizeOf(sessionId);
    // A size this connection did not set came from the desktop since: hand that one back.
    const changedSince = !a.sizeSet || now?.cols !== a.sizeSet.cols || now?.rows !== a.sizeSet.rows;
    const before = now && changedSince ? { cols: now.cols, rows: now.rows } : a.sizeBefore;
    const phoneSized = !before || before.cols !== cols || before.rows !== rows;
    if (!this.bridge.resize(sessionId, cols, rows, phoneSized)) {
      this.error("unknown_session", sessionId);
      return;
    }
    a.sizeBefore = before;
    a.sizeSet = { cols, rows };
  }

  /**
   * Stop following a session. A phone that sized the PTY to itself and then
   * vanished (closed tab, lost network) would leave the desktop pane wrapped at
   * phone width, and the desktop does not re-send a size it thinks is current.
   * Put the size back unless someone else has changed it since.
   */
  private release(sessionId: string): void {
    const a = this.attached.get(sessionId);
    if (!a) return;
    this.attached.delete(sessionId);
    const { sizeBefore, sizeSet } = a;
    if (!sizeBefore || !sizeSet) return;
    if (sizeBefore.cols === sizeSet.cols && sizeBefore.rows === sizeSet.rows) return;
    const now = this.sizeOf(sessionId);
    if (!now?.alive || now.cols !== sizeSet.cols || now.rows !== sizeSet.rows) return;
    this.bridge.resize(sessionId, sizeBefore.cols, sizeBefore.rows, false);
  }

  private attach(sessionId: string): void {
    let a = this.attached.get(sessionId);
    if (!a) {
      if (this.bridge.snapshot(sessionId) === null) {
        this.error("unknown_session", sessionId);
        return;
      }
      if (this.attached.size >= this.limits.maxAttached) {
        // The contract has no dedicated code for the cap.
        this.error("too_many_sessions", sessionId);
        return;
      }
      a = { sentSeq: 0, stalled: false, drawn: false };
      this.attached.set(sessionId, a);
    } else {
      // An explicit re-attach starts over on the client side.
      a.drawn = false;
    }

    if (this.socket.bufferedAmount() > this.limits.highWaterBytes) {
      a.stalled = true;
      return;
    }
    this.sendSnapshot(sessionId, a);
  }

  private sendSnapshot(sessionId: string, a: Attachment): void {
    // Read and send in one synchronous step: no bridge event can land between
    // the read and the moment `sentSeq` starts filtering live data.
    const snap = this.bridge.snapshot(sessionId);
    if (!snap) {
      this.attached.delete(sessionId);
      this.error("unknown_session", sessionId);
      return;
    }
    const reset = a.drawn;
    a.sentSeq = snap.endSeq;
    a.stalled = false;
    a.drawn = true;
    this.socket.send({
      t: "snapshot",
      sessionId,
      buffer: snap.buffer,
      endSeq: snap.endSeq,
      cols: snap.cols,
      rows: snap.rows,
      alive: snap.alive,
      exitCode: snap.exitCode,
      reset,
    });
  }

  /**
   * R5: a message that changes something must have been sent by a phone that
   * was up to date. One that was held back on the way is dropped, with an
   * `error` so the phone can show that the keystroke did not land.
   */
  private isFresh(ack: number, sessionId?: string): boolean {
    const verdict = this.socket.ackVerdict(ack);
    if (verdict === "fresh") return true;
    // More frames than were ever sent: not a delay, a broken or lying client.
    if (verdict === "invalid") this.badFrame();
    else this.error("stale", sessionId);
    return false;
  }

  private beatAnswered(n: number): void {
    if (n > this.beatSeq || n < 1) {
      this.badFrame();
      return;
    }
    // Already counted, or older than one that was: nothing new to learn.
    const sentAt = this.beatsOut.get(n);
    if (sentAt === undefined) return;
    for (const pending of this.beatsOut.keys()) {
      if (pending <= n) this.beatsOut.delete(pending);
    }
    // The send time, not the arrival time: an answer that was held back on
    // the way must not make the phone look more recent than it is.
    if (sentAt > this.aliveAt) this.aliveAt = sentAt;
    this.hooks.onAlive?.();
  }

  private badFrame(): void {
    this.badFrames += 1;
    if (this.badFrames >= this.limits.maxBadFrames) {
      this.fail("bad_message", "too many invalid frames");
    } else {
      this.error("bad_message");
    }
  }

  private error(code: RemoteErrorCode, sessionId?: string): void {
    this.socket.send(
      sessionId === undefined ? { t: "error", code } : { t: "error", code, sessionId },
    );
  }

  private fail(code: RemoteErrorCode, reason: string): void {
    this.error(code);
    this.shut(REMOTE_CLOSE_POLICY, reason);
  }

  private shut(code: number, reason: string): void {
    this.dispose();
    this.socket.close(code, reason);
  }
}

/** Every live connection plus the single bridge subscription that feeds them. */
export class RemoteHub {
  private readonly conns = new Set<RemoteHubConnection>();
  private readonly limits: RemoteHubLimits;
  private unsubscribe: (() => void) | null = null;
  private terminalsTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTerminalsAt = Number.NEGATIVE_INFINITY;
  /** Device id → what that device has asked to be started. */
  private readonly creations = new Map<string, DeviceCreation>();
  /** Device id → what that device has asked to be closed. */
  private readonly closings = new Map<string, DeviceClosing>();

  constructor(
    private readonly bridge: RemotePtyBridge,
    limits: Partial<RemoteHubLimits> = {},
    /** Monotonic: beats and coalescing measure elapsed time, never a date. */
    private readonly now: () => number = monotonicNow,
  ) {
    this.limits = { ...DEFAULT_REMOTE_HUB_LIMITS, ...limits };
  }

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.bridge.subscribe((event) => {
      this.onEvent(event);
    });
  }

  /** Release the bridge subscription and drop every connection (without closing sockets). */
  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.terminalsTimer) clearTimeout(this.terminalsTimer);
    this.terminalsTimer = null;
    for (const conn of [...this.conns]) conn.dispose();
  }

  /** Call once the socket's first frame has decrypted, then feed it that frame. */
  open(
    device: RemoteHubDevice,
    socket: RemoteHubSocket,
    hooks: RemoteHubConnectionHooks = {},
  ): RemoteHubConnection {
    const conn = new RemoteHubConnection(
      device,
      socket,
      this.bridge,
      this.limits,
      this.now,
      hooks,
      (c) => {
        this.conns.delete(c);
      },
      (c, ask) => {
        this.create(c, ask);
      },
      (c, sessionId) => {
        this.close(c, sessionId);
      },
    );
    this.conns.add(conn);
    return conn;
  }

  /** One round of liveness: drop the quiet sockets, ask the rest. */
  beat(): void {
    for (const conn of [...this.conns]) conn.beat();
  }

  connections(): RemoteHubConnection[] {
    return [...this.conns];
  }

  /** Resync the sockets that drained. Cheap when nothing is stalled. */
  poll(): void {
    for (const conn of this.conns) conn.poll();
  }

  private onEvent(event: RemotePtyEvent): void {
    if (event.kind === "terminals") {
      this.scheduleTerminals();
      return;
    }
    if (event.kind === "launch") {
      // Rare (a profile or a tool was added or removed) and small.
      for (const conn of this.conns) conn.sendLaunch();
      return;
    }
    for (const conn of this.conns) conn.handleEvent(event);
  }

  /**
   * A fresh `create` from a device. Everything that bounds what a phone can
   * start is decided here, per device and not per socket; which terminal the
   * ids stand for is the bridge's lookup in the desktop's own list.
   */
  private create(conn: RemoteHubConnection, ask: RemoteCreateAsk): void {
    const refuse = (code: RemoteCreateErrorCode): void => {
      conn.sendCreateResult(ask.reqId, { code });
    };
    if (!this.bridge.createTerminal) {
      refuse("desktop_unavailable");
      return;
    }
    let state = this.creations.get(conn.device.id);
    if (!state) {
      state = { inFlight: false, recent: [], opened: new Map() };
      this.creations.set(conn.device.id, state);
    }
    if (state.inFlight) {
      refuse("busy");
      return;
    }
    const now = this.now();
    state.recent = state.recent.filter((at) => now - at < this.limits.createWindowMs);
    if (state.recent.length >= this.limits.createPerWindow) {
      refuse("rate_limited");
      return;
    }
    const listed = new Set(this.bridge.listTerminals().map((t) => t.sessionId));
    for (const [sessionId, at] of state.opened) {
      if (!listed.has(sessionId) && now - at >= this.limits.createdGraceMs) {
        state.opened.delete(sessionId);
      }
    }
    if (state.opened.size >= this.limits.maxCreatedTerminals) {
      refuse("too_many");
      return;
    }

    // Counted whatever comes of it: guessing ids is as limited as starting terminals.
    state.recent.push(now);
    state.inFlight = true;
    const settled = state;
    let asked: Promise<RemoteCreateResult>;
    try {
      asked = this.bridge.createTerminal(ask.profileId, ask.launcherId, () => !conn.isClosed);
    } catch {
      asked = Promise.resolve({ ok: false, code: "failed" });
    }
    asked
      .catch((): RemoteCreateResult => ({ ok: false, code: "failed" }))
      .then((result) => {
        settled.inFlight = false;
        if (result.ok) {
          settled.opened.set(result.sessionId, this.now());
          conn.sendCreateResult(ask.reqId, { sessionId: result.sessionId });
        } else {
          conn.sendCreateResult(ask.reqId, { code: result.code });
        }
      })
      .catch(() => {
        settled.inFlight = false;
      });
  }

  /**
   * A fresh `close` from a device. Bounded per device, not per socket. Only a
   * session in the desktop's current list is ever handed on; which window
   * closes it, and how, is the bridge's business.
   */
  private close(conn: RemoteHubConnection, sessionId: string): void {
    const refuse = (code: RemoteCloseErrorCode): void => {
      conn.sendCloseResult(sessionId, code);
    };
    if (!this.bridge.closeTerminal) {
      refuse("desktop_unavailable");
      return;
    }
    let state = this.closings.get(conn.device.id);
    if (!state) {
      state = { inFlight: false, recent: [] };
      this.closings.set(conn.device.id, state);
    }
    if (state.inFlight) {
      refuse("busy");
      return;
    }
    const now = this.now();
    state.recent = state.recent.filter((at) => now - at < this.limits.closeWindowMs);
    if (state.recent.length >= this.limits.closePerWindow) {
      refuse("rate_limited");
      return;
    }
    // Counted whatever comes of it, an unknown id included.
    state.recent.push(now);
    if (!this.bridge.listTerminals().some((t) => t.sessionId === sessionId)) {
      refuse("unknown_session");
      return;
    }

    state.inFlight = true;
    const settled = state;
    let asked: Promise<RemoteCloseResult>;
    try {
      asked = this.bridge.closeTerminal(sessionId, () => !conn.isClosed);
    } catch {
      asked = Promise.resolve({ ok: false, code: "failed" });
    }
    asked
      .catch((): RemoteCloseResult => ({ ok: false, code: "failed" }))
      .then((result) => {
        settled.inFlight = false;
        conn.sendCloseResult(sessionId, result.ok ? null : result.code);
      })
      .catch(() => {
        settled.inFlight = false;
      });
  }

  private scheduleTerminals(): void {
    if (this.terminalsTimer) return;
    const wait = this.lastTerminalsAt + this.limits.terminalsCoalesceMs - this.now();
    if (wait <= 0) {
      this.broadcastTerminals();
      return;
    }
    this.terminalsTimer = setTimeout(() => {
      this.terminalsTimer = null;
      this.broadcastTerminals();
    }, wait);
    this.terminalsTimer.unref();
  }

  private broadcastTerminals(): void {
    this.lastTerminalsAt = this.now();
    if (this.conns.size === 0) return;
    const terminals = this.bridge.listTerminals();
    for (const conn of this.conns) conn.sendTerminals(terminals);
  }
}
