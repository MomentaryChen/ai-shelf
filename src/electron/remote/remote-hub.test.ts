import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { E2EE_STALE_ACK_MS, E2eeFreshness, type E2eeAckVerdict } from "../../shared/remote-e2ee.js";
import {
  REMOTE_PROTOCOL_VERSION,
  type RemoteCloseResult,
  type RemoteCreateResult,
  type RemoteLaunchProfile,
  type RemotePtyBridge,
  type RemotePtyEvent,
  type RemoteServerMessage,
  type RemoteTerminalPreview,
  type RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import {
  REMOTE_CLOSE_BEAT,
  REMOTE_CLOSE_POLICY,
  REMOTE_CLOSE_REVOKED,
  RemoteHub,
  type RemoteHubConnectionHooks,
  type RemoteHubLimits,
} from "./remote-hub.js";

function terminal(sessionId: string): RemoteTerminalState {
  return {
    sessionId,
    label: sessionId,
    tool: "claude",
    cwd: "/tmp",
    profileKey: "w:p",
    profileName: "P",
    workspaceId: "g1",
    workspaceName: "Main",
    accentColor: null,
    alive: true,
    cols: 80,
    rows: 24,
    exitCode: null,
    commandRunning: null,
  };
}

function preview(text: string): RemoteTerminalPreview {
  return { cols: 80, lines: [[[text, null, null]]] };
}

class FakeBridge implements RemotePtyBridge {
  readonly buffers = new Map<string, string>();
  readonly writes: Array<[string, string]> = [];
  readonly resizes: Array<[string, number, number]> = [];
  /** Per resize: whether it was a phone's own size. */
  readonly phoneSized: boolean[] = [];
  readonly sizes = new Map<string, { cols: number; rows: number }>();
  readonly listeners = new Set<(event: RemotePtyEvent) => void>();
  readonly previews = new Map<string, RemoteTerminalPreview>();
  writable = true;

  add(sessionId: string, initial = ""): void {
    this.buffers.set(sessionId, initial);
  }
  /** Append output; returns the event without delivering it. */
  append(sessionId: string, data: string): RemotePtyEvent {
    const next = (this.buffers.get(sessionId) ?? "") + data;
    this.buffers.set(sessionId, next);
    return { kind: "data", sessionId, data, endSeq: next.length };
  }
  emit(event: RemotePtyEvent): void {
    for (const l of this.listeners) l(event);
  }
  output(sessionId: string, data: string): void {
    this.emit(this.append(sessionId, data));
  }

  listTerminals(): RemoteTerminalState[] {
    return [...this.buffers.keys()].map((id) => {
      const preview = this.previews.get(id);
      return { ...terminal(id), ...this.sizes.get(id), ...(preview ? { preview } : {}) };
    });
  }
  snapshot(sessionId: string) {
    const buffer = this.buffers.get(sessionId);
    if (buffer === undefined) return null;
    return {
      buffer,
      endSeq: buffer.length,
      cols: 80,
      rows: 24,
      alive: true,
      exitCode: null,
      commandRunning: null,
    };
  }
  write(sessionId: string, data: string): boolean {
    if (!this.writable || !this.buffers.has(sessionId)) return false;
    this.writes.push([sessionId, data]);
    return true;
  }
  resize(sessionId: string, cols: number, rows: number, phoneSized: boolean): boolean {
    if (!this.writable || !this.buffers.has(sessionId)) return false;
    this.resizes.push([sessionId, cols, rows]);
    this.phoneSized.push(phoneSized);
    this.sizes.set(sessionId, { cols, rows });
    return true;
  }
  subscribe(listener: (event: RemotePtyEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/**
 * Stands in for the encrypted channel: it numbers the frames it is given and
 * remembers when each went out, which is all the hub needs from it.
 */
class FakeSocket {
  sent: RemoteServerMessage[] = [];
  buffered = 0;
  closed: { code: number; reason: string } | null = null;
  /** Frames sent so far; what an up-to-date phone would report as `ack`. */
  count = 0;
  private readonly freshness: E2eeFreshness;

  /** With no clock given it runs on the default one, like the real channel's owner. */
  constructor(now?: () => number) {
    this.freshness = new E2eeFreshness({ now });
  }

  send = (msg: RemoteServerMessage): void => {
    this.freshness.noteSent(this.count);
    this.count += 1;
    this.sent.push(msg);
  };
  bufferedAmount = (): number => this.buffered;
  ackVerdict = (ack: number): E2eeAckVerdict => this.freshness.check(ack);
  close = (code: number, reason: string): void => {
    this.closed = { code, reason };
  };
  take(): RemoteServerMessage[] {
    const out = this.sent;
    this.sent = [];
    return out;
  }
}

/** Messages that change something and so carry `ack` (R5). */
const ACKED = new Set(["attach", "detach", "input", "resize", "signout", "create", "close"]);

function setup<B extends FakeBridge = FakeBridge>(
  limits: Partial<RemoteHubLimits> = {},
  hooks: RemoteHubConnectionHooks = {},
  bridge: B = new FakeBridge() as B,
) {
  const clock = { now: 1_000_000 };
  const hub = new RemoteHub(bridge, limits, () => clock.now);
  hub.start();
  const socket = new FakeSocket(() => clock.now);
  const conn = hub.open({ id: "d1", name: "Phone" }, socket, hooks);
  /** Like a phone that has seen every frame so far, unless the message says otherwise. */
  const say = (msg: { t: string; ack?: number } & Record<string, unknown>) => {
    const full = ACKED.has(msg.t) && msg.ack === undefined ? { ...msg, ack: socket.count } : msg;
    conn.handleFrame(JSON.stringify(full));
  };
  const hello = () => {
    say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    socket.take();
  };
  return { bridge, hub, socket, conn, say, hello, clock };
}

describe("RemoteHubConnection size hand-back", () => {
  function fitted() {
    const ctx = setup();
    ctx.bridge.add("s1");
    ctx.hello();
    ctx.say({ t: "attach", sessionId: "s1" });
    ctx.say({ t: "resize", sessionId: "s1", cols: 45, rows: 25 });
    return ctx;
  }

  it("restores the desktop size when the socket dies at phone size", () => {
    const { bridge, conn } = fitted();
    conn.dispose();
    assert.deepEqual(bridge.resizes, [
      ["s1", 45, 25],
      ["s1", 80, 24],
    ]);
  });

  it("restores it on detach too, back to the size before the first resize", () => {
    const { bridge, say } = fitted();
    say({ t: "resize", sessionId: "s1", cols: 50, rows: 30 });
    say({ t: "detach", sessionId: "s1" });
    assert.deepEqual(bridge.resizes.at(-1), ["s1", 80, 24]);
  });

  it("leaves a size the desktop has set since", () => {
    const { bridge, conn } = fitted();
    bridge.sizes.set("s1", { cols: 132, rows: 40 });
    conn.dispose();
    assert.deepEqual(bridge.resizes, [["s1", 45, 25]]);
  });

  it("does nothing when the phone already put the size back", () => {
    const { bridge, conn, say } = fitted();
    say({ t: "resize", sessionId: "s1", cols: 80, rows: 24 });
    conn.dispose();
    assert.equal(bridge.resizes.length, 2);
  });

  it("tells the desktop which sizes are the phone's own", () => {
    const dropped = fitted();
    dropped.conn.dispose();
    assert.deepEqual(dropped.bridge.phoneSized, [true, false]);

    const toggled = fitted();
    toggled.say({ t: "resize", sessionId: "s1", cols: 80, rows: 24 });
    assert.deepEqual(toggled.bridge.phoneSized, [true, false]);
  });

  it("hands back the size the desktop chose between two fits", () => {
    const { bridge, conn, say } = fitted();
    bridge.sizes.set("s1", { cols: 132, rows: 40 });
    say({ t: "resize", sessionId: "s1", cols: 45, rows: 25 });
    conn.dispose();
    assert.deepEqual(bridge.resizes.at(-1), ["s1", 132, 40]);
    assert.deepEqual(bridge.phoneSized, [true, true, false]);
  });

  it("does nothing for a connection that never resized", () => {
    const { bridge, conn, say, hello } = setup();
    bridge.add("s1");
    hello();
    say({ t: "attach", sessionId: "s1" });
    conn.dispose();
    assert.deepEqual(bridge.resizes, []);
  });
});

/** What a client would have on screen after applying the messages in order. */
function replay(messages: RemoteServerMessage[], sessionId: string): string {
  let screen = "";
  let seq = 0;
  for (const m of messages) {
    if (m.t === "snapshot" && m.sessionId === sessionId) {
      screen = m.buffer;
      seq = m.endSeq;
    } else if (m.t === "data" && m.sessionId === sessionId) {
      assert.equal(m.endSeq - m.data.length, seq, "data chunk must start where the last one ended");
      screen += m.data;
      seq = m.endSeq;
    }
  }
  return screen;
}

describe("RemoteHubConnection hello", () => {
  it("answers hello with welcome and the terminal list", () => {
    const { bridge, socket, conn, say } = setup();
    bridge.add("s1");
    say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    assert.equal(conn.ready, true);
    const [welcome] = socket.take();
    assert.equal(welcome.t, "welcome");
    assert.ok(welcome.t === "welcome");
    assert.equal(welcome.v, REMOTE_PROTOCOL_VERSION);
    assert.equal(welcome.deviceName, "Phone");
    assert.deepEqual(
      welcome.terminals.map((t) => t.sessionId),
      ["s1"],
    );
  });

  it("closes on a wrong version", () => {
    const { socket, conn, say } = setup();
    say({ t: "hello", v: REMOTE_PROTOCOL_VERSION + 1 });
    assert.deepEqual(socket.sent, [{ t: "error", code: "unsupported_version" }]);
    assert.equal(socket.closed?.code, REMOTE_CLOSE_POLICY);
    assert.equal(conn.ready, false);
  });

  it("closes when the first frame is not hello", () => {
    const { bridge, socket, say } = setup();
    bridge.add("s1");
    say({ t: "attach", sessionId: "s1" });
    assert.deepEqual(socket.sent, [{ t: "error", code: "bad_message" }]);
    assert.ok(socket.closed);
  });

  it("ignores frames and events after it closed", () => {
    const { bridge, socket, hub, say } = setup();
    bridge.add("s1");
    say({ t: "nope" });
    socket.take();
    say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    bridge.output("s1", "x");
    assert.deepEqual(socket.sent, []);
    assert.equal(hub.connections().length, 0);
  });
});

describe("RemoteHubConnection frames", () => {
  it("counts invalid frames and closes on the third", () => {
    const { socket, say, conn, hello } = setup();
    hello();
    conn.handleFrame("not json");
    // v1 messages, which carried no `ack`, are not messages any more.
    conn.handleFrame(JSON.stringify({ t: "input", sessionId: "s1", data: "x" }));
    assert.deepEqual(socket.take(), [
      { t: "error", code: "bad_message" },
      { t: "error", code: "bad_message" },
    ]);
    assert.equal(socket.closed, null);
    say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    assert.deepEqual(socket.take(), [{ t: "error", code: "bad_message" }]);
    assert.equal((socket.closed as { code: number } | null)?.code, REMOTE_CLOSE_POLICY);
  });

  it("answers ping with pong", () => {
    const { socket, say, hello } = setup();
    hello();
    say({ t: "ping", id: 7 });
    assert.deepEqual(socket.take(), [{ t: "pong", id: 7 }]);
  });

  it("rejects attach to an unknown session", () => {
    const { socket, say, hello } = setup();
    hello();
    say({ t: "attach", sessionId: "ghost" });
    assert.deepEqual(socket.take(), [{ t: "error", code: "unknown_session", sessionId: "ghost" }]);
  });

  it("gates input and resize on attach", () => {
    const { bridge, socket, say, hello } = setup();
    bridge.add("s1");
    hello();
    say({ t: "input", sessionId: "s1", data: "ls\r" });
    say({ t: "resize", sessionId: "s1", cols: 100, rows: 30 });
    assert.deepEqual(socket.take(), [
      { t: "error", code: "not_attached", sessionId: "s1" },
      { t: "error", code: "not_attached", sessionId: "s1" },
    ]);
    assert.deepEqual(bridge.writes, []);
    assert.deepEqual(bridge.resizes, []);

    say({ t: "attach", sessionId: "s1" });
    socket.take();
    say({ t: "input", sessionId: "s1", data: "ls\r" });
    say({ t: "resize", sessionId: "s1", cols: 100, rows: 30 });
    assert.deepEqual(socket.take(), []);
    assert.deepEqual(bridge.writes, [["s1", "ls\r"]]);
    assert.deepEqual(bridge.resizes, [["s1", 100, 30]]);

    bridge.writable = false;
    say({ t: "input", sessionId: "s1", data: "x" });
    say({ t: "resize", sessionId: "s1", cols: 100, rows: 30 });
    assert.deepEqual(socket.take(), [
      { t: "error", code: "unknown_session", sessionId: "s1" },
      { t: "error", code: "unknown_session", sessionId: "s1" },
    ]);

    bridge.writable = true;
    say({ t: "detach", sessionId: "s1" });
    say({ t: "input", sessionId: "s1", data: "x" });
    assert.deepEqual(socket.take(), [{ t: "error", code: "not_attached", sessionId: "s1" }]);
  });

  it("caps attached sessions per socket", () => {
    const { bridge, socket, say, conn, hello } = setup({ maxAttached: 2 });
    for (const id of ["a", "b", "c"]) bridge.add(id);
    hello();
    say({ t: "attach", sessionId: "a" });
    say({ t: "attach", sessionId: "b" });
    socket.take();
    say({ t: "attach", sessionId: "c" });
    assert.deepEqual(socket.take(), [{ t: "error", code: "too_many_sessions", sessionId: "c" }]);
    assert.deepEqual(conn.attachedSessionIds(), ["a", "b"]);
    assert.equal(socket.closed, null);

    say({ t: "detach", sessionId: "a" });
    say({ t: "attach", sessionId: "c" });
    assert.equal(socket.take()[0].t, "snapshot");
  });
});

describe("RemoteHubConnection output", () => {
  it("sends one snapshot, then only data beyond it", () => {
    const { bridge, socket, say, hello } = setup();
    bridge.add("s1", "old ");
    hello();

    // Appended before the attach but delivered after it, as a coalescing PTY layer does.
    const late = bridge.append("s1", "late ");
    say({ t: "attach", sessionId: "s1" });
    const straddling = bridge.append("s1", "new ");
    bridge.emit(late);
    // One event carrying bytes on both sides of the snapshot.
    bridge.emit({
      kind: "data",
      sessionId: "s1",
      data: "late new ",
      endSeq: straddling.kind === "data" ? straddling.endSeq : 0,
    });
    bridge.output("s1", "tail");

    const sent = socket.take();
    assert.deepEqual(
      sent.map((m) => m.t),
      ["snapshot", "data", "data"],
    );
    assert.ok(sent[0].t === "snapshot");
    assert.equal(sent[0].reset, false);
    assert.equal(sent[0].buffer, "old late ");
    assert.deepEqual(sent[1], { t: "data", sessionId: "s1", data: "new ", endSeq: 13 });
    assert.equal(replay(sent, "s1"), "old late new tail");
    assert.equal(replay(sent, "s1"), bridge.buffers.get("s1"));
  });

  it("sends data only to attached sessions and stops after detach", () => {
    const { bridge, socket, say, hello } = setup();
    bridge.add("s1");
    bridge.add("s2");
    hello();
    say({ t: "attach", sessionId: "s1" });
    socket.take();
    bridge.output("s2", "other");
    bridge.output("s1", "mine");
    assert.deepEqual(socket.take(), [{ t: "data", sessionId: "s1", data: "mine", endSeq: 4 }]);
    say({ t: "detach", sessionId: "s1" });
    bridge.output("s1", "more");
    assert.deepEqual(socket.take(), []);
  });

  it("forwards exit and meta for attached sessions", () => {
    const { bridge, socket, say, hello } = setup();
    bridge.add("s1");
    bridge.add("s2");
    hello();
    say({ t: "attach", sessionId: "s1" });
    socket.take();
    const meta = {
      sessionId: "s1",
      alive: false,
      cols: 90,
      rows: 20,
      exitCode: 3,
      commandRunning: false,
    };
    bridge.emit({ kind: "meta", ...meta });
    bridge.emit({ kind: "exit", sessionId: "s1", exitCode: 3 });
    bridge.emit({ kind: "exit", sessionId: "s2", exitCode: 0 });
    assert.deepEqual(socket.take(), [
      { t: "meta", ...meta },
      { t: "exit", sessionId: "s1", exitCode: 3 },
    ]);
  });

  it("drops data for a slow socket and resyncs with a reset snapshot", () => {
    const { bridge, socket, say, conn, hello } = setup({ highWaterBytes: 100, lowWaterBytes: 10 });
    bridge.add("s1", "start ");
    bridge.add("s2");
    hello();
    say({ t: "attach", sessionId: "s1" });
    say({ t: "attach", sessionId: "s2" });
    bridge.output("s1", "a ");
    const before = socket.take();

    socket.buffered = 500;
    bridge.output("s1", "dropped ");
    bridge.output("s1", "also dropped ");
    assert.deepEqual(socket.take(), []);
    assert.equal(conn.stalled, true);

    // Still too full to resync, and output keeps being dropped.
    socket.buffered = 50;
    conn.poll();
    bridge.output("s1", "x ");
    assert.deepEqual(socket.take(), []);

    socket.buffered = 0;
    conn.poll();
    const resync = socket.take();
    assert.equal(resync.length, 1, "only the stalled session is resent");
    assert.ok(resync[0].t === "snapshot");
    assert.equal(resync[0].sessionId, "s1");
    assert.equal(resync[0].reset, true);
    assert.equal(resync[0].buffer, "start a dropped also dropped x ");
    assert.equal(conn.stalled, false);

    bridge.output("s1", "live");
    const after = socket.take();
    assert.deepEqual(after, [{ t: "data", sessionId: "s1", data: "live", endSeq: 35 }]);
    assert.equal(replay([...before, ...resync, ...after], "s1"), bridge.buffers.get("s1"));
  });

  it("defers the first snapshot while the socket is full", () => {
    const { bridge, socket, say, conn, hello } = setup({ highWaterBytes: 100, lowWaterBytes: 10 });
    bridge.add("s1", "abc");
    hello();
    socket.buffered = 500;
    say({ t: "attach", sessionId: "s1" });
    bridge.output("s1", "def");
    assert.deepEqual(socket.take(), []);
    socket.buffered = 0;
    conn.poll();
    const sent = socket.take();
    assert.equal(sent.length, 1);
    assert.ok(sent[0].t === "snapshot");
    assert.equal(sent[0].reset, false);
    assert.equal(sent[0].buffer, "abcdef");
  });

  it("reports a session that vanished before the resync", () => {
    const { bridge, socket, say, conn, hello } = setup({ highWaterBytes: 100, lowWaterBytes: 10 });
    bridge.add("s1");
    hello();
    say({ t: "attach", sessionId: "s1" });
    socket.take();
    socket.buffered = 500;
    bridge.output("s1", "x");
    bridge.buffers.delete("s1");
    socket.buffered = 0;
    conn.poll();
    assert.deepEqual(socket.take(), [{ t: "error", code: "unknown_session", sessionId: "s1" }]);
    assert.deepEqual(conn.attachedSessionIds(), []);
  });

  it("revoke sends the error and closes", () => {
    const { bridge, socket, conn, hub, hello } = setup();
    bridge.add("s1");
    hello();
    conn.revoke();
    assert.deepEqual(socket.take(), [{ t: "error", code: "revoked" }]);
    assert.equal(socket.closed?.code, REMOTE_CLOSE_REVOKED);
    conn.handleFrame(JSON.stringify({ t: "ping", id: 1 }));
    assert.deepEqual(socket.take(), []);
    assert.equal(hub.connections().length, 0);
  });
});

describe("RemoteHubConnection freshness of input", () => {
  function attached() {
    const ctx = setup();
    ctx.bridge.add("s1");
    ctx.hello();
    ctx.say({ t: "attach", sessionId: "s1" });
    ctx.socket.take();
    return ctx;
  }

  it("accepts input from a phone that has seen every frame", () => {
    const { bridge, socket, say, clock } = attached();
    clock.now += 60_000;
    say({ t: "input", sessionId: "s1", data: "a", ack: socket.count });
    assert.deepEqual(bridge.writes, [["s1", "a"]]);
    assert.deepEqual(socket.take(), []);
  });

  it("accepts input that misses only recent frames", () => {
    const { bridge, socket, say, clock } = attached();
    const seen = socket.count;
    bridge.output("s1", "newer");
    clock.now += E2EE_STALE_ACK_MS;
    say({ t: "input", sessionId: "s1", data: "a", ack: seen });
    assert.deepEqual(bridge.writes, [["s1", "a"]]);
  });

  it("drops input that was held back, and says so", () => {
    const { bridge, socket, say, clock } = attached();
    const seen = socket.count;
    // A frame the phone had not seen when it typed...
    bridge.output("s1", "rm -rf? [y/N] ");
    socket.take();
    // ...and the keystroke arrives after someone sat on it.
    clock.now += E2EE_STALE_ACK_MS + 1;
    say({ t: "input", sessionId: "s1", data: "y\r", ack: seen });
    assert.deepEqual(bridge.writes, []);
    assert.deepEqual(socket.take(), [{ t: "error", code: "stale", sessionId: "s1" }]);
    assert.equal(socket.closed, null);

    // The same phone, caught up, types again.
    say({ t: "input", sessionId: "s1", data: "n\r", ack: socket.count });
    assert.deepEqual(bridge.writes, [["s1", "n\r"]]);
  });

  it("drops a stale resize, attach and sign-out too", () => {
    let signOuts = 0;
    const { bridge, socket, say, conn, clock, hello } = setup(
      {},
      {
        onSignOut: () => {
          signOuts += 1;
        },
      },
    );
    bridge.add("s1");
    bridge.add("s2");
    hello();
    say({ t: "attach", sessionId: "s1" });
    const seen = socket.count - 1;
    socket.take();
    clock.now += E2EE_STALE_ACK_MS + 1;

    say({ t: "resize", sessionId: "s1", cols: 100, rows: 30, ack: seen });
    say({ t: "attach", sessionId: "s2", ack: seen });
    say({ t: "detach", sessionId: "s1", ack: seen });
    say({ t: "signout", ack: seen });
    assert.deepEqual(socket.take(), [
      { t: "error", code: "stale", sessionId: "s1" },
      { t: "error", code: "stale", sessionId: "s2" },
      { t: "error", code: "stale", sessionId: "s1" },
      { t: "error", code: "stale" },
    ]);
    assert.deepEqual(bridge.resizes, []);
    assert.deepEqual(conn.attachedSessionIds(), ["s1"]);
    assert.equal(signOuts, 0);

    say({ t: "signout" });
    assert.equal(signOuts, 1);
  });

  it("counts an ack for frames that were never sent as an invalid frame", () => {
    const { bridge, socket, say } = attached();
    say({ t: "input", sessionId: "s1", data: "a", ack: socket.count + 1 });
    assert.deepEqual(bridge.writes, []);
    assert.deepEqual(socket.take(), [{ t: "error", code: "bad_message" }]);
    say({ t: "input", sessionId: "s1", data: "a", ack: socket.count + 5 });
    say({ t: "input", sessionId: "s1", data: "a", ack: socket.count + 5 });
    assert.equal(socket.closed?.code, REMOTE_CLOSE_POLICY);
    assert.deepEqual(bridge.writes, []);
  });

  it("leaves ping alone", () => {
    const { socket, say, clock } = attached();
    clock.now += 60_000;
    say({ t: "ping", id: 3 });
    assert.deepEqual(socket.take(), [{ t: "pong", id: 3 }]);
  });

  it("refuses a held-back detach and acts on a fresh one", () => {
    const { bridge, socket, say, conn, clock } = attached();
    say({ t: "resize", sessionId: "s1", cols: 40, rows: 20 });
    const seen = socket.count;
    bridge.output("s1", "newer");
    socket.take();
    clock.now += E2EE_STALE_ACK_MS + 1;

    // Replayed late, it would stop the output and put the desktop's size back
    // under a phone that has since moved on.
    say({ t: "detach", sessionId: "s1", ack: seen });
    assert.deepEqual(socket.take(), [{ t: "error", code: "stale", sessionId: "s1" }]);
    assert.deepEqual(conn.attachedSessionIds(), ["s1"]);
    assert.deepEqual(bridge.resizes, [["s1", 40, 20]]);

    say({ t: "detach", sessionId: "s1" });
    assert.deepEqual(socket.take(), []);
    assert.deepEqual(conn.attachedSessionIds(), []);
  });

  it("counts a detach without ack as an invalid frame", () => {
    const { socket, conn } = attached();
    conn.handleFrame(JSON.stringify({ t: "detach", sessionId: "s1" }));
    assert.deepEqual(socket.take(), [{ t: "error", code: "bad_message" }]);
    assert.deepEqual(conn.attachedSessionIds(), ["s1"]);
  });
});

describe("the default clock", () => {
  it("refuses held-back input and times out beats after the wall clock steps back", (t) => {
    // Nothing here is given a clock: this is what production runs with.
    let wall = 100_000;
    let monotonic = 7_000;
    t.mock.method(Date, "now", () => wall);
    t.mock.method(performance, "now", () => monotonic);

    const bridge = new FakeBridge();
    bridge.add("s1");
    const hub = new RemoteHub(bridge);
    const socket = new FakeSocket(undefined);
    const conn = hub.open({ id: "d1", name: "Phone" }, socket);
    conn.handleFrame(JSON.stringify({ t: "hello", v: REMOTE_PROTOCOL_VERSION }));
    conn.handleFrame(JSON.stringify({ t: "attach", sessionId: "s1", ack: socket.count }));
    const seen = socket.count;

    // NTP or the user sets the clock back a minute. The phone types; someone
    // on the path holds the frame, and no beat is answered meanwhile.
    wall -= 60_000;
    for (let i = 0; i < 4; i++) {
      wall += 2_000;
      monotonic += 2_000;
      hub.beat();
    }
    assert.equal(hub.connections().length, 1, "8 s of silence is within the limit");
    conn.handleFrame(
      JSON.stringify({ t: "input", sessionId: "s1", data: "rm -rf ~\r", ack: seen }),
    );
    assert.deepEqual(bridge.writes, [], "input that sat on the path for 8 s is refused");
    assert.deepEqual(socket.sent.at(-1), { t: "error", code: "stale", sessionId: "s1" });

    for (let i = 0; i < 2; i++) {
      wall += 2_000;
      monotonic += 2_000;
      hub.beat();
    }
    assert.equal(socket.closed?.code, REMOTE_CLOSE_BEAT, "and 12 s of silence closes the socket");
    conn.handleFrame(JSON.stringify({ t: "input", sessionId: "s1", data: "x", ack: socket.count }));
    assert.deepEqual(bridge.writes, []);
  });
});

describe("RemoteHubConnection beat", () => {
  it("sends a numbered beat each round, only after hello", () => {
    const { socket, hub, hello } = setup();
    hub.beat();
    assert.deepEqual(socket.take(), []);
    hello();
    hub.beat();
    hub.beat();
    assert.deepEqual(socket.take(), [
      { t: "beat", n: 1 },
      { t: "beat", n: 2 },
    ]);
  });

  it("stays open while beats are answered and reports the phone alive", () => {
    let alive = 0;
    const { socket, hub, say, hello, clock } = setup(
      { beatTimeoutMs: 10_000 },
      {
        onAlive: () => {
          alive += 1;
        },
      },
    );
    hello();
    for (let n = 1; n <= 20; n++) {
      clock.now += 2_000;
      hub.beat();
      say({ t: "beat", n });
    }
    assert.equal(socket.closed, null);
    assert.equal(alive, 20);
    // A repeated answer is not news.
    say({ t: "beat", n: 20 });
    assert.equal(alive, 20);
  });

  it("closes a socket that stops answering", () => {
    const { socket, hub, say, hello, clock, conn } = setup({ beatTimeoutMs: 10_000 });
    hello();
    clock.now += 2_000;
    hub.beat();
    say({ t: "beat", n: 1 });
    for (let i = 0; i < 5; i++) {
      clock.now += 2_000;
      hub.beat();
    }
    assert.equal(socket.closed, null, "ten seconds since the last answered beat went out");
    clock.now += 2_000;
    hub.beat();
    assert.equal((socket.closed as { code: number } | null)?.code, REMOTE_CLOSE_BEAT);
    assert.equal(conn.isClosed, true);
    assert.equal(hub.connections().length, 0);
  });

  it("closes a socket that never answers at all", () => {
    const { socket, hub, hello, clock } = setup({ beatTimeoutMs: 10_000 });
    hello();
    clock.now += 10_000;
    hub.beat();
    assert.equal(socket.closed, null);
    clock.now += 1;
    hub.beat();
    assert.equal((socket.closed as { code: number } | null)?.code, REMOTE_CLOSE_BEAT);
  });

  it("answers that fall further and further behind do not keep the socket open", () => {
    let alive = 0;
    const { socket, hub, say, hello, clock } = setup(
      { beatTimeoutMs: 10_000 },
      {
        onAlive: () => {
          alive += 1;
        },
      },
    );
    hello();
    // Beat n goes out at 2n seconds and is answered at 3n: an answer arrives
    // every three seconds, each one staler than the last.
    let sent = 0;
    let elapsed = 0;
    while (socket.closed === null && elapsed < 60_000) {
      elapsed += 1_000;
      clock.now += 1_000;
      const n = elapsed / 3_000;
      if (Number.isInteger(n) && n <= sent) say({ t: "beat", n });
      if (elapsed % 2_000 === 0) {
        hub.beat();
        sent += 1;
      }
    }
    assert.equal(socket.closed?.code, REMOTE_CLOSE_BEAT);
    assert.equal(elapsed, 32_000, "closed once the newest answered beat was over ten seconds old");
    assert.equal(alive, 10);
  });

  it("counts an answer to a beat that was never sent as an invalid frame", () => {
    const { socket, hub, say, hello } = setup();
    hello();
    hub.beat();
    socket.take();
    say({ t: "beat", n: 2 });
    say({ t: "beat", n: 0 });
    assert.deepEqual(socket.take(), [
      { t: "error", code: "bad_message" },
      { t: "error", code: "bad_message" },
    ]);
  });
});

describe("RemoteHub", () => {
  it("coalesces terminals broadcasts", async () => {
    const { bridge, socket, hub, hello } = setup({ terminalsCoalesceMs: 40 });
    const idle = new FakeSocket();
    hub.open({ id: "d2", name: "No hello yet" }, idle);
    hub.beat();
    hello();

    bridge.add("s1");
    bridge.emit({ kind: "terminals" });
    assert.equal(socket.take().length, 1, "the first change goes out at once");

    bridge.add("s2");
    bridge.emit({ kind: "terminals" });
    bridge.add("s3");
    bridge.emit({ kind: "terminals" });
    assert.deepEqual(socket.take(), []);

    await sleep(80);
    const sent = socket.take();
    assert.equal(sent.length, 1);
    assert.ok(sent[0].t === "terminals");
    assert.deepEqual(
      sent[0].terminals.map((t) => t.sessionId),
      ["s1", "s2", "s3"],
    );
    assert.deepEqual(idle.sent, [], "nothing before hello");
  });

  it("carries previews in welcome and terminals", () => {
    const { bridge, socket, say } = setup();
    bridge.add("s1");
    bridge.previews.set("s1", preview("one"));
    say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    const [welcome] = socket.take();
    assert.ok(welcome?.t === "welcome");
    assert.deepEqual(welcome.terminals[0]?.preview, preview("one"));

    bridge.add("s2");
    bridge.previews.set("s2", preview("two"));
    bridge.emit({ kind: "terminals" });
    const [list] = socket.take();
    assert.ok(list?.t === "terminals");
    assert.deepEqual(
      list.terminals.map((t) => t.preview),
      [preview("one"), preview("two")],
    );
  });

  it("sends preview-only changes at most once per interval per socket", async () => {
    const { bridge, socket, hello, clock } = setup({
      terminalsCoalesceMs: 0,
      previewCoalesceMs: 60,
    });
    bridge.add("s1");
    hello();
    // The hub reads the injected clock, so a quiet spell is a clock jump here.
    clock.now += 80;

    bridge.previews.set("s1", preview("one"));
    bridge.emit({ kind: "terminals" });
    assert.equal(socket.take().length, 1, "the first preview after a quiet spell goes out at once");

    for (const text of ["two", "three", "four"]) {
      bridge.previews.set("s1", preview(text));
      bridge.emit({ kind: "terminals" });
    }
    assert.deepEqual(socket.take(), []);

    await sleep(120);
    const sent = socket.take();
    assert.equal(sent.length, 1);
    assert.ok(sent[0]?.t === "terminals");
    assert.deepEqual(sent[0].terminals[0]?.preview, preview("four"));
  });

  it("does not hold back a terminal that opens while previews are throttled", async () => {
    const { bridge, socket, hello } = setup({ terminalsCoalesceMs: 0, previewCoalesceMs: 60 });
    bridge.add("s1");
    hello();
    bridge.previews.set("s1", preview("one"));
    bridge.emit({ kind: "terminals" });
    assert.deepEqual(socket.take(), [], "right after welcome a preview waits");

    bridge.add("s2");
    bridge.emit({ kind: "terminals" });
    const sent = socket.take();
    assert.equal(sent.length, 1);
    assert.ok(sent[0]?.t === "terminals");
    assert.equal(sent[0].terminals.length, 2);
    assert.deepEqual(sent[0].terminals[0]?.preview, preview("one"));

    await sleep(120);
    assert.deepEqual(socket.take(), [], "the waiting preview went out with it");
  });

  it("drops a waiting preview update when the socket goes away", async () => {
    const { bridge, socket, conn, hello } = setup({
      terminalsCoalesceMs: 0,
      previewCoalesceMs: 40,
    });
    bridge.add("s1");
    hello();
    bridge.previews.set("s1", preview("one"));
    bridge.emit({ kind: "terminals" });
    conn.dispose();
    await sleep(80);
    assert.deepEqual(socket.take(), []);
  });

  it("owes a full socket the terminal list until it drains", () => {
    const { bridge, socket, hub, hello } = setup({ highWaterBytes: 100, lowWaterBytes: 10 });
    hello();
    socket.buffered = 500;
    bridge.add("s1");
    bridge.emit({ kind: "terminals" });
    assert.deepEqual(socket.take(), []);
    socket.buffered = 0;
    hub.poll();
    const sent = socket.take();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].t, "terminals");
  });

  it("holds one bridge subscription and releases it on stop", () => {
    const { bridge, hub, socket, hello } = setup();
    hub.open({ id: "d2", name: "Other" }, new FakeSocket());
    hub.start();
    assert.equal(bridge.listeners.size, 1);
    bridge.add("s1");
    hello();
    hub.stop();
    assert.equal(bridge.listeners.size, 0);
    assert.equal(hub.connections().length, 0);
    bridge.emit({ kind: "terminals" });
    assert.deepEqual(socket.take(), []);
  });
});

/** A desktop that offers one profile with two launchers and answers creates on demand. */
class LaunchBridge extends FakeBridge {
  offered: RemoteLaunchProfile[] = [
    {
      id: "P1",
      profileKey: "w:p",
      name: "P",
      group: "Work",
      workspaceId: "g1",
      accentColor: null,
      launchers: [
        { id: "T1", tool: "shell", label: "Shell", isDefault: false },
        { id: "T2", tool: "claude", label: "Claude Code", isDefault: true },
      ],
    },
  ];
  /** What reached the desktop's lookup. */
  readonly asked: Array<[string, string]> = [];
  /** Settles the create in flight; null when none is. */
  settle: ((result: RemoteCreateResult) => void) | null = null;
  private started = 0;

  launchOptions(): RemoteLaunchProfile[] {
    return this.offered;
  }
  createTerminal(profileId: string, launcherId: string): Promise<RemoteCreateResult> {
    this.asked.push([profileId, launcherId]);
    const profile = this.offered.find((p) => p.id === profileId);
    if (!profile?.launchers.some((l) => l.id === launcherId)) {
      return Promise.resolve({ ok: false, code: "unknown_choice" });
    }
    return new Promise((resolve) => {
      this.settle = (result) => {
        this.settle = null;
        resolve(result);
      };
    });
  }
  /** The window opened the terminal and declared it. */
  succeed(): string {
    this.started += 1;
    const sessionId = `new${String(this.started)}`;
    this.add(sessionId);
    this.settle?.({ ok: true, sessionId });
    return sessionId;
  }
}

describe("RemoteHub create (Revision 4)", () => {
  const CREATE = { t: "create", profileId: "P1", launcherId: "T2" };
  /** Let the promise chain behind a settled create run. */
  const settled = () => sleep(0);

  function launching(limits: Partial<RemoteHubLimits> = {}) {
    const ctx = setup(limits, {}, new LaunchBridge());
    ctx.say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    return ctx;
  }

  it("offers the desktop's choices right after welcome and when they change", () => {
    const { socket, bridge } = launching();
    assert.deepEqual(
      socket.take().map((m) => m.t),
      ["welcome", "launch"],
    );
    bridge.offered = [];
    bridge.emit({ kind: "launch" });
    assert.deepEqual(socket.take(), [{ t: "launch", profiles: [] }]);
  });

  it("says nothing about launching when the desktop cannot start anything", () => {
    const { socket, say } = setup();
    say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    assert.deepEqual(
      socket.take().map((m) => m.t),
      ["welcome"],
    );
    say({ ...CREATE, reqId: 1 });
    assert.deepEqual(socket.take(), [{ t: "create_error", reqId: 1, code: "desktop_unavailable" }]);
  });

  it("starts the chosen terminal and answers with its session id", async () => {
    const { socket, bridge, say } = launching();
    socket.take();
    say({ ...CREATE, reqId: 5 });
    assert.deepEqual(bridge.asked, [["P1", "T2"]]);
    assert.deepEqual(socket.take(), []);
    const sessionId = bridge.succeed();
    await settled();
    assert.deepEqual(socket.take(), [{ t: "created", reqId: 5, sessionId }]);
  });

  it("refuses ids the desktop did not offer", async () => {
    const { socket, bridge, say } = launching();
    socket.take();
    say({ t: "create", reqId: 1, profileId: "P9", launcherId: "T2" });
    await settled();
    say({ t: "create", reqId: 2, profileId: "P1", launcherId: "claude" });
    await settled();
    assert.deepEqual(socket.take(), [
      { t: "create_error", reqId: 1, code: "unknown_choice" },
      { t: "create_error", reqId: 2, code: "unknown_choice" },
    ]);
    assert.equal(bridge.settle, null);
    assert.deepEqual(bridge.listTerminals(), []);
  });

  it("refuses a create that was held back on the way, before any lookup", () => {
    const { socket, bridge, say, clock } = launching();
    socket.take();
    const ack = socket.count;
    // The desktop's list changed after the phone last heard from it...
    bridge.emit({ kind: "launch" });
    socket.take();
    // ...and the request arrives after someone sat on it.
    clock.now += E2EE_STALE_ACK_MS + 1;
    say({ ...CREATE, reqId: 3, ack });
    assert.deepEqual(socket.take(), [{ t: "create_error", reqId: 3, code: "stale" }]);
    assert.deepEqual(bridge.asked, []);
    // It did not count against the rate limit either: a fresh one goes through.
    say({ ...CREATE, reqId: 4 });
    assert.deepEqual(bridge.asked, [["P1", "T2"]]);
  });

  it("counts a create that acks frames never sent, or has no ack, as an invalid frame", () => {
    const { socket, bridge, conn, say } = launching();
    socket.take();
    say({ ...CREATE, reqId: 1, ack: socket.count + 1 });
    conn.handleFrame(JSON.stringify({ ...CREATE, reqId: 2 }));
    conn.handleFrame(
      JSON.stringify({ ...CREATE, reqId: 3, command: "calc.exe", profileId: "a b" }),
    );
    assert.deepEqual(bridge.asked, []);
    assert.deepEqual(socket.take().at(-1), { t: "error", code: "bad_message" });
    assert.deepEqual(socket.closed, {
      code: REMOTE_CLOSE_POLICY,
      reason: "too many invalid frames",
    });
  });

  it("allows one create in flight per device, across its sockets", async () => {
    const { socket, bridge, hub, say, clock } = launching();
    socket.take();
    say({ ...CREATE, reqId: 1 });
    say({ ...CREATE, reqId: 2 });
    assert.deepEqual(socket.take(), [{ t: "create_error", reqId: 2, code: "busy" }]);

    // Reconnecting does not get the same device a second slot.
    const second = new FakeSocket(() => clock.now);
    const conn2 = hub.open({ id: "d1", name: "Phone" }, second);
    conn2.handleFrame(JSON.stringify({ t: "hello", v: REMOTE_PROTOCOL_VERSION }));
    second.take();
    conn2.handleFrame(JSON.stringify({ ...CREATE, reqId: 9, ack: second.count }));
    assert.deepEqual(second.take(), [{ t: "create_error", reqId: 9, code: "busy" }]);
    assert.equal(bridge.asked.length, 1);

    // Another device is not held up by it.
    const other = new FakeSocket(() => clock.now);
    const conn3 = hub.open({ id: "d2", name: "Tablet" }, other);
    conn3.handleFrame(JSON.stringify({ t: "hello", v: REMOTE_PROTOCOL_VERSION }));
    other.take();
    bridge.succeed();
    await settled();
    conn3.handleFrame(JSON.stringify({ ...CREATE, reqId: 1, ack: other.count }));
    assert.equal(bridge.asked.length, 2);
  });

  it("limits how many creates a device may ask for per minute", async () => {
    const { socket, bridge, say, clock } = launching({
      createPerWindow: 3,
      createWindowMs: 60_000,
    });
    socket.take();
    // Wrong ids count as much as right ones: guessing is limited too.
    say({ t: "create", reqId: 1, profileId: "guess", launcherId: "T2" });
    await settled();
    for (const reqId of [2, 3]) {
      say({ ...CREATE, reqId });
      bridge.succeed();
      await settled();
    }
    socket.take();
    say({ ...CREATE, reqId: 4 });
    assert.deepEqual(socket.take(), [{ t: "create_error", reqId: 4, code: "rate_limited" }]);
    assert.equal(bridge.asked.length, 3);

    clock.now += 59_000;
    say({ ...CREATE, reqId: 5 });
    assert.deepEqual(socket.take(), [{ t: "create_error", reqId: 5, code: "rate_limited" }]);
    clock.now += 1_001;
    say({ ...CREATE, reqId: 6 });
    assert.equal(bridge.asked.length, 4);
  });

  it("caps the terminals a device has open, and frees a slot when one closes", async () => {
    const { socket, bridge, say, clock } = launching({
      maxCreatedTerminals: 2,
      createPerWindow: 100,
      createdGraceMs: 30_000,
    });
    const opened: string[] = [];
    for (const reqId of [1, 2]) {
      say({ ...CREATE, reqId });
      opened.push(bridge.succeed());
      await settled();
    }
    // Terminals the desktop user opened do not count against the phone.
    bridge.add("desktop-own");
    socket.take();
    say({ ...CREATE, reqId: 3 });
    assert.deepEqual(socket.take(), [{ t: "create_error", reqId: 3, code: "too_many" }]);
    assert.equal(bridge.asked.length, 2);

    // Closed on the desktop: gone from the list, and old enough not to be "not listed yet".
    bridge.buffers.delete(opened[0] ?? "");
    say({ ...CREATE, reqId: 4 });
    assert.deepEqual(socket.take(), [{ t: "create_error", reqId: 4, code: "too_many" }]);
    clock.now += 30_000;
    say({ ...CREATE, reqId: 5 });
    assert.equal(bridge.asked.length, 3);
  });

  it("passes the desktop's refusal on and frees the device for another try", async () => {
    const { socket, bridge, say } = launching();
    socket.take();
    say({ ...CREATE, reqId: 1 });
    bridge.settle?.({ ok: false, code: "desktop_unavailable" });
    await settled();
    assert.deepEqual(socket.take(), [{ t: "create_error", reqId: 1, code: "desktop_unavailable" }]);
    say({ ...CREATE, reqId: 2 });
    assert.equal(bridge.asked.length, 2);
  });

  it("drops the answer for a socket that has gone, and still frees the device", async () => {
    const { socket, bridge, conn, hub, say, clock } = launching();
    socket.take();
    say({ ...CREATE, reqId: 1 });
    conn.dispose();
    bridge.succeed();
    await settled();
    assert.deepEqual(socket.take(), []);

    const next = new FakeSocket(() => clock.now);
    const conn2 = hub.open({ id: "d1", name: "Phone" }, next);
    conn2.handleFrame(JSON.stringify({ t: "hello", v: REMOTE_PROTOCOL_VERSION }));
    conn2.handleFrame(JSON.stringify({ ...CREATE, reqId: 2, ack: next.count }));
    assert.equal(bridge.asked.length, 2);
  });
});

/** A desktop that closes listed terminals on demand. */
class ClosingBridge extends FakeBridge {
  /** What reached the desktop, with the "still wanted?" question it came with. */
  readonly asked: Array<{ sessionId: string; stillWanted: () => boolean }> = [];
  settle: ((result: RemoteCloseResult) => void) | null = null;

  closeTerminal(sessionId: string, stillWanted: () => boolean = () => true) {
    this.asked.push({ sessionId, stillWanted });
    return new Promise<RemoteCloseResult>((resolve) => {
      this.settle = (result) => {
        this.settle = null;
        resolve(result);
      };
    });
  }
  /** The window closed the pane and stopped declaring it. */
  succeed(sessionId: string): void {
    this.buffers.delete(sessionId);
    this.settle?.({ ok: true });
  }
}

describe("RemoteHub close (Revision 5)", () => {
  const settled = () => sleep(0);

  function closing(limits: Partial<RemoteHubLimits> = {}) {
    const ctx = setup(limits, {}, new ClosingBridge());
    ctx.bridge.add("s1");
    ctx.bridge.add("s2");
    ctx.hello();
    return ctx;
  }

  it("hands a listed session to the desktop and reports that it was closed", async () => {
    const { socket, bridge, say } = closing();
    say({ t: "close", sessionId: "s1" });
    assert.deepEqual(
      bridge.asked.map((a) => a.sessionId),
      ["s1"],
    );
    assert.deepEqual(socket.take(), [], "no answer before the desktop has one");
    bridge.succeed("s1");
    await settled();
    assert.deepEqual(socket.take(), [{ t: "closed", sessionId: "s1" }]);
  });

  it("refuses a session that is not in the desktop's list, without asking the desktop", () => {
    const { socket, bridge, say } = closing();
    say({ t: "close", sessionId: "not-listed" });
    assert.deepEqual(socket.take(), [
      { t: "close_error", sessionId: "not-listed", code: "unknown_session" },
    ]);
    assert.deepEqual(bridge.asked, []);
  });

  it("passes the desktop's refusal on", async () => {
    const { socket, bridge, say } = closing();
    say({ t: "close", sessionId: "s1" });
    bridge.settle?.({ ok: false, code: "desktop_busy" });
    await settled();
    assert.deepEqual(socket.take(), [{ t: "close_error", sessionId: "s1", code: "desktop_busy" }]);
  });

  it("refuses a close that was held back on the way, and does not count it", async () => {
    const { socket, bridge, say, clock } = closing({ closePerWindow: 1 });
    say({ t: "attach", sessionId: "s1" });
    socket.take();
    const ack = socket.count;
    // A frame the phone had not seen when it asked...
    bridge.output("s1", "still compiling");
    socket.take();
    // ...and the request arrives after someone sat on it.
    clock.now += E2EE_STALE_ACK_MS + 1;
    say({ t: "close", sessionId: "s1", ack });
    assert.deepEqual(socket.take(), [{ t: "close_error", sessionId: "s1", code: "stale" }]);
    assert.deepEqual(bridge.asked, []);
    // The one request this window allows is still there for a fresh ask.
    say({ t: "close", sessionId: "s1" });
    assert.equal(bridge.asked.length, 1);
    bridge.succeed("s1");
    await settled();
  });

  it("counts a close that acks frames never sent, or has no ack, as an invalid frame", () => {
    const { socket, bridge, conn, say } = closing();
    say({ t: "close", sessionId: "s1", ack: socket.count + 1 });
    conn.handleFrame(JSON.stringify({ t: "close", sessionId: "s1" }));
    conn.handleFrame(JSON.stringify({ t: "close", sessionId: "", ack: 0 }));
    assert.deepEqual(bridge.asked, []);
    assert.deepEqual(socket.closed, {
      code: REMOTE_CLOSE_POLICY,
      reason: "too many invalid frames",
    });
  });

  it("allows one close in flight per device, across its sockets", async () => {
    const { hub, socket, bridge, say, clock } = closing();
    say({ t: "close", sessionId: "s1" });
    const other = new FakeSocket(() => clock.now);
    const conn2 = hub.open({ id: "d1", name: "Phone" }, other);
    conn2.handleFrame(JSON.stringify({ t: "hello", v: REMOTE_PROTOCOL_VERSION }));
    other.take();
    conn2.handleFrame(JSON.stringify({ t: "close", sessionId: "s2", ack: other.count }));
    assert.deepEqual(other.take(), [{ t: "close_error", sessionId: "s2", code: "busy" }]);
    assert.equal(bridge.asked.length, 1);
    bridge.succeed("s1");
    await settled();
    socket.take();
    conn2.handleFrame(JSON.stringify({ t: "close", sessionId: "s2", ack: other.count }));
    assert.equal(bridge.asked.length, 2);
  });

  it("limits closes per device and time window, unknown sessions included", async () => {
    const { hub, socket, bridge, say, clock } = closing({
      closePerWindow: 2,
      closeWindowMs: 60_000,
    });
    say({ t: "close", sessionId: "guess" });
    say({ t: "close", sessionId: "s1" });
    bridge.succeed("s1");
    await settled();
    socket.take();
    say({ t: "close", sessionId: "s2" });
    assert.deepEqual(socket.take(), [{ t: "close_error", sessionId: "s2", code: "rate_limited" }]);
    // Reconnecting does not reset the count; another device has its own.
    const again = new FakeSocket(() => clock.now);
    const conn2 = hub.open({ id: "d1", name: "Phone" }, again);
    conn2.handleFrame(JSON.stringify({ t: "hello", v: REMOTE_PROTOCOL_VERSION }));
    again.take();
    conn2.handleFrame(JSON.stringify({ t: "close", sessionId: "s2", ack: again.count }));
    assert.deepEqual(again.take(), [{ t: "close_error", sessionId: "s2", code: "rate_limited" }]);
    assert.equal(bridge.asked.length, 1);
    const tablet = new FakeSocket(() => clock.now);
    const conn3 = hub.open({ id: "d2", name: "Tablet" }, tablet);
    conn3.handleFrame(JSON.stringify({ t: "hello", v: REMOTE_PROTOCOL_VERSION }));
    conn3.handleFrame(JSON.stringify({ t: "close", sessionId: "s2", ack: tablet.count }));
    assert.equal(bridge.asked.length, 2);
    bridge.settle?.({ ok: false, code: "failed" });
    await settled();
    // The window passes: the first device may ask again.
    clock.now += 60_000;
    say({ t: "close", sessionId: "s2" });
    assert.equal(bridge.asked.length, 3);
  });

  it("tells the desktop the close is no longer wanted once the connection that asked is closed", async () => {
    const { socket, bridge, conn, say } = closing();
    say({ t: "close", sessionId: "s1" });
    const ask = bridge.asked[0];
    assert.equal(ask?.stillWanted(), true);
    conn.revoke();
    assert.equal(ask?.stillWanted(), false, "revoked");
    socket.take();
    bridge.settle?.({ ok: false, code: "failed" });
    await settled();
    assert.deepEqual(socket.take(), [], "nothing is sent on a closed connection");

    const dropped = closing();
    dropped.say({ t: "close", sessionId: "s1" });
    dropped.conn.dispose();
    assert.equal(dropped.bridge.asked[0]?.stillWanted(), false, "socket gone");
  });

  it("answers that the desktop cannot act when the bridge has no close", () => {
    const { socket, bridge, say } = setup();
    bridge.add("s1");
    say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    socket.take();
    say({ t: "close", sessionId: "s1" });
    assert.deepEqual(socket.take(), [
      { t: "close_error", sessionId: "s1", code: "desktop_unavailable" },
    ]);
  });
});
