import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  REMOTE_PROTOCOL_VERSION,
  type RemotePtyBridge,
  type RemotePtyEvent,
  type RemoteServerMessage,
  type RemoteTerminalPreview,
  type RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import {
  REMOTE_CLOSE_POLICY,
  REMOTE_CLOSE_REVOKED,
  RemoteHub,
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
  resize(sessionId: string, cols: number, rows: number): boolean {
    if (!this.writable || !this.buffers.has(sessionId)) return false;
    this.resizes.push([sessionId, cols, rows]);
    this.sizes.set(sessionId, { cols, rows });
    return true;
  }
  subscribe(listener: (event: RemotePtyEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

class FakeSocket {
  sent: RemoteServerMessage[] = [];
  buffered = 0;
  closed: { code: number; reason: string } | null = null;

  send = (msg: RemoteServerMessage): void => {
    this.sent.push(msg);
  };
  bufferedAmount = (): number => this.buffered;
  close = (code: number, reason: string): void => {
    this.closed = { code, reason };
  };
  take(): RemoteServerMessage[] {
    const out = this.sent;
    this.sent = [];
    return out;
  }
}

function setup(limits: Partial<RemoteHubLimits> = {}) {
  const bridge = new FakeBridge();
  const hub = new RemoteHub(bridge, limits);
  hub.start();
  const socket = new FakeSocket();
  const conn = hub.open({ id: "d1", name: "Phone" }, socket);
  const say = (msg: unknown) => conn.handleFrame(JSON.stringify(msg));
  const hello = () => {
    say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    socket.take();
  };
  return { bridge, hub, socket, conn, say, hello };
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
    conn.handleFrame(null);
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

describe("RemoteHub", () => {
  it("coalesces terminals broadcasts", async () => {
    const { bridge, socket, hub, hello } = setup({ terminalsCoalesceMs: 40 });
    const idle = new FakeSocket();
    hub.open({ id: "d2", name: "No hello yet" }, idle);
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
    const { bridge, socket, hello } = setup({ terminalsCoalesceMs: 0, previewCoalesceMs: 60 });
    bridge.add("s1");
    hello();
    await sleep(80);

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
