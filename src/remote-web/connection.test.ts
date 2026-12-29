import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  parseE2eeHs1,
  respondServerHandshake,
  type E2eeCrypto,
  type E2eeKeyPair,
  type E2eeSession,
} from "../shared/remote-e2ee.js";
import {
  REMOTE_CLOSE_BEAT,
  REMOTE_CLOSE_DECRYPT,
  REMOTE_CLOSE_FULL,
  REMOTE_CLOSE_HANDSHAKE,
  REMOTE_CLOSE_POLICY,
  REMOTE_CLOSE_REVOKED,
  parseRemoteClientMessage,
  type RemoteClientMessage,
  type RemoteServerMessage,
} from "../shared/remote-protocol.js";
import { nodeE2eeCrypto } from "../electron/remote/e2ee-node.js";
import type { SessionResult } from "./api.js";
import {
  RemoteConnection,
  type ConnectionEnv,
  type ConnectionNotice,
  type ConnectionStatus,
  type ConnectionTuning,
  type SocketLike,
  type StopReason,
} from "./connection.js";
import { nobleE2eeCrypto } from "./lib/e2ee-noble.js";
import { createWebCryptoE2ee } from "./lib/e2ee-webcrypto.js";
import { DeviceKeyStore, createMemoryStore, type DeviceIdentity } from "./lib/keystore.js";

/** The desktop's end runs on the desktop's provider. */
const desktopCrypto = nodeE2eeCrypto;
const webcrypto = createWebCryptoE2ee();

async function until(ready: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(1);
  }
}

/** A browser WebSocket as the connection sees it, with the far end in the test's hands. */
class FakeSocket implements SocketLike {
  binaryType = "blob";
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  /** Everything the page sent, as sent. */
  readonly sent: Array<string | Uint8Array> = [];
  /** Set when the page closed it. */
  closedByPage = false;

  send(data: string | Uint8Array): void {
    assert.equal(this.readyState, 1, "send on a socket that is not open");
    this.sent.push(data);
  }
  close(): void {
    this.closedByPage = true;
    this.readyState = 3;
  }

  // ── The far end ──
  accept(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  deliver(data: string | Uint8Array): void {
    // A browser hands binary frames over as ArrayBuffer when binaryType says so.
    const payload =
      typeof data === "string"
        ? data
        : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    this.onmessage?.({ data: payload });
  }
  closeFromServer(code: number): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

/** The desktop's side of one socket: answers the handshake, decrypts, encrypts. */
class Peer {
  session: E2eeSession | null = null;
  hs1 = "";
  /** Decrypted client messages, in order. */
  readonly received: RemoteClientMessage[] = [];
  /** How many desktop frames have been sent, i.e. the highest `ack` possible. */
  sentFrames = 0;
  private cursor = 0;
  private sendTail: Promise<void> = Promise.resolve();

  constructor(
    readonly socket: FakeSocket,
    private readonly desktop: E2eeKeyPair,
    private readonly devicePub: Uint8Array,
  ) {}

  /** Wait for `hs1`, answer `hs2`. `as` swaps the key the desktop answers with. */
  async handshake(as: { desktop?: E2eeKeyPair } = {}): Promise<void> {
    await until(() => this.socket.sent.length >= 1, "hs1");
    const first = this.socket.sent[0];
    assert.equal(typeof first, "string", "hs1 is a text frame");
    this.hs1 = first as string;
    const desktop = as.desktop ?? this.desktop;
    const result = await respondServerHandshake(desktopCrypto, {
      hs1: parseE2eeHs1(this.hs1),
      devicePub: this.devicePub,
      desktopKey: desktop.privateKey,
      desktopPub: desktop.publicKey,
    });
    this.session = result.session;
    this.socket.deliver(result.hs2);
  }

  /** The next decrypted message from the page. */
  async next(): Promise<RemoteClientMessage> {
    const session = this.session;
    assert.ok(session, "handshake first");
    const index = 1 + this.cursor;
    await until(() => this.socket.sent.length > index, "a frame from the page");
    const frame = this.socket.sent[index];
    assert.ok(frame instanceof Uint8Array, "everything after hs1 is binary");
    this.cursor += 1;
    const text = await session.opener.openText(frame);
    const message = parseRemoteClientMessage(text);
    assert.ok(message, `the desktop's parser accepts ${text}`);
    this.received.push(message);
    // Exactly what was on the wire, to look for fields that should not be there.
    Object.defineProperty(message, "raw", { value: JSON.parse(text) as unknown });
    return message;
  }

  say(message: RemoteServerMessage): void {
    const session = this.session;
    assert.ok(session, "handshake first");
    const sealed = session.sealer.sealText(JSON.stringify(message));
    this.sentFrames += 1;
    this.sendTail = this.sendTail.then(async () => {
      this.socket.deliver(await sealed);
    });
  }

  flushed(): Promise<void> {
    return this.sendTail;
  }

  /** Handshake, `hello`, `welcome`. */
  async welcome(): Promise<void> {
    await this.handshake();
    assert.deepEqual(await this.next(), { t: "hello", v: 2 });
    this.say({ t: "welcome", v: 2, deviceName: "Pixel", terminals: [] });
  }
}

function rawOf(message: RemoteClientMessage): Record<string, unknown> {
  return (message as unknown as { raw: Record<string, unknown> }).raw;
}

interface Rig {
  conn: RemoteConnection;
  sockets: FakeSocket[];
  store: ReturnType<typeof createMemoryStore>;
  keys: DeviceKeyStore;
  identity: DeviceIdentity;
  desktop: E2eeKeyPair;
  stopped: StopReason[];
  statuses: ConnectionStatus[];
  messages: RemoteServerMessage[];
  notices: ConnectionNotice[];
  retries: number[];
  sessionChecks: number;
  session: SessionResult;
  env: { wake: () => void; offline: () => void; online: boolean };
  /** The desktop end of socket `index`, once the page has opened it. */
  peer(index: number): Promise<Peer>;
  /** Socket 0 connected and welcomed. */
  connect(): Promise<Peer>;
}

const rigs: Rig[] = [];
afterEach(() => {
  for (const rig of rigs.splice(0)) rig.conn.dispose();
});

async function makeRig(
  phoneCrypto: E2eeCrypto = nobleE2eeCrypto,
  tuning: Partial<ConnectionTuning> = {},
): Promise<Rig> {
  const kind = phoneCrypto === nobleE2eeCrypto ? "noble" : "webcrypto";
  const device = await phoneCrypto.generateKeyPair();
  const desktop = await desktopCrypto.generateKeyPair();
  const store = createMemoryStore();
  const keys = new DeviceKeyStore(store, { webcrypto });
  await keys.save({
    kind,
    deviceId: "dev-1",
    deviceKey: device.privateKey,
    devicePub: device.publicKey,
    desktopPub: desktop.publicKey,
  });
  const loaded = await keys.load();
  assert.ok(loaded.status === "ok");

  const sockets: FakeSocket[] = [];
  const handlers = { wake: () => {}, offline: () => {}, online: true };
  const env: ConnectionEnv = {
    createSocket() {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    isOnline: () => handlers.online,
    listen(h) {
      handlers.wake = h.wake;
      handlers.offline = h.offline;
      return () => {};
    },
    retryDelayMs(attempt) {
      rig.retries.push(attempt);
      return 1;
    },
  };
  const rig: Rig = {
    conn: undefined as unknown as RemoteConnection,
    sockets,
    store,
    keys,
    identity: loaded.identity,
    desktop,
    stopped: [],
    statuses: [],
    messages: [],
    notices: [],
    retries: [],
    sessionChecks: 0,
    session: { kind: "ok" },
    env: handlers,
    async peer(index) {
      await until(() => sockets.length > index, `socket ${index}`);
      const socket = sockets[index];
      assert.ok(socket);
      socket.accept();
      return new Peer(socket, desktop, device.publicKey);
    },
    async connect() {
      const peer = await rig.peer(0);
      await peer.welcome();
      await until(() => rig.conn.isConnected, "connected");
      return peer;
    },
  };
  rig.conn = new RemoteConnection({
    identity: loaded.identity,
    keyStore: keys,
    checkSession: () => {
      rig.sessionChecks += 1;
      return Promise.resolve(rig.session);
    },
    onStopped: (reason) => rig.stopped.push(reason),
    env,
    tuning,
  });
  rig.conn.subscribe((m) => rig.messages.push(m));
  rig.conn.onStatus((s) => rig.statuses.push(s));
  rig.conn.onNotice((n) => rig.notices.push(n));
  rigs.push(rig);
  rig.conn.start();
  return rig;
}

async function assertKeysKept(rig: Rig): Promise<void> {
  assert.equal(rig.store.size, 1, "the keys are still stored");
  const loaded = await rig.keys.load();
  assert.ok(loaded.status === "ok");
  assert.equal(loaded.identity.deviceId, "dev-1");
}

for (const [name, phoneCrypto] of [
  ["noble", nobleE2eeCrypto],
  ["webcrypto", webcrypto],
] as const) {
  describe(`RemoteConnection handshake and records (${name} phone, node desktop)`, () => {
    it("handshakes, says hello encrypted, and is connected on welcome", async () => {
      const rig = await makeRig(phoneCrypto);
      assert.equal(rig.conn.getStatus(), "connecting");
      assert.equal(rig.conn.isConnected, false);
      const peer = await rig.peer(0);
      assert.equal(peer.socket.binaryType, "arraybuffer");

      await peer.handshake();
      const hs1 = JSON.parse(peer.hs1) as Record<string, unknown>;
      assert.deepEqual(Object.keys(hs1).sort(), ["deviceId", "ec", "t", "v"]);
      assert.equal(hs1.deviceId, "dev-1");
      assert.equal(hs1.v, 2);

      // The first frame is `hello`, encrypted; nothing was sent in the clear but hs1.
      assert.deepEqual(await peer.next(), { t: "hello", v: 2 });
      assert.equal(peer.socket.sent.filter((f) => typeof f === "string").length, 1);
      assert.equal(rig.conn.isConnected, false, "not connected before welcome");
      assert.equal(rig.conn.send({ t: "ping", id: 1 }), false);

      const terminals = [
        {
          sessionId: "s1",
          label: "claude",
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
        },
      ];
      peer.say({ t: "welcome", v: 2, deviceName: "Pixel 9", terminals });
      await until(() => rig.conn.isConnected, "connected");
      assert.deepEqual(rig.statuses, ["connected"]);
      assert.deepEqual(rig.messages, [{ t: "welcome", v: 2, deviceName: "Pixel 9", terminals }]);
      assert.deepEqual(rig.stopped, []);
    });

    it("exchanges records in both directions, in order", async () => {
      const rig = await makeRig(phoneCrypto);
      const peer = await rig.connect();

      // A burst each way, handed over without waiting for any crypto to finish.
      for (let i = 0; i < 40; i++) {
        assert.equal(rig.conn.send({ t: "input", sessionId: "s1", data: `in-${i}` }), true);
      }
      for (let i = 0; i < 40; i++) {
        peer.say({ t: "data", sessionId: "s1", data: `out-${i}`, endSeq: i + 1 });
      }
      for (let i = 0; i < 40; i++) {
        const message = await peer.next();
        assert.ok(message.t === "input");
        assert.equal(message.data, `in-${i}`);
      }
      await until(() => rig.messages.length === 41, "all 40 data frames");
      assert.deepEqual(
        rig.messages.slice(1).map((m) => (m.t === "data" ? m.data : m.t)),
        Array.from({ length: 40 }, (_, i) => `out-${i}`),
      );
      assert.deepEqual(rig.stopped, []);
      assert.equal(rig.sockets.length, 1);
    });
  });
}

describe("RemoteConnection ack (R5)", () => {
  it("stamps ack at send time on what changes state, and on nothing else", async () => {
    const rig = await makeRig();
    const peer = await rig.connect();
    // One desktop frame so far: `welcome`.
    assert.equal(rig.conn.send({ t: "attach", sessionId: "s1" }), true);
    const attach = await peer.next();
    assert.deepEqual(attach, { t: "attach", sessionId: "s1", ack: 1 });

    peer.say({
      t: "snapshot",
      sessionId: "s1",
      buffer: "$ ",
      endSeq: 2,
      cols: 80,
      rows: 24,
      alive: true,
      exitCode: null,
      reset: false,
    });
    peer.say({ t: "data", sessionId: "s1", data: "a", endSeq: 3 });
    peer.say({ t: "data", sessionId: "s1", data: "b", endSeq: 4 });
    await until(() => rig.messages.length === 4, "three more frames");

    rig.conn.send({ t: "input", sessionId: "s1", data: "ls\r" });
    assert.deepEqual(await peer.next(), { t: "input", sessionId: "s1", data: "ls\r", ack: 4 });
    rig.conn.send({ t: "resize", sessionId: "s1", cols: 40, rows: 20 });
    assert.deepEqual(await peer.next(), {
      t: "resize",
      sessionId: "s1",
      cols: 40,
      rows: 20,
      ack: 4,
    });

    // Detaching changes what the desktop does with the session, so it is acked too.
    rig.conn.send({ t: "detach", sessionId: "s1" });
    assert.deepEqual(await peer.next(), { t: "detach", sessionId: "s1", ack: 4 });
    // Starting a terminal changes the desktop more than anything else here.
    rig.conn.send({ t: "create", reqId: 1, profileId: "p1", launcherId: "t1" });
    assert.deepEqual(await peer.next(), {
      t: "create",
      reqId: 1,
      profileId: "p1",
      launcherId: "t1",
      ack: 4,
    });
    // This carries no ack at all, not even on the wire.
    rig.conn.send({ t: "ping", id: 9 });
    assert.deepEqual(rawOf(await peer.next()), { t: "ping", id: 9 });

    peer.say({ t: "pong", id: 9 });
    await peer.flushed();
    await until(() => rig.conn.signOut(), "sign-out sent");
    const signout = await peer.next();
    assert.equal(signout.t, "signout");
    assert.ok(signout.t === "signout" && signout.ack === 5);
    assert.equal(peer.sentFrames, 5);
  });

  it("reports what it had decrypted when the message was handed over, not later", async () => {
    const rig = await makeRig();
    const peer = await rig.connect();
    rig.conn.send({ t: "input", sessionId: "s1", data: "x" });
    // More output arrives while that input is still being encrypted.
    peer.say({ t: "data", sessionId: "s1", data: "late", endSeq: 1 });
    const input = await peer.next();
    assert.ok(input.t === "input");
    assert.equal(input.ack, 1);
  });
});

describe("RemoteConnection beats", () => {
  it("echoes every beat at once and shows it to nobody", async () => {
    const rig = await makeRig();
    const peer = await rig.connect();
    peer.say({ t: "beat", n: 1 });
    peer.say({ t: "beat", n: 2 });
    peer.say({ t: "data", sessionId: "s1", data: "x", endSeq: 1 });
    peer.say({ t: "beat", n: 41 });
    assert.deepEqual(rawOf(await peer.next()), { t: "beat", n: 1 });
    assert.deepEqual(rawOf(await peer.next()), { t: "beat", n: 2 });
    assert.deepEqual(rawOf(await peer.next()), { t: "beat", n: 41 });
    await until(() => rig.messages.length === 2, "the data frame");
    assert.deepEqual(
      rig.messages.map((m) => m.t),
      ["welcome", "data"],
    );
  });

  it("drops a socket that has gone silent, and reconnects", async () => {
    const rig = await makeRig(nobleE2eeCrypto, { silenceTimeoutMs: 200 });
    const first = await rig.connect();
    // Beats keep it up well past the limit...
    for (let n = 1; n <= 8; n++) {
      first.say({ t: "beat", n });
      await sleep(50);
    }
    assert.equal(rig.conn.isConnected, true);
    assert.equal(rig.sockets.length, 1);
    // ...and their absence takes it down.
    await until(() => rig.sockets.length === 2, "a second socket");
    assert.equal(first.socket.closedByPage, true);
    assert.deepEqual(rig.stopped, []);
    await assertKeysKept(rig);
  });
});

describe("RemoteConnection stale input", () => {
  it("tells the user when the desktop refused an input as too old", async () => {
    const rig = await makeRig();
    const peer = await rig.connect();
    rig.conn.send({ t: "input", sessionId: "s1", data: "rm -rf build\r" });
    await peer.next();
    peer.say({ t: "error", code: "stale", sessionId: "s1" });
    await until(() => rig.notices.length === 1, "a notice");
    assert.deepEqual(rig.notices, ["input_not_sent"]);
    // The terminal sees the error too, and the connection carries on.
    assert.deepEqual(rig.messages.at(-1), { t: "error", code: "stale", sessionId: "s1" });
    assert.equal(rig.conn.isConnected, true);
    assert.deepEqual(rig.stopped, []);

    // One refusal, one notice: a second `stale` needs a second input.
    peer.say({ t: "error", code: "stale", sessionId: "s1" });
    peer.say({ t: "pong", id: 0 });
    await peer.flushed();
    await sleep(20);
    assert.equal(rig.notices.length, 1);
    rig.conn.send({ t: "input", sessionId: "s1", data: "y" });
    peer.say({ t: "error", code: "stale", sessionId: "s1" });
    await until(() => rig.notices.length === 2, "a second notice");
  });

  it("says nothing about input when only an attach was refused", async () => {
    const rig = await makeRig();
    const peer = await rig.connect();
    rig.conn.send({ t: "attach", sessionId: "s1" });
    await peer.next();
    peer.say({ t: "error", code: "stale", sessionId: "s1" });
    await until(() => rig.messages.length === 2, "the error");
    assert.deepEqual(rig.notices, []);
  });

  it("does not take a later revoke for the answer to a refused sign-out", async () => {
    const rig = await makeRig();
    const peer = await rig.connect();
    assert.equal(rig.conn.signOut(), true);
    await peer.next();
    peer.say({ t: "error", code: "stale" });
    await until(() => rig.notices.length === 1, "a notice");
    await assertKeysKept(rig);
    peer.say({ t: "error", code: "revoked" });
    await until(() => rig.stopped.length === 1, "stopped");
    assert.deepEqual(rig.stopped, ["revoked"]);
  });
});

describe("RemoteConnection key lifetime (R7)", () => {
  it("keeps the keys when the upgrade is refused with 401", async () => {
    const rig = await makeRig();
    rig.session = { kind: "unpaired" };
    await until(() => rig.sockets.length === 1, "a socket");
    // A browser shows a refused upgrade as a close that never opened.
    rig.sockets[0]?.closeFromServer(1006);
    await until(() => rig.stopped.length === 1, "stopped");
    assert.deepEqual(rig.stopped, ["unpaired"]);
    assert.equal(rig.sessionChecks, 1);
    await assertKeysKept(rig);
    // It gave up: no further socket is opened.
    await sleep(30);
    assert.equal(rig.sockets.length, 1);
  });

  for (const code of [REMOTE_CLOSE_DECRYPT, REMOTE_CLOSE_HANDSHAKE]) {
    it(`keeps the keys on close ${code}, and stops after three in a row`, async () => {
      const rig = await makeRig();
      for (let i = 0; i < 3; i++) {
        const peer = await rig.peer(i);
        await until(() => peer.socket.sent.length === 1, "hs1");
        assert.deepEqual(rig.stopped, [], `still trying after ${i} failures`);
        peer.socket.closeFromServer(code);
      }
      await until(() => rig.stopped.length === 1, "stopped");
      assert.deepEqual(rig.stopped, ["insecure"]);
      await assertKeysKept(rig);
      await sleep(30);
      assert.equal(rig.sockets.length, 3, "no fourth attempt");
      // These are not "is the cookie still good" failures.
      assert.equal(rig.sessionChecks, 0);
      assert.equal(rig.conn.isConnected, false);
    });
  }

  it("counts only consecutive failures: a good connection starts the count again", async () => {
    const rig = await makeRig();
    for (let round = 0; round < 3; round++) {
      const base = round * 3;
      (await rig.peer(base)).socket.closeFromServer(REMOTE_CLOSE_HANDSHAKE);
      (await rig.peer(base + 1)).socket.closeFromServer(REMOTE_CLOSE_DECRYPT);
      const good = await rig.peer(base + 2);
      await good.welcome();
      await until(() => rig.conn.isConnected, "connected");
      good.socket.closeFromServer(1006);
    }
    assert.deepEqual(rig.stopped, []);
    await assertKeysKept(rig);
  });

  it("treats an hs2 it cannot use as a failed handshake", async () => {
    const rig = await makeRig();
    const bad: Array<string | Uint8Array> = [
      "not json",
      JSON.stringify({ t: "hs2", es: "AAAA" }),
      JSON.stringify({ t: "welcome", v: 1 }),
      new Uint8Array(40),
    ];
    for (const [i, frame] of bad.slice(0, 3).entries()) {
      const peer = await rig.peer(i);
      await until(() => peer.socket.sent.length === 1, "hs1");
      peer.socket.deliver(frame);
      await until(() => peer.socket.closedByPage, "the page closing it");
    }
    await until(() => rig.stopped.length === 1, "stopped");
    assert.deepEqual(rig.stopped, ["insecure"]);
    await assertKeysKept(rig);
  });

  it("treats a desktop without the paired key as a failed handshake", async () => {
    const rig = await makeRig();
    const impostor = await desktopCrypto.generateKeyPair();
    for (let i = 0; i < 3; i++) {
      const peer = await rig.peer(i);
      // The handshake completes: only the first frame can show the keys differ.
      await peer.handshake({ desktop: impostor });
      await until(() => peer.socket.sent.length === 2, "hello");
      await assert.rejects(peer.next(), "the impostor cannot read hello");
      peer.say({ t: "welcome", v: 2, deviceName: "Pixel", terminals: [] });
      await until(() => peer.socket.closedByPage, "the page closing it");
      assert.equal(rig.conn.isConnected, false);
    }
    await until(() => rig.stopped.length === 1, "stopped");
    assert.deepEqual(rig.stopped, ["insecure"]);
    assert.deepEqual(rig.messages, []);
    await assertKeysKept(rig);
  });

  it("drops the socket on a tampered, replayed or cleartext frame, keeping the keys", async () => {
    const attacks: Array<(peer: Peer, sealed: Uint8Array) => void> = [
      (peer, sealed) => {
        const flipped = sealed.slice();
        flipped[0] = (flipped[0] ?? 0) ^ 1;
        peer.socket.deliver(flipped);
      },
      (peer, sealed) => {
        peer.socket.deliver(sealed);
        peer.socket.deliver(sealed);
      },
      (peer) => peer.socket.deliver(JSON.stringify({ t: "error", code: "revoked" })),
      (peer) => peer.socket.deliver(new Uint8Array(3)),
    ];
    for (const attack of attacks) {
      const rig = await makeRig();
      const peer = await rig.connect();
      assert.ok(peer.session);
      // A genuine frame for the attacker to work with (the replay's first copy is accepted).
      const sealed = await peer.session.sealer.sealText(JSON.stringify({ t: "pong", id: 1 }));
      const before = rig.messages.length;
      attack(peer, sealed);
      await until(() => peer.socket.closedByPage, "the page closing it");
      // One failure is retried; nothing was stopped, shown or deleted.
      await until(() => rig.sockets.length === 2, "a retry");
      assert.deepEqual(rig.stopped, []);
      assert.equal(rig.messages.length, before);
      await assertKeysKept(rig);
    }
  });

  it("keeps the keys on an unexplained 4001, 1008, 1013 or 4004", async () => {
    for (const code of [
      REMOTE_CLOSE_REVOKED,
      REMOTE_CLOSE_POLICY,
      REMOTE_CLOSE_FULL,
      REMOTE_CLOSE_BEAT,
      1006,
    ]) {
      const rig = await makeRig();
      const peer = await rig.connect();
      peer.socket.closeFromServer(code);
      await until(() => rig.sockets.length === 2, "a retry");
      assert.deepEqual(rig.stopped, [], String(code));
      await assertKeysKept(rig);
    }
    // 4001 before the keys were confirmed carries no proof of who sent it.
    const rig = await makeRig();
    rig.session = { kind: "unpaired" };
    const peer = await rig.peer(0);
    await until(() => peer.socket.sent.length === 1, "hs1");
    peer.socket.closeFromServer(REMOTE_CLOSE_REVOKED);
    await until(() => rig.stopped.length === 1, "stopped");
    assert.deepEqual(rig.stopped, ["unpaired"]);
    await assertKeysKept(rig);
  });

  it("deletes the keys on an encrypted revoked, and only then", async () => {
    const rig = await makeRig();
    const peer = await rig.connect();
    await assertKeysKept(rig);
    // The desktop sends the message and closes straight after it.
    peer.say({ t: "error", code: "revoked" });
    await peer.flushed();
    peer.socket.closeFromServer(REMOTE_CLOSE_REVOKED);
    await until(() => rig.stopped.length === 1, "stopped");
    assert.deepEqual(rig.stopped, ["revoked"]);
    assert.equal(rig.store.size, 0);
    assert.deepEqual(await rig.keys.load(), { status: "missing" });
    assert.equal(rig.conn.isConnected, false);
    await sleep(30);
    assert.equal(rig.sockets.length, 1, "no reconnect after a revoke");
    assert.equal(rig.sessionChecks, 0);
  });

  it("signs out with an encrypted message; the desktop's answer deletes the keys", async () => {
    const rig = await makeRig();
    assert.equal(rig.conn.signOut(), false, "nothing to tell before the connection is up");
    const peer = await rig.connect();
    assert.equal(rig.conn.signOut(), true);
    const message = await peer.next();
    assert.deepEqual(message, { t: "signout", ack: 1 });
    // Sending it deletes nothing by itself.
    await assertKeysKept(rig);
    peer.say({ t: "error", code: "revoked" });
    await until(() => rig.stopped.length === 1, "stopped");
    assert.deepEqual(rig.stopped, ["signed_out"]);
    assert.deepEqual(await rig.keys.load(), { status: "missing" });
  });

  it("stops on a desktop of another protocol version without touching the keys", async () => {
    const rig = await makeRig();
    const peer = await rig.peer(0);
    await peer.handshake();
    await peer.next();
    peer.say({ t: "welcome", v: 3, deviceName: "Pixel", terminals: [] });
    await until(() => rig.stopped.length === 1, "stopped");
    assert.deepEqual(rig.stopped, ["unsupported_version"]);
    await assertKeysKept(rig);
  });
});

describe("RemoteConnection reconnect", () => {
  it("runs a new handshake with fresh ephemeral keys on every connection", async () => {
    const rig = await makeRig();
    const first = await rig.connect();
    first.say({ t: "data", sessionId: "s1", data: "x", endSeq: 1 });
    first.say({ t: "data", sessionId: "s1", data: "y", endSeq: 2 });
    await until(() => rig.messages.length === 3, "frames on the first socket");
    assert.ok(first.session);
    const oldFrame = await first.session.sealer.sealText(JSON.stringify({ t: "pong", id: 1 }));

    first.socket.closeFromServer(1006);
    await until(() => rig.statuses.at(-1) === "reconnecting", "reconnecting");
    assert.equal(rig.conn.isConnected, false);
    assert.equal(rig.conn.send({ t: "input", sessionId: "s1", data: "lost" }), false);

    const second = await rig.peer(1);
    await second.welcome();
    await until(() => rig.conn.isConnected, "connected again");
    assert.deepEqual(rig.statuses, ["connected", "reconnecting", "connected"]);

    const ec = (hs1: string) => (JSON.parse(hs1) as { ec: string }).ec;
    assert.notEqual(ec(first.hs1), ec(second.hs1));
    assert.ok(second.session);
    assert.notDeepEqual(first.session.transcript, second.session.transcript);

    // Counters and `ack` start over with the new keys.
    rig.conn.send({ t: "attach", sessionId: "s1" });
    assert.deepEqual(await second.next(), { t: "attach", sessionId: "s1", ack: 1 });

    // A frame from the old session means nothing on the new one.
    second.socket.deliver(oldFrame);
    await until(() => second.socket.closedByPage, "the page closing it");
    await assertKeysKept(rig);
  });

  it("keeps retrying ordinary drops with a growing backoff, for as long as it takes", async () => {
    const rig = await makeRig();
    for (let i = 0; i < 8; i++) {
      await until(() => rig.sockets.length === i + 1, `socket ${i}`);
      rig.sockets[i]?.closeFromServer(1006);
    }
    await until(() => rig.retries.length === 8, "eight retries");
    assert.deepEqual(rig.retries, [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(rig.stopped, []);
    // Each failed connect asks whether the cookie is still good; here it is.
    assert.equal(rig.sessionChecks, 8);
    assert.equal(rig.conn.getStatus(), "reconnecting");

    // A connection that comes up resets the backoff.
    const peer = await rig.peer(8);
    await peer.welcome();
    await until(() => rig.conn.isConnected, "connected");
    peer.socket.closeFromServer(1006);
    await until(() => rig.retries.length === 9, "a retry after the good connection");
    assert.equal(rig.retries.at(-1), 0);
    await assertKeysKept(rig);
  });

  it("gives up waiting for a welcome that never comes", async () => {
    const rig = await makeRig(nobleE2eeCrypto, { connectTimeoutMs: 40 });
    const peer = await rig.peer(0);
    await peer.handshake();
    await until(() => rig.sockets.length === 2, "a second attempt");
    assert.equal(peer.socket.closedByPage, true);
    assert.deepEqual(rig.stopped, []);
  });

  it("labels the wait offline when the browser says so, and reconnects on wake", async () => {
    const rig = await makeRig();
    const peer = await rig.connect();
    rig.env.online = false;
    peer.socket.closeFromServer(1006);
    await until(() => rig.statuses.at(-1) === "offline", "offline");
    rig.env.online = true;
    rig.env.wake();
    const again = await rig.peer(rig.sockets.length - 1);
    await again.welcome();
    await until(() => rig.conn.isConnected, "connected");
    assert.equal(rig.statuses.at(-1), "connected");
  });

  it("probes a socket on wake and replaces it when no answer comes", async () => {
    const rig = await makeRig(nobleE2eeCrypto, { wakePongTimeoutMs: 30 });
    const peer = await rig.connect();
    rig.env.wake();
    const ping = await peer.next();
    assert.equal(ping.t, "ping");
    // Answered: the socket stays.
    assert.ok(ping.t === "ping");
    peer.say({ t: "pong", id: ping.id });
    await sleep(60);
    assert.equal(rig.sockets.length, 1);
    // Not answered: it is replaced.
    rig.env.wake();
    await until(() => rig.sockets.length === 2, "a new socket");
  });

  it("delivers nothing after dispose", async () => {
    const rig = await makeRig();
    const peer = await rig.connect();
    rig.conn.dispose();
    assert.equal(peer.socket.closedByPage, true);
    assert.equal(rig.conn.send({ t: "ping", id: 1 }), false);
    await sleep(20);
    assert.equal(rig.sockets.length, 1);
    assert.deepEqual(rig.stopped, []);
    await assertKeysKept(rig);
  });
});
