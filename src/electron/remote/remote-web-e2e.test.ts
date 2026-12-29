/**
 * The phone's modules against the real desktop server: `createRemoteServer`
 * with the real `RemoteAuth` and hub, over real HTTP and a real WebSocket on a
 * port of its own. Only the PTY layer, the browser's cookie jar and IndexedDB
 * are stand-ins. This is the proof that the two sides speak the same protocol.
 *
 * It lives here and not in src/remote-web because that folder's typecheck
 * pass is stricter (`noUncheckedIndexedAccess`) than the desktop's sources.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import type { E2eeCrypto, E2eeKeyPair } from "../../shared/remote-e2ee.js";
import {
  REMOTE_COOKIE_NAME,
  REMOTE_WS_PATH,
  type RemotePtyBridge,
  type RemotePtyEvent,
  type RemoteServerMessage,
  type RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import { nodeGenerateKeyPair } from "./e2ee-node.js";
import { RemoteAuth, type RemoteDeviceRecord } from "./remote-pairing.js";
import { createRemoteServer, type RemoteServer } from "./remote-server.js";
import { createPairTransport, fetchSession } from "../../remote-web/api.js";
import {
  RemoteConnection,
  type ConnectionEnv,
  type ConnectionNotice,
  type SocketLike,
  type StopReason,
} from "../../remote-web/connection.js";
import { nobleE2eeCrypto } from "../../remote-web/lib/e2ee-noble.js";
import type { E2eeProviderKind } from "../../remote-web/lib/e2ee-provider.js";
import { createWebCryptoE2ee } from "../../remote-web/lib/e2ee-webcrypto.js";
import { parsePairFragment } from "../../remote-web/lib/hash.js";
import {
  DeviceKeyStore,
  createMemoryStore,
  type DeviceIdentity,
} from "../../remote-web/lib/keystore.js";
import { runPairing, type PairingOutcome } from "../../remote-web/pairing.js";

const webcrypto = createWebCryptoE2ee();

class FakeBridge implements RemotePtyBridge {
  readonly buffers = new Map<string, string>();
  readonly writes: Array<[string, string]> = [];
  readonly resizes: Array<[string, number, number]> = [];
  readonly listeners = new Set<(event: RemotePtyEvent) => void>();

  output(sessionId: string, data: string): void {
    const next = (this.buffers.get(sessionId) ?? "") + data;
    this.buffers.set(sessionId, next);
    for (const l of this.listeners) l({ kind: "data", sessionId, data, endSeq: next.length });
  }
  listTerminals(): RemoteTerminalState[] {
    return [...this.buffers.keys()].map((sessionId) => ({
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
    }));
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
    if (!this.buffers.has(sessionId)) return false;
    this.writes.push([sessionId, data]);
    return true;
  }
  resize(sessionId: string, cols: number, rows: number): boolean {
    if (!this.buffers.has(sessionId)) return false;
    this.resizes.push([sessionId, cols, rows]);
    return true;
  }
  subscribe(listener: (event: RemotePtyEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

async function until(ready: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

/**
 * What the browser does around the page: it remembers the HttpOnly cookie,
 * sends it and the page's Origin with every request and upgrade, and resolves
 * the page's relative URLs.
 */
class Browser {
  cookie: string | null = null;
  readonly sockets: WebSocket[] = [];
  /** Close codes, as they came in. */
  readonly closes: number[] = [];

  constructor(readonly origin: string) {}

  readonly fetch: typeof fetch = async (input, init) => {
    assert.equal(typeof input, "string", "the page only ever fetches relative paths");
    const headers = new Headers(init?.headers);
    headers.set("Origin", this.origin);
    if (this.cookie) headers.set("Cookie", this.cookie);
    const response = await fetch(new URL(input as string, this.origin), { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";")[0] ?? "";
      if (pair.startsWith(`${REMOTE_COOKIE_NAME}=`)) {
        assert.match(line, /HttpOnly/);
        assert.match(line, /SameSite=Strict/);
        this.cookie = pair;
      }
    }
    return response;
  };

  readonly env: ConnectionEnv = {
    createSocket: () => {
      const headers: Record<string, string> = { Origin: this.origin };
      if (this.cookie) headers.Cookie = this.cookie;
      const ws = new WebSocket(`${this.origin.replace(/^http/, "ws")}${REMOTE_WS_PATH}`, {
        headers,
      });
      // Node's `ws` throws an unheard `error`; a browser just fires `close` after it.
      ws.on("error", () => {});
      ws.on("close", (code) => this.closes.push(code));
      this.sockets.push(ws);
      return ws as unknown as SocketLike;
    },
    isOnline: () => true,
    listen: () => () => {},
    retryDelayMs: () => 10,
  };
}

/** One phone: a browser, its key store, and the page's connection once paired. */
class Phone {
  readonly store = createMemoryStore();
  readonly keys: DeviceKeyStore;
  readonly messages: RemoteServerMessage[] = [];
  readonly stopped: StopReason[] = [];
  readonly notices: ConnectionNotice[] = [];
  conn: RemoteConnection | null = null;
  persisted = 0;

  constructor(
    readonly browser: Browser,
    readonly kind: E2eeProviderKind,
  ) {
    this.keys = new DeviceKeyStore(this.store, {
      webcrypto: kind === "webcrypto" ? webcrypto : null,
      persist: () => {
        this.persisted += 1;
        return Promise.resolve(true);
      },
    });
  }

  get crypto(): E2eeCrypto {
    return this.kind === "webcrypto" ? webcrypto : nobleE2eeCrypto;
  }

  /** Open the QR code's URL and pair. `onCode` is the user reading the phone's screen. */
  pair(
    url: string,
    onCode: (code: string) => void,
    deviceName = "Pixel 9",
  ): Promise<PairingOutcome> {
    const fragment = parsePairFragment(new URL(url).hash);
    assert.equal(fragment.rest, "", "nothing of the secret stays in the URL");
    assert.ok(fragment.offer, "the desktop's URL parses");
    return runPairing({
      crypto: this.crypto,
      kind: this.kind,
      offer: fragment.offer,
      deviceName,
      transport: createPairTransport(this.browser.fetch),
      keyStore: this.keys,
      pollIntervalMs: 15,
      onProgress: (progress) => {
        if (progress.step === "code") onCode(progress.code);
      },
    });
  }

  /** Load the page again: read the stored keys and connect with them. */
  async connect(): Promise<DeviceIdentity> {
    const loaded = await this.keys.load();
    assert.ok(loaded.status === "ok", "the keys are in storage");
    const conn = new RemoteConnection({
      identity: loaded.identity,
      keyStore: this.keys,
      checkSession: () => fetchSession(this.browser.fetch),
      onStopped: (reason) => this.stopped.push(reason),
      env: this.browser.env,
    });
    conn.subscribe((message) => this.messages.push(message));
    conn.onNotice((notice) => this.notices.push(notice));
    this.conn = conn;
    conn.start();
    await until(() => conn.isConnected, "the phone to be connected");
    return loaded.identity;
  }

  async next<T extends RemoteServerMessage["t"]>(
    type: T,
    from = 0,
  ): Promise<Extract<RemoteServerMessage, { t: T }>> {
    let found: RemoteServerMessage | undefined;
    await until(() => {
      found = this.messages.slice(from).find((m) => m.t === type);
      return found !== undefined;
    }, `a ${type} message`);
    return found as Extract<RemoteServerMessage, { t: T }>;
  }
}

describe("phone page against the real desktop server", () => {
  let staticRoot: string;
  let bridge: FakeBridge;
  let auth: RemoteAuth;
  let desktop: E2eeKeyPair;
  let server: RemoteServer;
  let origin: string;
  let saved: RemoteDeviceRecord[];
  /** The desktop's clock for offers and "last seen". */
  let clock: { now: number };
  const phones: Phone[] = [];

  before(() => {
    staticRoot = mkdtempSync(join(tmpdir(), "aishelf-remote-web-"));
    writeFileSync(join(staticRoot, "index.html"), "<!doctype html><title>phone</title>");
  });
  after(() => {
    rmSync(staticRoot, { recursive: true, force: true });
  });

  async function boot(): Promise<void> {
    bridge = new FakeBridge();
    bridge.buffers.set("s1", "$ claude\r\nReady.\r\n");
    desktop = nodeGenerateKeyPair();
    saved = [];
    clock = { now: Date.now() };
    auth = new RemoteAuth({
      now: () => clock.now,
      load: () => [],
      save: (devices) => {
        saved = devices;
      },
      desktopPublicKey: () => desktop.publicKey,
      onDropped: (ids) => {
        for (const id of ids) server.disconnectDevice(id);
      },
    });
    server = createRemoteServer({
      bridge,
      auth,
      identity: () => desktop,
      staticRoot,
      port: 0,
      allowedHosts: () => [],
      // Fast beats, so that several are answered within the test.
      tuning: { beatIntervalMs: 25, beatTimeoutMs: 1500, terminalsCoalesceMs: 5 },
    });
    const { port } = await server.start();
    origin = `http://127.0.0.1:${String(port)}`;
  }

  afterEach(async () => {
    for (const phone of phones.splice(0)) {
      phone.conn?.dispose();
      for (const ws of phone.browser.sockets) ws.terminate();
    }
    await server?.stop();
  });

  function newPhone(kind: E2eeProviderKind): Phone {
    const phone = new Phone(new Browser(origin), kind);
    phones.push(phone);
    return phone;
  }

  /** The desktop's "Add device": the URL its QR code encodes (see remote-access.ts). */
  async function qrUrl(): Promise<string> {
    const offer = await auth.createPairingOffer();
    return `${origin}/#pair=${offer.secret}&dk=${offer.desktopKey}`;
  }

  /** Pair like a user would: read the code off the phone, type it on the desktop. */
  async function pairPhone(kind: E2eeProviderKind, name = "Pixel 9"): Promise<Phone> {
    const phone = newPhone(kind);
    const outcome = await phone.pair(
      await qrUrl(),
      (code) => {
        void auth.confirmPairing(code).then((result) => {
          assert.deepEqual(result, { result: "paired" });
        });
      },
      name,
    );
    assert.ok(outcome.ok, `pairing failed: ${JSON.stringify(outcome)}`);
    return phone;
  }

  for (const kind of ["webcrypto", "noble"] as const) {
    it(`pairs, connects, attaches, types and signs out (${kind})`, async () => {
      await boot();
      const phone = newPhone(kind);

      // ── Pairing ──
      assert.deepEqual(await fetchSession(phone.browser.fetch), { kind: "unpaired" });
      let shown = "";
      const outcome = await phone.pair(await qrUrl(), (code) => {
        shown = code;
        // The desktop is now asking for a code, and names the phone.
        assert.equal(auth.pendingPairing()?.deviceName, "Pixel 9");
        assert.equal(phone.store.size, 0, "no key stored before the desktop confirms");
        void auth.confirmPairing(code);
      });
      assert.ok(outcome.ok, `pairing failed: ${JSON.stringify(outcome)}`);
      assert.match(shown, /^[0-9]{6}$/);
      assert.equal(phone.persisted, 1);
      assert.ok(phone.browser.cookie, "the poll's answer set the session cookie");

      const [device] = auth.listDevices();
      assert.ok(device);
      assert.equal(auth.listDevices().length, 1);
      assert.equal(device.id, outcome.identity.deviceId);
      assert.equal(device.name, "Pixel 9");
      assert.equal(device.devicePub, Buffer.from(outcome.identity.devicePub).toString("base64url"));
      assert.deepEqual(outcome.identity.desktopPub, desktop.publicKey);
      // 127.0.0.1 is plain HTTP, and the desktop decided that by itself.
      assert.equal(device.insecureContext, true);
      assert.deepEqual(await fetchSession(phone.browser.fetch), { kind: "ok" });
      assert.deepEqual(server.connectedDeviceIds(), []);

      // ── Connect ──
      const identity = await phone.connect();
      assert.equal(identity.deviceId, device.id);
      const welcome = await phone.next("welcome");
      assert.equal(welcome.v, 2);
      assert.equal(welcome.deviceName, "Pixel 9");
      assert.deepEqual(
        welcome.terminals.map((t) => t.sessionId),
        ["s1"],
      );
      assert.deepEqual(server.connectedDeviceIds(), [device.id]);
      assert.ok(phone.conn);

      // ── Attach, snapshot, live data ──
      assert.equal(phone.conn.send({ t: "attach", sessionId: "s1" }), true);
      const snapshot = await phone.next("snapshot");
      assert.equal(snapshot.sessionId, "s1");
      assert.equal(snapshot.buffer, "$ claude\r\nReady.\r\n");
      assert.equal(snapshot.endSeq, snapshot.buffer.length);
      assert.equal(snapshot.reset, false);

      bridge.output("s1", "héllo 終端機 \u001b[32mok\u001b[0m\r\n");
      const data = await phone.next("data");
      assert.equal(data.data, "héllo 終端機 \u001b[32mok\u001b[0m\r\n");
      assert.equal(data.endSeq, snapshot.endSeq + data.data.length);

      // ── Input and resize ──
      assert.equal(phone.conn.send({ t: "input", sessionId: "s1", data: "ls -la\r" }), true);
      assert.equal(phone.conn.send({ t: "input", sessionId: "s1", data: "\u0003" }), true);
      await until(() => bridge.writes.length === 2, "the keystrokes at the PTY");
      assert.deepEqual(bridge.writes, [
        ["s1", "ls -la\r"],
        ["s1", "\u0003"],
      ]);
      phone.conn.send({ t: "resize", sessionId: "s1", cols: 48, rows: 30 });
      await until(() => bridge.resizes.length === 1, "the resize at the PTY");
      assert.deepEqual(bridge.resizes, [["s1", 48, 30]]);

      // A burst of output while typing: every frame arrives, in order.
      const before = phone.messages.length;
      for (let i = 0; i < 50; i++) {
        bridge.output("s1", `line ${String(i)}\r\n`);
        if (i % 10 === 0) phone.conn.send({ t: "input", sessionId: "s1", data: String(i) });
      }
      await until(
        () => phone.messages.slice(before).filter((m) => m.t === "data").length === 50,
        "fifty data frames",
      );
      assert.deepEqual(
        phone.messages
          .slice(before)
          .flatMap((m) => (m.t === "data" ? [m.data] : []))
          .join(""),
        Array.from({ length: 50 }, (_, i) => `line ${String(i)}\r\n`).join(""),
      );
      await until(() => bridge.writes.length === 7, "the typing during the burst");

      // ── Beats ── The desktop marks the device as seen only when a beat is
      // answered, so its clock showing up there is the echo having arrived.
      for (let round = 0; round < 3; round++) {
        clock.now += 90_000;
        const at = clock.now;
        await until(() => auth.listDevices()[0]?.lastSeenAt === at, "an answered beat");
      }
      assert.equal(saved[0]?.lastSeenAt, clock.now);
      assert.equal(phone.conn.isConnected, true);
      assert.deepEqual(phone.browser.closes, [], "the socket was never dropped");
      assert.equal(phone.browser.sockets.length, 1);
      assert.deepEqual(
        phone.messages.filter((m) => m.t === "beat"),
        [],
        "beats are not shown to the page",
      );
      assert.deepEqual(
        phone.messages.filter((m) => m.t === "error"),
        [],
      );
      assert.deepEqual(phone.notices, []);
      // Input sent after all that waiting is still fresh.
      phone.conn.send({ t: "input", sessionId: "s1", data: "still here\r" });
      await until(() => bridge.writes.length === 8, "input after the wait");

      // ── Sign out ──
      assert.equal(phone.conn.signOut(), true);
      await until(() => phone.stopped.length === 1, "the phone to stop");
      assert.deepEqual(phone.stopped, ["signed_out"]);
      assert.deepEqual(await phone.keys.load(), { status: "missing" });
      assert.equal(phone.store.size, 0);
      assert.deepEqual(auth.listDevices(), []);
      assert.deepEqual(saved, []);
      await until(() => server.connectedDeviceIds().length === 0, "the socket to close");
      // The cookie the browser still holds is worth nothing now.
      assert.deepEqual(await fetchSession(phone.browser.fetch), { kind: "unpaired" });
    });
  }

  it("reconnects after a dropped socket with a new handshake, and attaches again", async () => {
    await boot();
    const phone = await pairPhone("webcrypto");
    await phone.connect();
    assert.ok(phone.conn);
    phone.conn.send({ t: "attach", sessionId: "s1" });
    await phone.next("snapshot");

    // The network goes away under the socket.
    phone.browser.sockets[0]?.terminate();
    await until(() => phone.conn?.isConnected === false, "the drop to be noticed");
    const mark = phone.messages.length;
    await until(() => phone.conn?.isConnected === true, "the reconnect");
    assert.equal(phone.browser.sockets.length, 2);
    await phone.next("welcome", mark);

    bridge.output("s1", "while away\r\n");
    phone.conn.send({ t: "attach", sessionId: "s1" });
    const snapshot = await phone.next("snapshot", mark);
    assert.match(snapshot.buffer, /while away/);
    phone.conn.send({ t: "input", sessionId: "s1", data: "back\r" });
    await until(() => bridge.writes.length === 1, "input on the new socket");
    assert.deepEqual(phone.stopped, []);
    assert.equal((await phone.keys.load()).status, "ok");
  });

  it("deletes the keys when the desktop removes the device", async () => {
    await boot();
    const phone = await pairPhone("noble");
    const identity = await phone.connect();

    // "Remove" in the desktop's device list.
    assert.equal(auth.revoke(identity.deviceId), true);
    server.disconnectDevice(identity.deviceId);

    await until(() => phone.stopped.length === 1, "the phone to stop");
    assert.deepEqual(phone.stopped, ["revoked"]);
    assert.deepEqual(await phone.keys.load(), { status: "missing" });
  });

  it("keeps the keys when only the cookie stops working", async () => {
    await boot();
    const phone = await pairPhone("webcrypto");
    const identity = await phone.connect();
    assert.ok(phone.conn);

    // The desktop forgets the device without being able to tell the phone:
    // the socket dies, and the next upgrade is refused with 401.
    assert.equal(auth.revoke(identity.deviceId), true);
    phone.browser.sockets[0]?.terminate();

    await until(() => phone.stopped.length === 1, "the phone to stop");
    assert.deepEqual(phone.stopped, ["unpaired"]);
    const loaded = await phone.keys.load();
    assert.ok(loaded.status === "ok");
    assert.equal(loaded.identity.deviceId, identity.deviceId);
  });

  it("stops with the keys intact when the cookie belongs to another device", async () => {
    await boot();
    const mine = await pairPhone("noble", "Mine");
    const other = await pairPhone("noble", "Other");
    // This browser's cookie now names the other device: the desktop closes with 4003.
    mine.browser.cookie = other.browser.cookie;
    const loaded = await mine.keys.load();
    assert.ok(loaded.status === "ok");
    const conn = new RemoteConnection({
      identity: loaded.identity,
      keyStore: mine.keys,
      checkSession: () => fetchSession(mine.browser.fetch),
      onStopped: (reason) => mine.stopped.push(reason),
      env: mine.browser.env,
    });
    mine.conn = conn;
    conn.start();
    await until(() => mine.stopped.length === 1, "the phone to stop");
    assert.deepEqual(mine.stopped, ["insecure"]);
    assert.equal(mine.browser.sockets.length, 3, "three attempts, then it is the user's call");
    assert.equal((await mine.keys.load()).status, "ok");
    assert.equal(auth.listDevices().length, 2);
  });

  it("stops with the keys intact when the desktop's key is not the paired one", async () => {
    await boot();
    const phone = await pairPhone("webcrypto");
    // Someone answering for the desktop without its key: the handshake goes
    // through, and the first frame gives it away on both sides.
    desktop = nodeGenerateKeyPair();
    const loaded = await phone.keys.load();
    assert.ok(loaded.status === "ok");
    const conn = new RemoteConnection({
      identity: loaded.identity,
      keyStore: phone.keys,
      checkSession: () => fetchSession(phone.browser.fetch),
      onStopped: (reason) => phone.stopped.push(reason),
      env: phone.browser.env,
    });
    phone.conn = conn;
    conn.start();
    await until(() => phone.stopped.length === 1, "the phone to stop");
    assert.deepEqual(phone.stopped, ["insecure"]);
    assert.equal(conn.isConnected, false);
    assert.equal((await phone.keys.load()).status, "ok");
  });

  it("reports each way a pairing ends without one", async () => {
    await boot();

    // Rejected: three wrong codes typed on the desktop.
    let phone = newPhone("noble");
    let outcome = await phone.pair(await qrUrl(), (code) => {
      const wrong = code === "000000" ? "000001" : "000000";
      void (async () => {
        await auth.confirmPairing(wrong);
        await auth.confirmPairing(wrong);
        await auth.confirmPairing(wrong);
      })();
    });
    assert.deepEqual(outcome, { ok: false, reason: "rejected" });
    assert.equal(phone.store.size, 0);

    // Rejected: the user closed the dialog.
    phone = newPhone("webcrypto");
    outcome = await phone.pair(await qrUrl(), () => void auth.cancelPairing());
    assert.deepEqual(outcome, { ok: false, reason: "rejected" });

    // Expired: the QR code on screen was replaced by a newer one.
    const stale = await qrUrl();
    await qrUrl();
    phone = newPhone("noble");
    outcome = await phone.pair(stale, () => assert.fail("no code for a dead offer"));
    assert.deepEqual(outcome, { ok: false, reason: "expired" });

    // Busy: a second phone scans a code another one is already using.
    const shared = await qrUrl();
    const firstPhone = newPhone("noble");
    let second: PairingOutcome | null = null;
    const first = await firstPhone.pair(shared, (code) => {
      void (async () => {
        second = await newPhone("noble").pair(shared, () => assert.fail("no code for the second"));
        await auth.confirmPairing(code);
      })();
    });
    assert.ok(first.ok);
    assert.deepEqual(second, { ok: false, reason: "busy" });

    // Wrong desktop key in the link: the desktop's start check fails.
    const real = new URL(await qrUrl());
    const otherKey = await nobleE2eeCrypto.compressPublicKey(nodeGenerateKeyPair().publicKey);
    const forged = `${origin}/${real.hash.replace(/dk=.*/, `dk=${Buffer.from(otherKey).toString("base64url")}`)}`;
    phone = newPhone("noble");
    outcome = await phone.pair(forged, () => assert.fail("no code for a forged link"));
    assert.deepEqual(outcome, { ok: false, reason: "expired" });

    // Network: nobody is listening.
    const live = await qrUrl();
    await server.stop();
    phone = newPhone("noble");
    outcome = await phone.pair(live, () => assert.fail("no code without a desktop"));
    assert.deepEqual(outcome, { ok: false, reason: "network" });
    assert.deepEqual(await fetchSession(phone.browser.fetch), { kind: "unreachable" });
  });
});
