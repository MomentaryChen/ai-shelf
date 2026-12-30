import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import {
  E2EE_HS1_TIMEOUT_MS,
  E2EE_INSECURE_SESSION_IDLE_MS,
  E2EE_MAX_PENDING_SOCKETS_PER_DEVICE,
  E2EE_PAIR_NONCE_BYTES,
  E2EE_PAIR_SECRET_BYTES,
  E2EE_STALE_ACK_MS,
  base64UrlDecode,
  base64UrlDecodeExact,
  base64UrlEncode,
  derivePairingKeys,
  pairCommit,
  pairPollTag,
  pairSas,
  pairStartTag,
  startClientHandshake,
  verifyPairDoneTag,
  type E2eeKeyPair,
  type E2eeSession,
} from "../../shared/remote-e2ee.js";
import {
  REMOTE_CLOSE_BEAT,
  REMOTE_CLOSE_DECRYPT,
  REMOTE_CLOSE_FULL,
  REMOTE_CLOSE_HANDSHAKE,
  REMOTE_CLOSE_POLICY,
  REMOTE_CLOSE_REVOKED,
  REMOTE_COOKIE_NAME,
  REMOTE_MAX_CLIENT_FRAME_BYTES,
  REMOTE_PAIRING_RESULT_GRACE_MS,
  REMOTE_PAIRING_TTL_MS,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_SESSION_IDLE_MS,
  type RemotePairPollRequest,
  type RemotePairRevealRequest,
  type RemotePairStartRequest,
  type RemotePtyBridge,
  type RemotePtyEvent,
  type RemoteServerMessage,
  type RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import { nodeE2eeCrypto, nodeGenerateKeyPair } from "./e2ee-node.js";
import {
  REMOTE_PAIR_MAX_FAILURES_PER_WINDOW,
  RemoteAuth,
  type RemoteDeviceRecord,
} from "./remote-pairing.js";
import {
  createRemoteServer,
  hostnameOfHostHeader,
  isLoopbackAddress,
  hostnameOfOrigin,
  parseCookieHeader,
  type RemoteServer,
  type RemoteServerOptions,
} from "./remote-server.js";

const crypto = nodeE2eeCrypto;
const PUBLIC_HOST = "pc.tail1234.ts.net";
const PUBLIC_ORIGIN = `https://${PUBLIC_HOST}`;

class FakeBridge implements RemotePtyBridge {
  readonly buffers = new Map<string, string>();
  readonly writes: Array<[string, string]> = [];
  readonly resizes: Array<[string, number, number]> = [];
  readonly listeners = new Set<(event: RemotePtyEvent) => void>();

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

interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** What a phone holds after reading the QR code. */
interface Scan {
  pairId: Uint8Array;
  authKey: Uint8Array;
  desktopPub: Uint8Array;
  expiresAt: number;
}

/** One phone's side of a pairing: its key and the three request bodies. */
interface PairingPhone {
  key: E2eeKeyPair;
  start: RemotePairStartRequest;
  reveal: RemotePairRevealRequest;
  poll: RemotePairPollRequest;
  sas(nd: Uint8Array): Promise<string>;
}

async function makePhone(scan: Scan, deviceName = ""): Promise<PairingPhone> {
  const key = await crypto.generateKeyPair();
  const np = await crypto.randomBytes(E2EE_PAIR_NONCE_BYTES);
  const commit = await pairCommit(crypto, key.publicKey, np);
  const { pairId, authKey, desktopPub } = scan;
  const tag = await pairStartTag(crypto, authKey, { pairId, commit, deviceName, desktopPub });
  const pollTag = await pairPollTag(crypto, authKey, { pairId, devicePub: key.publicKey });
  return {
    key,
    start: {
      v: 2,
      pairId: base64UrlEncode(pairId),
      commit: base64UrlEncode(commit),
      deviceName,
      tag: base64UrlEncode(tag),
    },
    reveal: {
      pairId: base64UrlEncode(pairId),
      devicePub: base64UrlEncode(key.publicKey),
      np: base64UrlEncode(np),
    },
    poll: { pairId: base64UrlEncode(pairId), tag: base64UrlEncode(pollTag) },
    sas: (nd) => pairSas(crypto, authKey, { devicePub: key.publicKey, desktopPub, np, nd }),
  };
}

/** A paired phone: everything it stored, plus the cookie its browser holds. */
interface PairedPhone {
  id: string;
  token: string;
  key: E2eeKeyPair;
  desktopPub: Uint8Array;
}

/** Messages that change something and so carry `ack` (R5). */
const ACKED = new Set(["attach", "detach", "input", "resize", "signout"]);

/**
 * The phone end of one WebSocket, on the node crypto provider: it runs the
 * handshake, encrypts what it says and decrypts what it hears, so a test reads
 * and writes plain messages and can await them in order.
 */
class Client {
  /** Decrypted messages, beats left out. */
  readonly messages: RemoteServerMessage[] = [];
  /** Every WebSocket message exactly as it arrived. */
  readonly raw: Array<{ data: Buffer; isBinary: boolean }> = [];
  /** Every binary frame this client sent, for replaying. */
  readonly sentFrames: Buffer[] = [];
  hs1 = "";
  beats = 0;
  answerBeats = true;
  undecryptable = 0;
  closeCode: number | null = null;
  session: E2eeSession | null = null;
  private cursor = 0;
  private rawCursor = 0;
  private waiters: Array<() => void> = [];
  private sendTail: Promise<void> = Promise.resolve();
  private receiveTail: Promise<void> = Promise.resolve();
  readonly closed: Promise<number>;
  readonly opened: Promise<void>;

  constructor(readonly ws: WebSocket) {
    ws.on("message", (data: Buffer, isBinary: boolean) => {
      this.raw.push({ data, isBinary });
      if (isBinary && this.session) this.receive(this.session, data);
      this.wake();
    });
    this.opened = new Promise((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    this.closed = new Promise((resolve) => {
      ws.once("close", (code) => {
        this.closeCode = code;
        this.wake();
        resolve(code);
      });
    });
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  private receive(session: E2eeSession, data: Buffer): void {
    // The counter is taken here, in arrival order.
    const opened = session.opener.openText(new Uint8Array(data));
    opened.catch(() => {});
    this.receiveTail = this.receiveTail.then(async () => {
      let text: string;
      try {
        text = await opened;
      } catch {
        this.undecryptable += 1;
        return;
      }
      const msg = JSON.parse(text) as RemoteServerMessage;
      if (msg.t === "beat") {
        this.beats += 1;
        if (this.answerBeats) this.say({ t: "beat", n: msg.n });
      } else {
        this.messages.push(msg);
      }
      this.wake();
    });
  }

  private async wait(ready: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 3_000;
    while (!ready()) {
      if (this.closeCode !== null) {
        throw new Error(`socket closed (${this.closeCode}) while waiting for ${what}`);
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await Promise.race([new Promise<void>((r) => this.waiters.push(r)), sleep(100)]);
    }
  }

  /** The next WebSocket message as it arrived, undecrypted. */
  async nextRaw(): Promise<{ data: Buffer; isBinary: boolean }> {
    await this.wait(() => this.rawCursor < this.raw.length, "a frame");
    return this.raw[this.rawCursor++];
  }

  /** Send `hs1` and nothing more. `as` swaps in what an impostor would get wrong. */
  async sendHs1(phone: PairedPhone, as: Partial<PairedPhone> = {}) {
    const identity = { ...phone, ...as };
    const handshake = await startClientHandshake(crypto, {
      deviceId: identity.id,
      deviceKey: identity.key.privateKey,
      devicePub: identity.key.publicKey,
      desktopPub: identity.desktopPub,
    });
    this.hs1 = handshake.hs1;
    this.ws.send(handshake.hs1);
    return handshake;
  }

  /** Send `hs1`, read `hs2`, derive the keys. Proves nothing to the server yet. */
  async handshake(phone: PairedPhone, as: Partial<PairedPhone> = {}): Promise<void> {
    const handshake = await this.sendHs1(phone, as);
    const hs2 = await this.nextRaw();
    assert.equal(hs2.isBinary, false, "hs2 is a text frame");
    this.session = await handshake.finish(hs2.data.toString("utf8"));
  }

  /** Encrypt and send. `ack` is filled in as an up-to-date phone would. */
  say(msg: { t: string; ack?: number } & Record<string, unknown>): void {
    const session = this.session;
    assert.ok(session, "handshake first");
    const full =
      ACKED.has(msg.t) && msg.ack === undefined ? { ...msg, ack: session.opener.count } : msg;
    this.sayRaw(JSON.stringify(full));
  }

  /** Encrypt and send any plaintext. */
  sayRaw(text: string): void {
    const session = this.session;
    assert.ok(session, "handshake first");
    const sealed = session.sealer.sealText(text);
    this.sendTail = this.sendTail.then(async () => {
      const frame = Buffer.from(await sealed);
      this.sentFrames.push(frame);
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send(frame, { binary: true });
    });
  }

  /** Everything handed to `say` has been written to the socket. */
  flushed(): Promise<void> {
    return this.sendTail;
  }

  /** How many desktop frames this phone has decrypted: its `ack`. */
  get seen(): number {
    return this.session?.opener.count ?? 0;
  }

  async next(): Promise<RemoteServerMessage> {
    await this.wait(() => this.cursor < this.messages.length, "a message");
    return this.messages[this.cursor++];
  }

  async hello(): Promise<Extract<RemoteServerMessage, { t: "welcome" }>> {
    this.say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    const welcome = await this.next();
    assert.ok(welcome.t === "welcome");
    return welcome;
  }

  /** Round-trip, so everything the server sent before this point has arrived. */
  async sync(): Promise<RemoteServerMessage[]> {
    const id = Math.floor(Math.random() * 1e9);
    this.say({ t: "ping", id });
    const seen: RemoteServerMessage[] = [];
    for (;;) {
      const msg = await this.next();
      if (msg.t === "pong" && msg.id === id) return seen;
      seen.push(msg);
    }
  }
}

describe("header parsing", () => {
  it("extracts the hostname from Host", () => {
    assert.equal(hostnameOfHostHeader("PC.Tail1234.ts.net:443"), "pc.tail1234.ts.net");
    assert.equal(hostnameOfHostHeader("127.0.0.1:8080"), "127.0.0.1");
    assert.equal(hostnameOfHostHeader("localhost."), "localhost");
    assert.equal(hostnameOfHostHeader("evil.com@localhost"), null);
    assert.equal(hostnameOfHostHeader("localhost/x"), null);
    assert.equal(hostnameOfHostHeader(undefined), null);
  });

  it("extracts the hostname from Origin", () => {
    assert.equal(hostnameOfOrigin("https://pc.tail1234.ts.net"), "pc.tail1234.ts.net");
    assert.equal(hostnameOfOrigin("http://localhost:5173"), "localhost");
    assert.equal(hostnameOfOrigin("null"), null);
    assert.equal(hostnameOfOrigin("file:///x"), null);
    assert.equal(hostnameOfOrigin(undefined), null);
  });

  it("tells loopback addresses from everything else", () => {
    for (const address of [
      "127.0.0.1",
      "127.0.0.53",
      "127.255.255.254",
      "::1",
      "::ffff:127.0.0.1",
      "::FFFF:127.0.0.1",
    ]) {
      assert.equal(isLoopbackAddress(address), true, address);
    }
    for (const address of [
      undefined,
      "",
      "192.168.1.20",
      "10.0.0.1",
      "::ffff:192.168.1.20",
      "fe80::1",
      "::",
      "0.0.0.0",
      "1127.0.0.1",
      "127.0.0.1.evil",
      "127.0.0",
      "127.0.0.256",
      "::ffff:127.0.0.1x",
      "localhost",
    ]) {
      assert.equal(isLoopbackAddress(address), false, String(address));
    }
  });

  it("parses cookies", () => {
    const cookies = parseCookieHeader('a=1; aishelf_remote=tok%2B1; b="q"; broken; c=%E0%A4%A');
    assert.equal(cookies.get("a"), "1");
    assert.equal(cookies.get("aishelf_remote"), "tok+1");
    assert.equal(cookies.get("b"), "q");
    assert.equal(cookies.has("c"), false);
  });
});

describe("remote server", () => {
  let staticRoot: string;
  let bridge: FakeBridge;
  let auth: RemoteAuth;
  let desktop: E2eeKeyPair;
  let server: RemoteServer;
  let port: number;
  let changes: number;
  /** The pairing clock (offers, idle expiry); the server's own clock is `options.now`. */
  let clock: { now: number };
  let saved: RemoteDeviceRecord[];
  const clients: Client[] = [];

  before(() => {
    staticRoot = mkdtempSync(join(tmpdir(), "aishelf-remote-"));
    writeFileSync(join(staticRoot, "index.html"), "<!doctype html><title>phone</title>");
    mkdirSync(join(staticRoot, "assets"));
    writeFileSync(join(staticRoot, "assets", "app-abc123.js"), "console.log(1)");
    writeFileSync(join(staticRoot, "..", "aishelf-remote-secret.txt"), "secret");
  });
  after(() => {
    rmSync(staticRoot, { recursive: true, force: true });
    rmSync(join(staticRoot, "..", "aishelf-remote-secret.txt"), { force: true });
  });

  async function boot(overrides: Partial<RemoteServerOptions> = {}): Promise<void> {
    bridge = new FakeBridge();
    desktop = nodeGenerateKeyPair();
    clock = { now: 1_000_000 };
    saved = [];
    changes = 0;
    auth = new RemoteAuth({
      load: () => [],
      save: (devices) => {
        saved = devices;
      },
      now: () => clock.now,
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
      allowedHosts: () => [PUBLIC_HOST],
      onConnectionsChanged: () => {
        changes += 1;
      },
      ...overrides,
    });
    ({ port } = await server.start());
  }

  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.terminate();
    await server?.stop();
  });

  function http(
    method: string,
    path: string,
    opts: { host?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<HttpResult> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port,
          method,
          path,
          agent: false,
          headers: { Host: opts.host ?? PUBLIC_HOST, ...opts.headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(opts.body);
    });
  }

  /** POST a pairing step the way the page does. */
  function post(
    step: "start" | "reveal" | "poll",
    body: unknown,
    headers: Record<string, string> = {},
    host?: string,
  ): Promise<HttpResult> {
    return http("POST", `/api/pair/${step}`, {
      host,
      headers: { "Content-Type": "application/json", Origin: PUBLIC_ORIGIN, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  /** Make an offer on the desktop and read its QR code like a phone would. */
  async function scan(): Promise<Scan> {
    const offer = await auth.createPairingOffer();
    const secret = base64UrlDecodeExact(offer.secret, E2EE_PAIR_SECRET_BYTES);
    assert.ok(secret);
    const keys = await derivePairingKeys(crypto, secret);
    const desktopPub = await crypto.decompressPublicKey(base64UrlDecode(offer.desktopKey));
    return { ...keys, desktopPub, expiresAt: offer.expiresAt };
  }

  /** `start` and `reveal` over HTTP; returns the code the phone now shows. */
  async function revealOverHttp(
    phone: PairingPhone,
    headers: Record<string, string> = {},
    host?: string,
  ): Promise<string> {
    const started = await post("start", phone.start, headers, host);
    assert.equal(started.status, 200, started.body);
    const nd = base64UrlDecodeExact(
      (JSON.parse(started.body) as { nd: string }).nd,
      E2EE_PAIR_NONCE_BYTES,
    );
    assert.ok(nd);
    const revealed = await post("reveal", phone.reveal, headers, host);
    assert.equal(revealed.status, 200, revealed.body);
    assert.deepEqual(JSON.parse(revealed.body), { ok: true });
    return phone.sas(nd);
  }

  /** Pair a device without going through HTTP. */
  async function issue(name = "Phone", insecureContext = false): Promise<PairedPhone> {
    const scanned = await scan();
    const phone = await makePhone(scanned, name);
    const info = { userAgent: "TestBrowser/1", insecureContext };
    const started = await auth.pairStart(phone.start, info);
    assert.ok(started.ok);
    assert.deepEqual(await auth.pairReveal(phone.reveal, info), { ok: true });
    assert.deepEqual(await auth.confirmPairing(await phone.sas(started.nd)), { result: "paired" });
    const polled = await auth.pairPoll(phone.poll);
    assert.ok(polled.ok && polled.status === "paired");
    return {
      id: polled.deviceId,
      token: polled.token,
      key: phone.key,
      desktopPub: scanned.desktopPub,
    };
  }

  /**
   * The server drops a connection from its list on its own close event, which
   * can land a moment after the phone has seen the close.
   */
  async function noneConnected(): Promise<void> {
    const deadline = Date.now() + 2_000;
    while (server.connectedDeviceIds().length > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.deepEqual(server.connectedDeviceIds(), []);
  }

  function cookieFor(token: string): string {
    return `${REMOTE_COOKIE_NAME}=${encodeURIComponent(token)}`;
  }

  function lastSeen(deviceId: string): number | undefined {
    return auth.listDevices().find((d) => d.id === deviceId)?.lastSeenAt;
  }

  function dial(
    opts: { token?: string; origin?: string | null; host?: string; path?: string } = {},
  ): WebSocket {
    const headers: Record<string, string> = { Host: opts.host ?? PUBLIC_HOST };
    if (opts.token) headers.Cookie = cookieFor(opts.token);
    if (opts.origin !== null) headers.Origin = opts.origin ?? PUBLIC_ORIGIN;
    return new WebSocket(`ws://127.0.0.1:${port}${opts.path ?? "/ws"}`, { headers });
  }

  /** An open socket that has only shown its cookie. */
  async function open(token: string): Promise<Client> {
    const client = new Client(dial({ token }));
    clients.push(client);
    await client.opened;
    return client;
  }

  /** A socket that finished the handshake and was welcomed. */
  async function connect(phone: PairedPhone): Promise<Client> {
    const client = await open(phone.token);
    await client.handshake(phone);
    await client.hello();
    return client;
  }

  /** Status of a refused upgrade. */
  function refusal(ws: WebSocket): Promise<number> {
    return new Promise((resolve, reject) => {
      ws.once("unexpected-response", (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once("open", () => {
        ws.terminate();
        reject(new Error("upgrade was accepted"));
      });
      ws.once("error", reject);
    });
  }

  // ── HTTP ────────────────────────────────────────────────────────────────

  it("rejects a foreign Host with 421", async () => {
    await boot();
    const phone = await makePhone(await scan());
    assert.equal((await http("GET", "/", { host: "evil.example" })).status, 421);
    assert.equal((await http("GET", "/api/session", { host: "evil.example" })).status, 421);
    assert.equal((await post("start", phone.start, {}, "evil.example")).status, 421);
    for (const host of [
      PUBLIC_HOST,
      `${PUBLIC_HOST}:443`,
      `localhost:${port}`,
      `127.0.0.1:${port}`,
    ]) {
      assert.equal((await http("GET", "/", { host })).status, 200, host);
    }
    // The refused request did not bind the offer.
    assert.equal((await post("start", phone.start)).status, 200);
  });

  it("reads the allow-list on every request", async () => {
    let hosts: string[] = [];
    await boot({ allowedHosts: () => hosts });
    assert.equal((await http("GET", "/")).status, 421);
    hosts = [PUBLIC_HOST.toUpperCase()];
    assert.equal((await http("GET", "/")).status, 200);
  });

  it("serves the bundle with security headers", async () => {
    await boot();
    const index = await http("GET", "/");
    assert.equal(index.status, 200);
    assert.match(index.body, /phone/);
    assert.match(index.headers["content-type"] ?? "", /^text\/html/);
    assert.equal(index.headers["x-content-type-options"], "nosniff");
    assert.equal(index.headers["referrer-policy"], "no-referrer");
    assert.equal(index.headers["x-frame-options"], "DENY");
    assert.equal(index.headers["cache-control"], "no-store");
    const csp = String(index.headers["content-security-policy"] ?? "");
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /connect-src 'self'/);

    const asset = await http("GET", "/assets/app-abc123.js");
    assert.equal(asset.status, 200);
    assert.match(asset.headers["content-type"] ?? "", /^text\/javascript/);
    assert.match(asset.headers["cache-control"] ?? "", /immutable/);
    assert.equal(asset.headers["x-content-type-options"], "nosniff");

    const head = await http("HEAD", "/index.html");
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
  });

  it("serves nothing outside the static root", async () => {
    await boot();
    for (const path of [
      "/missing.js",
      "/assets",
      "/assets/",
      "/../aishelf-remote-secret.txt",
      "/%2e%2e/aishelf-remote-secret.txt",
      "/..%5caishelf-remote-secret.txt",
      "/assets/..%2f..%2faishelf-remote-secret.txt",
      "/api/unknown",
      // R2: the desktop key travels in the QR code; there is no endpoint for it.
      "/api/identity",
    ]) {
      const res = await http("GET", path);
      assert.equal(res.status, 404, path);
      assert.doesNotMatch(res.body, /secret/);
      assert.equal(res.headers["x-content-type-options"], "nosniff");
    }
    assert.equal((await http("POST", "/")).status, 405);
    assert.equal((await http("GET", "/ws")).status, 426);
  });

  it("answers 503 when the bundle is missing", async () => {
    const empty = mkdtempSync(join(tmpdir(), "aishelf-remote-empty-"));
    try {
      await boot({ staticRoot: empty });
      const res = await http("GET", "/");
      assert.equal(res.status, 503);
      assert.match(res.headers["content-type"] ?? "", /^text\/plain/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("pairs through start, reveal and poll, then opens an encrypted session", async () => {
    await boot();
    bridge.append("s1", "");
    const scanned = await scan();
    const phone = await makePhone(scanned, "  Pixel  ");
    const headers = {
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36",
      "Content-Type": "application/json; charset=utf-8",
    };

    const started = await post("start", phone.start, headers);
    assert.equal(started.status, 200);
    assert.equal(started.headers["cache-control"], "no-store");
    assert.equal(started.headers["set-cookie"], undefined);
    const startBody = JSON.parse(started.body) as { ok: boolean; nd: string };
    assert.deepEqual(Object.keys(startBody).sort(), ["nd", "ok"]);
    const nd = base64UrlDecodeExact(startBody.nd, E2EE_PAIR_NONCE_BYTES);
    assert.ok(nd);
    // Idempotent: the same request gets the same nonce.
    assert.deepEqual(JSON.parse((await post("start", phone.start, headers)).body), startBody);

    const revealed = await post("reveal", phone.reveal, headers);
    assert.equal(revealed.status, 200);
    assert.deepEqual(JSON.parse(revealed.body), { ok: true });
    assert.deepEqual(JSON.parse((await post("reveal", phone.reveal, headers)).body), { ok: true });
    assert.deepEqual(auth.pendingPairing(), {
      deviceName: "Pixel",
      userAgent: "Chrome on Android",
      attemptsLeft: 3,
      insecureContext: false,
    });

    // Poll before the user has typed anything.
    for (let i = 0; i < 2; i++) {
      const waiting = await post("poll", phone.poll, headers);
      assert.equal(waiting.status, 200);
      assert.deepEqual(JSON.parse(waiting.body), { ok: true, status: "pending" });
      assert.equal(waiting.headers["set-cookie"], undefined);
    }
    assert.deepEqual(auth.listDevices(), []);

    // The user reads the six digits off the phone and types them on the desktop.
    assert.deepEqual(await auth.confirmPairing(await phone.sas(nd)), { result: "paired" });

    const polled = await post("poll", phone.poll, headers);
    assert.equal(polled.status, 200);
    const done = JSON.parse(polled.body) as {
      ok: boolean;
      status: string;
      deviceId: string;
      tag2: string;
    };
    assert.deepEqual(Object.keys(done).sort(), ["deviceId", "ok", "status", "tag2"]);
    assert.equal(done.status, "paired");
    const [device] = auth.listDevices();
    assert.equal(done.deviceId, device.id);
    assert.equal(device.name, "Pixel");
    assert.equal(device.insecureContext, false);
    assert.equal(device.devicePub, base64UrlEncode(phone.key.publicKey));

    // What the phone checks before it stores anything.
    const tag2 = base64UrlDecode(done.tag2);
    const doneFields = {
      pairId: scanned.pairId,
      devicePub: phone.key.publicKey,
      desktopPub: scanned.desktopPub,
      deviceId: done.deviceId,
    };
    assert.equal(await verifyPairDoneTag(crypto, scanned.authKey, doneFields, tag2), true);
    assert.equal(
      await verifyPairDoneTag(
        crypto,
        scanned.authKey,
        { ...doneFields, desktopPub: nodeGenerateKeyPair().publicKey },
        tag2,
      ),
      false,
      "tag2 covers the desktop key",
    );

    const setCookie = polled.headers["set-cookie"];
    assert.equal(setCookie?.length, 1);
    const attrs = setCookie[0].split("; ");
    const token = decodeURIComponent(attrs[0].slice(REMOTE_COOKIE_NAME.length + 1));
    assert.equal(auth.authenticate(token)?.id, device.id);
    assert.deepEqual(
      attrs.slice(1).sort(),
      [
        "HttpOnly",
        `Max-Age=${REMOTE_SESSION_IDLE_MS / 1000}`,
        "Path=/",
        "SameSite=Strict",
        "Secure",
      ].sort(),
    );

    // Idempotent until the offer's original expiry: same answer, same cookie, one device.
    const again = await post("poll", phone.poll, headers);
    assert.deepEqual(JSON.parse(again.body), done);
    assert.deepEqual(again.headers["set-cookie"], setCookie);
    assert.equal(auth.listDevices().length, 1);

    // The cookie value round-trips through the server's own parser.
    const session = await http("GET", "/api/session", { headers: { Cookie: attrs[0] } });
    assert.equal(session.status, 200);
    assert.deepEqual(JSON.parse(session.body), { ok: true, v: 2 });

    // And the keys the phone now holds open a session.
    const client = await open(token);
    await client.handshake({
      id: done.deviceId,
      token,
      key: phone.key,
      desktopPub: scanned.desktopPub,
    });
    const welcome = await client.hello();
    assert.equal(welcome.v, 2);
    assert.equal(welcome.deviceName, "Pixel");
    assert.deepEqual(
      welcome.terminals.map((t) => t.sessionId),
      ["s1"],
    );
  });

  it("marks a device paired on a plain-HTTP host and gives its cookie seven days", async () => {
    await boot();
    const local = { Origin: `http://localhost:${port}` };
    const phone = await makePhone(await scan());
    const sas = await revealOverHttp(phone, local, `localhost:${port}`);
    assert.equal(auth.pendingPairing()?.insecureContext, true);
    await auth.confirmPairing(sas);

    const res = await post("poll", phone.poll, local, `localhost:${port}`);
    assert.equal(res.status, 200);
    const cookie = res.headers["set-cookie"]![0];
    assert.doesNotMatch(cookie, /Secure/);
    assert.match(cookie, /HttpOnly; SameSite=Strict; Path=\//);
    assert.match(cookie, new RegExp(`Max-Age=${E2EE_INSECURE_SESSION_IDLE_MS / 1000}(;|$)`));
    assert.equal(auth.listDevices()[0].insecureContext, true);

    // Sliding the cookie keeps the shorter lifetime.
    const session = await http("GET", "/api/session", {
      host: `localhost:${port}`,
      headers: { Cookie: cookie.split("; ")[0] },
    });
    assert.match(
      session.headers["set-cookie"]![0],
      new RegExp(`Max-Age=${E2EE_INSECURE_SESSION_IDLE_MS / 1000}(;|$)`),
    );
  });

  it("decides insecureContext from the host, not from anything the phone sends", async () => {
    await boot();
    const phone = await makePhone(await scan());
    // Start on the tunnel, reveal on plain HTTP: the weaker of the two counts.
    assert.equal((await post("start", { ...phone.start, insecureContext: false })).status, 200);
    const local = { Origin: `http://127.0.0.1:${port}` };
    const revealed = await post(
      "reveal",
      { ...phone.reveal, insecureContext: false },
      local,
      `127.0.0.1:${port}`,
    );
    assert.equal(revealed.status, 200);
    assert.equal(auth.pendingPairing()?.insecureContext, true);
  });

  it("serves a local network address over plain HTTP only when allowed", async () => {
    const lanHost = "192.168.1.20";
    const lan = () => ({ Origin: `http://${lanHost}:${port}` });

    await boot();
    let phone = await makePhone(await scan());
    assert.equal((await http("GET", "/", { host: `${lanHost}:${port}` })).status, 421);
    assert.equal((await post("start", phone.start, lan(), `${lanHost}:${port}`)).status, 421);
    await server.stop();

    await boot({ lanHosts: () => [lanHost] });
    phone = await makePhone(await scan());
    const sas = await revealOverHttp(phone, lan(), `${lanHost}:${port}`);
    await auth.confirmPairing(sas);
    const paired = await post("poll", phone.poll, lan(), `${lanHost}:${port}`);
    assert.equal(paired.status, 200);
    const cookie = String(paired.headers["set-cookie"]);
    assert.match(cookie, /HttpOnly/);
    assert.doesNotMatch(cookie, /Secure/);
    assert.equal(auth.listDevices()[0].insecureContext, true);

    // The public name still has to be HTTPS.
    const plainPublic = await post("start", (await makePhone(await scan())).start, {
      Origin: PUBLIC_ORIGIN.replace("https:", "http:"),
    });
    assert.equal(plainPublic.status, 403);
  });

  describe("requests that did not come from this machine", () => {
    const lanHost = "192.168.1.20";
    /** Every request looks like it came from a phone on the local network. */
    const fromLan = { lanHosts: () => [lanHost], peerAddress: () => "192.168.1.77" };
    const lan = () => ({ Origin: `http://${lanHost}:${port}` });
    const claimed = { Origin: PUBLIC_ORIGIN };

    it("cannot pass as HTTPS by naming the public host", async () => {
      // The reviewer's attack: plain HTTP on the LAN with the tunnel's Host and Origin.
      await boot(fromLan);
      const phone = await makePhone(await scan());
      for (const step of ["start", "reveal", "poll"] as const) {
        const res = await post(step, phone[step], claimed);
        assert.equal(res.status, 421, step);
        assert.equal(res.headers["set-cookie"], undefined);
      }
      assert.equal(auth.pendingPairing(), null);
      assert.equal((await http("GET", "/")).status, 421);
      assert.equal((await http("GET", "/api/session")).status, 421);
      // Nor with a mix: the LAN address as Host, HTTPS claimed in Origin.
      const mixed = await post(
        "start",
        phone.start,
        { Origin: `https://${lanHost}:${port}` },
        `${lanHost}:${port}`,
      );
      assert.equal(mixed.status, 403);
      assert.equal((await post("start", phone.start, claimed, `${lanHost}:${port}`)).status, 403);
      // localhost names this machine only from this machine.
      assert.equal((await http("GET", "/", { host: `localhost:${port}` })).status, 421);
      assert.equal(auth.listDevices().length, 0);
    });

    it("pairs as insecure under the LAN address, with a cookie that is not Secure", async () => {
      await boot(fromLan);
      const phone = await makePhone(await scan());
      const sas = await revealOverHttp(phone, lan(), `${lanHost}:${port}`);
      assert.equal(auth.pendingPairing()?.insecureContext, true);
      await auth.confirmPairing(sas);
      const paired = await post("poll", phone.poll, lan(), `${lanHost}:${port}`);
      assert.equal(paired.status, 200);
      const cookie = paired.headers["set-cookie"]![0];
      assert.doesNotMatch(cookie, /Secure/);
      assert.equal(auth.listDevices()[0].insecureContext, true);

      const session = await http("GET", "/api/session", {
        host: `${lanHost}:${port}`,
        headers: { Cookie: cookie.split("; ")[0] },
      });
      assert.equal(session.status, 200);
      assert.doesNotMatch(session.headers["set-cookie"]![0], /Secure/);
    });

    it("is refused entirely when local network access is off", async () => {
      await boot({ peerAddress: () => "192.168.1.77" });
      assert.equal((await http("GET", "/")).status, 421);
      assert.equal((await http("GET", "/", { host: `${lanHost}:${port}` })).status, 421);
    });

    it("upgrades only under the LAN address", async () => {
      await boot(fromLan);
      const phone = await issue("Phone", true);
      assert.equal(await refusal(dial({ token: phone.token })), 421);
      assert.equal(
        await refusal(dial({ token: phone.token, host: `${lanHost}:${port}` })),
        403,
        "the public origin on the LAN host",
      );
      assert.equal(
        await refusal(
          dial({
            token: phone.token,
            host: `${lanHost}:${port}`,
            origin: `https://${lanHost}:${port}`,
          }),
        ),
        403,
        "an HTTPS origin on a socket without TLS",
      );
      const client = new Client(
        dial({ token: phone.token, host: `${lanHost}:${port}`, origin: lan().Origin }),
      );
      clients.push(client);
      await client.opened;
      await client.handshake(phone);
      await client.hello();
      assert.deepEqual(server.connectedDeviceIds(), [phone.id]);
    });

    it("reads the socket's own address, in every loopback form", async () => {
      // No override here: the test's own connection is loopback, so the public host is served.
      await boot({ lanHosts: () => [lanHost] });
      assert.equal((await http("GET", "/")).status, 200);
      const phone = await makePhone(await scan());
      await revealOverHttp(phone);
      assert.equal(auth.pendingPairing()?.insecureContext, false);
      await server.stop();

      for (const address of ["::1", "::ffff:127.0.0.1", "127.0.0.1"]) {
        await boot({ lanHosts: () => [lanHost], peerAddress: () => address });
        assert.equal((await http("GET", "/")).status, 200, address);
        await server.stop();
      }
    });
  });

  it("refuses every pairing step without an allowed Origin", async () => {
    await boot();
    const phone = await makePhone(await scan());
    for (const step of ["start", "reveal", "poll"] as const) {
      const body = JSON.stringify(phone[step]);
      const noOrigin = await http("POST", `/api/pair/${step}`, {
        headers: { "Content-Type": "application/json" },
        body,
      });
      assert.equal(noOrigin.status, 403, step);
      assert.equal(noOrigin.headers["set-cookie"], undefined);
      assert.equal((await post(step, body, { Origin: "https://evil.example" })).status, 403);
      assert.equal((await post(step, body, { Origin: "null" })).status, 403);
    }
    // Nothing above reached the offer: the first commit still binds it.
    const sas = await revealOverHttp(phone);
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
  });

  it("maps malformed pairing requests to 400 and refuses v1", async () => {
    await boot();
    const phone = await makePhone(await scan());
    const short = base64UrlEncode(new Uint8Array(8));

    const bad: Array<["start" | "reveal" | "poll", unknown]> = [
      ["start", "{"],
      ["start", "[]"],
      ["start", '"text"'],
      ["start", { ...phone.start, pairId: short }],
      ["start", { ...phone.start, commit: 5 }],
      ["start", { ...phone.start, tag: `${phone.start.tag}=` }],
      ["start", { ...phone.start, deviceName: undefined }],
      ["start", { ...phone.start, deviceName: 1 }],
      ["start", { ...phone.start, deviceName: "x".repeat(81) }],
      ["start", { ...phone.start, v: "2" }],
      ["start", { ...phone.start, pad: "x".repeat(5000) }],
      ["reveal", "{}"],
      ["reveal", { ...phone.reveal, np: short }],
      ["reveal", { ...phone.reveal, devicePub: short }],
      // 65 bytes, but not an uncompressed point.
      ["reveal", { ...phone.reveal, devicePub: base64UrlEncode(new Uint8Array(65)) }],
      ["poll", "{}"],
      ["poll", { ...phone.poll, tag: short }],
      ["poll", { pairId: phone.poll.pairId }],
    ];
    for (const [step, body] of bad) {
      const res = await post(step, body);
      assert.equal(res.status, 400, `${step} ${JSON.stringify(body).slice(0, 60)}`);
      assert.deepEqual(JSON.parse(res.body), { ok: false, error: "bad_request" });
    }
    assert.equal((await post("start", phone.start, { "Content-Type": "text/plain" })).status, 400);
    for (const step of ["start", "reveal", "poll"]) {
      assert.equal((await http("GET", `/api/pair/${step}`)).status, 405);
    }

    // Protocol v1: the old endpoint is gone, and its body is named as outdated.
    const oldPath = await http("POST", "/api/pair", {
      headers: { "Content-Type": "application/json", Origin: PUBLIC_ORIGIN },
      body: JSON.stringify({ code: "good-code" }),
    });
    assert.equal(oldPath.status, 404);
    for (const body of [
      { code: "good-code" },
      { ...phone.start, v: 1 },
      { ...phone.start, v: 3 },
    ]) {
      const res = await post("start", body);
      assert.equal(res.status, 400);
      assert.deepEqual(JSON.parse(res.body), { ok: false, error: "unsupported_version" });
    }

    // None of it touched the offer.
    assert.equal((await post("start", phone.start)).status, 200);
  });

  it("maps pairing refusals to status codes", async () => {
    await boot();
    const scanned = await scan();
    const phone = await makePhone(scanned);
    const outsider = await makePhone({ ...scanned, authKey: new Uint8Array(32) });
    const second = await makePhone(scanned);

    // Wrong tag.
    const wrong = await post("start", outsider.start);
    assert.equal(wrong.status, 403);
    assert.deepEqual(JSON.parse(wrong.body), { ok: false, error: "invalid_code" });
    // Poll and reveal before there is anything to poll or reveal.
    assert.equal((await post("poll", phone.poll)).status, 403);
    assert.equal((await post("reveal", phone.reveal)).status, 403);

    assert.equal((await post("start", phone.start)).status, 200);
    // A second commit while the offer is bound.
    const busy = await post("start", second.start);
    assert.equal(busy.status, 409);
    assert.deepEqual(JSON.parse(busy.body), { ok: false, error: "busy" });
    // A reveal that does not open the bound commit.
    const mismatch = await post("reveal", second.reveal);
    assert.equal(mismatch.status, 403);
    assert.deepEqual(JSON.parse(mismatch.body), { ok: false, error: "invalid_code" });
    assert.equal(auth.pendingPairing(), null);

    // Three wrong codes on the desktop.
    assert.equal((await post("reveal", phone.reveal)).status, 200);
    for (let i = 0; i < 3; i++) await auth.confirmPairing("000000");
    const afterWrong = await auth.confirmPairing("000000");
    assert.deepEqual(afterWrong, { result: "none" });
    for (let i = 0; i < 2; i++) {
      const rejected = await post("poll", phone.poll);
      assert.equal(rejected.status, 200);
      assert.deepEqual(JSON.parse(rejected.body), { ok: true, status: "rejected" });
      assert.equal(rejected.headers["set-cookie"], undefined);
    }
    const spent = await post("start", phone.start);
    assert.equal(spent.status, 403);
    assert.deepEqual(JSON.parse(spent.body), { ok: false, error: "rejected" });
    assert.deepEqual(auth.listDevices(), []);
  });

  it("rejects a waiting device when the desktop user cancels", async () => {
    await boot();
    const phone = await makePhone(await scan());
    const sas = await revealOverHttp(phone);
    await auth.cancelPairing();
    assert.deepEqual(JSON.parse((await post("poll", phone.poll)).body), {
      ok: true,
      status: "rejected",
    });
    assert.deepEqual(await auth.confirmPairing(sas), { result: "none" });
    assert.deepEqual(auth.listDevices(), []);
  });

  it("stops answering for an offer at its expiry", async () => {
    await boot();
    const scanned = await scan();
    const phone = await makePhone(scanned);
    const sas = await revealOverHttp(phone);
    await auth.confirmPairing(sas);
    clock.now = scanned.expiresAt - 1;
    assert.equal(scanned.expiresAt, 1_000_000 + REMOTE_PAIRING_TTL_MS);
    assert.equal(
      (JSON.parse((await post("poll", phone.poll)).body) as { status: string }).status,
      "paired",
    );
    // A finished pairing waits a little past the expiry for the phone's next poll.
    clock.now = scanned.expiresAt + REMOTE_PAIRING_RESULT_GRACE_MS - 1;
    const late = await post("poll", phone.poll);
    assert.equal((JSON.parse(late.body) as { status: string }).status, "paired");
    assert.match(String(late.headers["set-cookie"]), /^aishelf_remote=/);
    clock.now = scanned.expiresAt + REMOTE_PAIRING_RESULT_GRACE_MS;
    const gone = await post("poll", phone.poll);
    assert.equal(gone.status, 403);
    assert.deepEqual(JSON.parse(gone.body), { ok: false, error: "invalid_code" });
    assert.equal(gone.headers["set-cookie"], undefined);

    // An offer nobody confirmed dies the same way.
    const unconfirmed = await scan();
    const latePhone = await makePhone(unconfirmed);
    await revealOverHttp(latePhone);
    clock.now = unconfirmed.expiresAt;
    assert.equal((await post("poll", latePhone.poll)).status, 403);
    assert.equal((await post("start", latePhone.start)).status, 403);
    assert.equal(auth.listDevices().length, 1);
  });

  it("rate-limits failed requests without blocking the right phone", async () => {
    await boot();
    const scanned = await scan();
    const phone = await makePhone(scanned);
    const outsider = await makePhone({ ...scanned, authKey: new Uint8Array(32) });
    for (let i = 0; i < REMOTE_PAIR_MAX_FAILURES_PER_WINDOW; i++) {
      assert.equal((await post("start", outsider.start)).status, 403);
    }
    const limited = await post("start", outsider.start);
    assert.equal(limited.status, 429);
    assert.deepEqual(JSON.parse(limited.body), { ok: false, error: "rate_limited" });
    assert.equal((await post("poll", outsider.poll)).status, 429);

    const sas = await revealOverHttp(phone);
    assert.deepEqual(await auth.confirmPairing(sas), { result: "paired" });
    assert.equal((await post("poll", phone.poll)).status, 200);
  });

  it("reports only whether the cookie is known, and slides it", async () => {
    await boot();
    const none = await http("GET", "/api/session");
    assert.equal(none.status, 401);
    assert.deepEqual(JSON.parse(none.body), { ok: false, v: 2 });
    assert.equal(
      (await http("GET", "/api/session", { headers: { Cookie: cookieFor("bogus") } })).status,
      401,
    );

    const { token } = await issue("Tablet");
    const res = await http("GET", "/api/session", {
      headers: { Cookie: `other=1; ${cookieFor(token)}` },
    });
    assert.equal(res.status, 200);
    // No device name: that is in the encrypted `welcome`.
    assert.deepEqual(JSON.parse(res.body), { ok: true, v: 2 });
    assert.doesNotMatch(res.body, /Tablet/);
    assert.match(
      res.headers["set-cookie"]![0],
      new RegExp(`Max-Age=${REMOTE_SESSION_IDLE_MS / 1000}`),
    );
    assert.match(res.headers["set-cookie"]![0], /Secure/);
  });

  it("a cookie alone cannot revoke, evict, or refresh lastSeenAt", async () => {
    await boot({ tuning: { maxSocketsPerDevice: 1, maxPendingSocketsPerDevice: 3 } });
    bridge.append("s1", "");
    const phone = await issue();
    const real = await connect(phone);
    const pairedAt = lastSeen(phone.id);
    assert.equal(pairedAt, clock.now);
    clock.now += 60_000;
    const stolen = { Cookie: cookieFor(phone.token), Origin: PUBLIC_ORIGIN };

    // Revoke: signing out over HTTP no longer exists.
    for (const method of ["DELETE", "POST", "PUT"]) {
      const res = await http(method, "/api/session", { headers: stolen });
      assert.equal(res.status, 405, method);
      assert.equal(res.headers["set-cookie"], undefined);
    }
    assert.equal(auth.authenticate(phone.token)?.id, phone.id);

    // Evict: sockets that only showed the cookie have their own quota and
    // never push out the phone's socket, whatever they send. One too many
    // costs the oldest of them its place.
    const squatters: Client[] = [];
    const extra = await open(phone.token);
    for (let i = 0; i < 3; i++) squatters.push(await open(phone.token));
    assert.equal(await extra.closed, 1006);
    const other = await issue("Other");
    // With hs1 of another device, with a v1 hello, with garbage after a valid hs1.
    await squatters[0].sendHs1(phone, { id: other.id });
    squatters[1].ws.send(JSON.stringify({ t: "hello", v: 1 }));
    await squatters[2].handshake(phone, { key: nodeGenerateKeyPair() });
    squatters[2].say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    assert.equal(await squatters[0].closed, REMOTE_CLOSE_HANDSHAKE);
    assert.equal(await squatters[1].closed, REMOTE_CLOSE_HANDSHAKE);
    assert.equal(await squatters[2].closed, REMOTE_CLOSE_DECRYPT);
    for (const squatter of squatters) assert.deepEqual(squatter.messages, []);

    assert.deepEqual(await real.sync(), [], "the phone's socket is still open");
    assert.deepEqual(server.connectedDeviceIds(), [phone.id]);
    assert.equal(changes, 1, "nothing the squatters did showed up as a connection");

    // Refresh: neither the session check nor any of the above counted as seen.
    assert.equal((await http("GET", "/api/session", { headers: stolen })).status, 200);
    assert.equal(lastSeen(phone.id), pairedAt);

    // The phone itself, proving its key again, does count.
    const second = await connect(phone);
    assert.equal(lastSeen(phone.id), clock.now);
    assert.equal(await real.closed, 1006, "its own newer socket replaced the older one");
    assert.deepEqual(await second.sync(), []);
  });

  // ── WebSocket: upgrade ──────────────────────────────────────────────────

  it("refuses upgrades that fail a check", async () => {
    await boot();
    const { token } = await issue();
    assert.equal(await refusal(dial({})), 401);
    assert.equal(await refusal(dial({ token: "bogus" })), 401);
    assert.equal(await refusal(dial({ token, origin: "https://evil.example" })), 403);
    assert.equal(await refusal(dial({ token, origin: null })), 403);
    // Same machine name is not enough: cookies ignore the port and the scheme.
    assert.equal(await refusal(dial({ token, origin: `${PUBLIC_ORIGIN}:8443` })), 403);
    assert.equal(
      await refusal(dial({ token, origin: PUBLIC_ORIGIN.replace("https:", "http:") })),
      403,
    );
    assert.equal(await refusal(dial({ token, origin: "http://localhost:5173" })), 403);
    assert.equal(await refusal(dial({ token, host: "evil.example" })), 421);
    assert.equal(await refusal(dial({ token, path: "/other" })), 404);
    await noneConnected();
    assert.equal(changes, 0);
  });

  // ── WebSocket: handshake ────────────────────────────────────────────────

  it("welcomes after the handshake and tracks the connection", async () => {
    await boot();
    bridge.append("s1", "");
    const phone = await issue("Pixel");
    clock.now += 5_000;

    const client = await open(phone.token);
    await client.handshake(phone);
    assert.deepEqual(server.connectedDeviceIds(), [], "not connected until the keys are confirmed");
    assert.equal(changes, 0);
    assert.equal(lastSeen(phone.id), clock.now - 5_000);

    const welcome = await client.hello();
    assert.equal(welcome.v, REMOTE_PROTOCOL_VERSION);
    assert.equal(welcome.deviceName, "Pixel");
    assert.deepEqual(
      welcome.terminals.map((t) => t.sessionId),
      ["s1"],
    );
    assert.deepEqual(server.connectedDeviceIds(), [phone.id]);
    assert.equal(changes, 1);
    assert.equal(lastSeen(phone.id), clock.now);
    // Two handshake frames in the clear, then ciphertext only.
    assert.deepEqual(
      client.raw.map((f) => f.isBinary),
      [false, true],
    );
    // Only long words: ciphertext is random, so a short one such as "s1" shows up by chance.
    assert.doesNotMatch(client.raw[1].data.toString("latin1"), /welcome|Pixel|sessionId/);

    client.ws.close();
    await client.closed;
    await sleep(20);
    await noneConnected();
    assert.equal(changes, 2);
    assert.equal(bridge.listeners.size, 1, "one subscription however many sockets come and go");
  });

  it("sends nothing but hs2 before the phone's first frame decrypts", async () => {
    await boot({ tuning: { beatIntervalMs: 10, terminalsCoalesceMs: 0 } });
    bridge.append("s1", "secret output");
    const phone = await issue();
    const idle = await open(phone.token);
    const client = await open(phone.token);
    await client.handshake(phone);

    bridge.output("s1", "more secret output");
    bridge.append("s2", "");
    bridge.emit({ kind: "terminals" });
    bridge.emit({ kind: "exit", sessionId: "s1", exitCode: 0 });
    await sleep(80);

    assert.equal(idle.raw.length, 0, "nothing at all before hs1");
    assert.equal(client.raw.length, 1, "only hs2 after it");
    assert.equal(client.raw[0].isBinary, false);
    assert.deepEqual(Object.keys(JSON.parse(client.raw[0].data.toString()) as object).sort(), [
      "es",
      "t",
    ]);
    await noneConnected();

    await client.hello();
    assert.deepEqual(server.connectedDeviceIds(), [phone.id]);
  });

  it("refuses a v1 client", async () => {
    await boot();
    const phone = await issue();
    const client = await open(phone.token);
    client.ws.send(JSON.stringify({ t: "hello", v: 1 }));
    assert.equal(await client.closed, REMOTE_CLOSE_HANDSHAKE);
    assert.equal(client.raw.length, 0);

    // hs1 of any version but 2.
    const future = await open(phone.token);
    const hs1 = await startClientHandshake(crypto, {
      deviceId: phone.id,
      deviceKey: phone.key.privateKey,
      devicePub: phone.key.publicKey,
      desktopPub: phone.desktopPub,
    });
    future.ws.send(JSON.stringify({ ...(JSON.parse(hs1.hs1) as object), v: 1 }));
    assert.equal(await future.closed, REMOTE_CLOSE_HANDSHAKE);
    assert.equal(future.raw.length, 0);
    await noneConnected();
  });

  it("refuses malformed first frames", async () => {
    await boot();
    const phone = await issue();
    const hs1 = (
      await startClientHandshake(crypto, {
        deviceId: phone.id,
        deviceKey: phone.key.privateKey,
        devicePub: phone.key.publicKey,
        desktopPub: phone.desktopPub,
      })
    ).hs1;
    const parsed = JSON.parse(hs1) as Record<string, unknown>;
    const frames: Array<[string | Buffer, boolean]> = [
      ["garbage", false],
      [Buffer.from(hs1), true],
      [JSON.stringify({ ...parsed, extra: 1 }), false],
      [JSON.stringify({ ...parsed, ec: base64UrlEncode(new Uint8Array(65)) }), false],
      // 65 bytes starting 0x04 that are not a point on the curve.
      [JSON.stringify({ ...parsed, ec: base64UrlEncode(new Uint8Array(65).fill(4)) }), false],
      [JSON.stringify({ ...parsed, pad: "x".repeat(600) }), false],
    ];
    for (const [frame, binary] of frames) {
      const client = await open(phone.token);
      client.ws.send(frame, { binary });
      assert.equal(await client.closed, REMOTE_CLOSE_HANDSHAKE, String(frame).slice(0, 40));
      assert.equal(client.raw.length, 0);
    }
  });

  it("refuses a deviceId that is not the cookie's device", async () => {
    await boot();
    const a = await issue("A");
    const b = await issue("B");
    // B's phone, complete with B's key, on a socket opened with A's cookie.
    const client = await open(a.token);
    await client.sendHs1(b);
    assert.equal(await client.closed, REMOTE_CLOSE_HANDSHAKE);
    assert.equal(client.raw.length, 0, "not even hs2");
    await noneConnected();
  });

  it("closes a socket whose phone does not hold the device key", async () => {
    await boot();
    bridge.append("s1", "output");
    const phone = await issue();
    const seenAt = lastSeen(phone.id);
    clock.now += 5_000;

    // The cookie and the device id are right; the key is someone else's.
    const client = await open(phone.token);
    await client.handshake(phone, { key: nodeGenerateKeyPair() });
    client.say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    client.say({ t: "attach", sessionId: "s1" });
    client.say({ t: "input", sessionId: "s1", data: "id\r" });
    assert.equal(await client.closed, REMOTE_CLOSE_DECRYPT);
    assert.equal(client.raw.length, 1, "nothing after hs2");
    assert.deepEqual(bridge.writes, []);
    await noneConnected();
    assert.equal(changes, 0);
    assert.equal(lastSeen(phone.id), seenAt);
  });

  it("closes a socket whose phone has the wrong desktop key", async () => {
    await boot();
    const phone = await issue();
    const client = await open(phone.token);
    await client.handshake(phone, { desktopPub: nodeGenerateKeyPair().publicKey });
    client.say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    assert.equal(await client.closed, REMOTE_CLOSE_DECRYPT);
    await noneConnected();
  });

  it("gets nothing out of a replayed hs1", async () => {
    await boot();
    bridge.append("s1", "output");
    const phone = await issue();
    const original = await connect(phone);
    original.say({ t: "attach", sessionId: "s1" });
    await original.sync();
    await original.flushed();
    const recorded = { hs1: original.hs1, frames: [...original.sentFrames] };
    assert.ok(recorded.frames.length >= 2);

    // Someone who recorded that session and has the cookie plays it back.
    const replay = await open(phone.token);
    replay.ws.send(recorded.hs1);
    const hs2 = await replay.nextRaw();
    assert.equal(hs2.isBinary, false);
    assert.notDeepEqual(hs2.data, original.raw[0].data, "a fresh server key each time");
    for (const frame of recorded.frames) replay.ws.send(frame, { binary: true });
    assert.equal(await replay.closed, REMOTE_CLOSE_DECRYPT);
    assert.equal(replay.raw.length, 1, "nothing but hs2 came back");
    assert.deepEqual(server.connectedDeviceIds(), [phone.id]);
    assert.equal(changes, 1);
    assert.deepEqual(await original.sync(), []);
  });

  it("closes a socket that is slow to finish the handshake", async () => {
    await boot({ tuning: { handshakeTimeoutMs: 60 } });
    const phone = await issue();
    // Says nothing at all.
    const silent = await open(phone.token);
    // Sends hs1 and stops there.
    const half = await open(phone.token);
    await half.handshake(phone);
    assert.equal(await silent.closed, REMOTE_CLOSE_HANDSHAKE);
    assert.equal(await half.closed, REMOTE_CLOSE_HANDSHAKE);
    assert.equal(silent.raw.length, 0);
    assert.equal(half.raw.length, 1);
    await noneConnected();

    // One that finishes in time is not affected by the timer afterwards.
    const client = await connect(phone);
    await sleep(120);
    assert.deepEqual(await client.sync(), []);
  });

  it("caps sockets that have not finished the handshake, per device, dropping the oldest", async () => {
    await boot({ tuning: { maxPendingSocketsPerDevice: 2, maxSocketsPerDevice: 4 } });
    const phone = await issue();
    const other = await issue("Other");
    const established = [await connect(phone), await connect(phone)];
    const theirPending = await open(other.token);

    const first = await open(phone.token);
    const second = await open(phone.token);
    // A third is let in, at the cost of the oldest pending one of that device.
    const third = await open(phone.token);
    assert.equal(await first.closed, 1006);
    const fourth = await open(phone.token);
    assert.equal(await second.closed, 1006);

    // Nothing established was pushed out to make room, nor anything of another device.
    for (const client of established) assert.deepEqual(await client.sync(), []);
    await theirPending.handshake(other);
    await theirPending.hello();
    assert.deepEqual(server.connectedDeviceIds().sort(), [phone.id, other.id].sort());

    // The two that are left can still finish.
    for (const client of [third, fourth]) {
      await client.handshake(phone);
      await client.hello();
    }
    for (const client of [...established, third, fourth, theirPending]) {
      assert.deepEqual(await client.sync(), []);
    }
  });

  it("a cookie alone cannot keep the real phone from connecting", async () => {
    // The reviewer's attack: park cookie-only sockets on every pending place.
    await boot();
    const phone = await issue();
    const parked: Client[] = [];
    for (let i = 0; i < E2EE_MAX_PENDING_SOCKETS_PER_DEVICE + 1; i++) {
      // Every one of them is let in; none is answered 503.
      parked.push(await open(phone.token));
    }
    assert.equal(await parked[0].closed, 1006, "the oldest gave up its place");
    const real = await connect(phone);
    assert.deepEqual(await real.sync(), []);
    assert.deepEqual(server.connectedDeviceIds(), [phone.id]);
    for (const client of parked) assert.equal(client.raw.length, 0, "and none was sent anything");
  });

  it("closes a socket that does not send hs1 at once", async () => {
    await boot({ tuning: { hs1TimeoutMs: 60, handshakeTimeoutMs: 5_000 } });
    const phone = await issue();
    const silent = await open(phone.token);
    // One that sent hs1 in time has the full handshake timeout left.
    const half = await open(phone.token);
    await half.handshake(phone);
    assert.equal(await silent.closed, REMOTE_CLOSE_HANDSHAKE);
    assert.equal(silent.raw.length, 0);
    await sleep(150);
    assert.equal(half.closeCode, null);
    await half.hello();
    assert.deepEqual(await half.sync(), []);
  });

  it("gives a silent socket two seconds by default", () => {
    assert.equal(E2EE_HS1_TIMEOUT_MS, 2_000);
  });

  it("caps sockets that have not finished the handshake, in total", async () => {
    await boot({ tuning: { maxPendingSockets: 2 } });
    const a = await issue("A");
    const b = await issue("B");
    const c = await issue("C");
    const established = await connect(a);
    await open(a.token);
    await open(b.token);
    assert.equal(await refusal(dial({ token: c.token })), 503);
    assert.equal(await refusal(dial({ token: a.token })), 503);
    assert.deepEqual(await established.sync(), []);
  });

  // ── WebSocket: record layer ─────────────────────────────────────────────

  it("closes on a tampered frame", async () => {
    await boot();
    bridge.append("s1", "");
    const phone = await issue();
    const client = await connect(phone);
    client.say({ t: "attach", sessionId: "s1" });
    await client.sync();

    // Encrypt an input frame, flip one bit, send it.
    assert.ok(client.session);
    const frame = Buffer.from(
      await client.session.sealer.sealText(
        JSON.stringify({ t: "input", sessionId: "s1", data: "ls\r", ack: client.seen }),
      ),
    );
    frame[5] ^= 0x01;
    client.ws.send(frame, { binary: true });
    assert.equal(await client.closed, REMOTE_CLOSE_DECRYPT);
    assert.deepEqual(bridge.writes, []);
    await noneConnected();
  });

  it("closes on a truncated or extended frame", async () => {
    await boot();
    const phone = await issue();
    for (const mangle of [
      (frame: Buffer) => frame.subarray(0, frame.length - 1),
      (frame: Buffer) => Buffer.concat([frame, Buffer.from([0])]),
      () => Buffer.alloc(8),
      () => Buffer.alloc(0),
    ]) {
      const client = await connect(phone);
      assert.ok(client.session);
      const frame = Buffer.from(
        await client.session.sealer.sealText(JSON.stringify({ t: "ping", id: 1 })),
      );
      client.ws.send(mangle(frame), { binary: true });
      assert.equal(await client.closed, REMOTE_CLOSE_DECRYPT);
    }
  });

  it("closes on a replayed frame, having acted on it once", async () => {
    await boot();
    bridge.append("s1", "");
    const phone = await issue();
    const client = await connect(phone);
    client.say({ t: "attach", sessionId: "s1" });
    await client.sync();

    client.say({ t: "input", sessionId: "s1", data: "rm x\r" });
    await client.sync();
    await client.flushed();
    assert.deepEqual(bridge.writes, [["s1", "rm x\r"]]);

    // The input frame is the one before the sync's ping.
    const input = client.sentFrames.at(-2);
    assert.ok(input);
    client.ws.send(input, { binary: true });
    assert.equal(await client.closed, REMOTE_CLOSE_DECRYPT);
    assert.deepEqual(bridge.writes, [["s1", "rm x\r"]]);
  });

  it("closes on frames sent out of order", async () => {
    await boot();
    bridge.append("s1", "");
    const phone = await issue();
    const client = await connect(phone);
    assert.ok(client.session);
    const attach = Buffer.from(
      await client.session.sealer.sealText(
        JSON.stringify({ t: "attach", sessionId: "s1", ack: client.seen }),
      ),
    );
    const input = Buffer.from(
      await client.session.sealer.sealText(
        JSON.stringify({ t: "input", sessionId: "s1", data: "x", ack: client.seen }),
      ),
    );
    client.ws.send(input, { binary: true });
    client.ws.send(attach, { binary: true });
    assert.equal(await client.closed, REMOTE_CLOSE_DECRYPT);
    assert.deepEqual(bridge.writes, []);
  });

  it("closes on a cleartext frame after the handshake", async () => {
    await boot();
    bridge.append("s1", "");
    const phone = await issue();

    const client = await connect(phone);
    client.say({ t: "attach", sessionId: "s1" });
    await client.sync();
    client.ws.send(JSON.stringify({ t: "input", sessionId: "s1", data: "ls\r", ack: client.seen }));
    assert.equal(await client.closed, REMOTE_CLOSE_DECRYPT);
    assert.deepEqual(bridge.writes, []);

    // A second hs1 is no different.
    const again = await connect(phone);
    again.ws.send(again.hs1);
    assert.equal(await again.closed, REMOTE_CLOSE_DECRYPT);

    // Nor is cleartext between hs2 and the first encrypted frame.
    const early = await open(phone.token);
    await early.handshake(phone);
    early.ws.send(JSON.stringify({ t: "hello", v: REMOTE_PROTOCOL_VERSION }));
    assert.equal(await early.closed, REMOTE_CLOSE_DECRYPT);
    assert.equal(early.raw.length, 1);
  });

  it("refuses a frame over the size limit at the WebSocket layer", async () => {
    await boot();
    const phone = await issue();
    const client = await connect(phone);
    client.ws.send(Buffer.alloc(REMOTE_MAX_CLIENT_FRAME_BYTES + 1), { binary: true });
    assert.equal(await client.closed, 1009);
    await sleep(20);
    await noneConnected();

    // Before the handshake as well.
    const early = await open(phone.token);
    early.ws.send("x".repeat(REMOTE_MAX_CLIENT_FRAME_BYTES + 1));
    assert.equal(await early.closed, 1009);
  });

  // ── WebSocket: protocol ─────────────────────────────────────────────────

  it("closes on a wrong protocol version", async () => {
    await boot();
    const phone = await issue();
    const client = await open(phone.token);
    await client.handshake(phone);
    client.say({ t: "hello", v: 99 });
    assert.deepEqual(await client.next(), { t: "error", code: "unsupported_version" });
    assert.equal(await client.closed, REMOTE_CLOSE_POLICY);
  });

  it("closes when the first encrypted frame is not hello", async () => {
    await boot();
    bridge.append("s1", "");
    const phone = await issue();
    const client = await open(phone.token);
    await client.handshake(phone);
    client.say({ t: "attach", sessionId: "s1" });
    assert.deepEqual(await client.next(), { t: "error", code: "bad_message" });
    assert.equal(await client.closed, REMOTE_CLOSE_POLICY);
  });

  it("closes after three invalid frames", async () => {
    await boot();
    const client = await connect(await issue());
    client.sayRaw("garbage");
    // A v1 message: no `ack`.
    client.sayRaw(JSON.stringify({ t: "input", sessionId: "s1", data: "x" }));
    client.say({ t: "resize", sessionId: "s1", cols: 1, rows: 1 });
    for (let i = 0; i < 3; i++)
      assert.deepEqual(await client.next(), { t: "error", code: "bad_message" });
    assert.equal(await client.closed, REMOTE_CLOSE_POLICY);
  });

  it("attaches with a snapshot and then gap-free live data", async () => {
    await boot();
    bridge.append("s1", "history ");
    const client = await connect(await issue());

    client.say({ t: "attach", sessionId: "ghost" });
    assert.deepEqual(await client.sync(), [
      { t: "error", code: "unknown_session", sessionId: "ghost" },
    ]);

    // Output appended before the attach whose event is delivered after it.
    const late = bridge.append("s1", "before-attach ");
    client.say({ t: "attach", sessionId: "s1" });
    const first = await client.sync();
    assert.equal(first.length, 1);
    assert.ok(first[0].t === "snapshot");
    assert.equal(first[0].reset, false);
    assert.equal(first[0].buffer, "history before-attach ");
    assert.equal(first[0].endSeq, 22);

    bridge.emit(late);
    const overlap = bridge.append("s1", "after ");
    assert.ok(overlap.kind === "data");
    bridge.emit({ ...overlap, data: "attach after " });
    for (let i = 0; i < 50; i++) bridge.output("s1", `line ${i}\r\n`);
    bridge.output("other", "not for this socket");

    const live = await client.sync();
    let screen = first[0].buffer;
    let seq = first[0].endSeq;
    for (const msg of live) {
      assert.ok(msg.t === "data", `unexpected ${msg.t}`);
      assert.equal(msg.sessionId, "s1");
      assert.equal(msg.endSeq - msg.data.length, seq);
      screen += msg.data;
      seq = msg.endSeq;
    }
    assert.equal(screen, bridge.buffers.get("s1"));
    assert.equal(live.length, 51);
    assert.equal(client.undecryptable, 0);
  });

  it("passes input and resize to the bridge only when attached", async () => {
    await boot();
    bridge.append("s1", "");
    const client = await connect(await issue());

    client.say({ t: "input", sessionId: "s1", data: "ls\r" });
    client.say({ t: "resize", sessionId: "s1", cols: 100, rows: 30 });
    assert.deepEqual(await client.sync(), [
      { t: "error", code: "not_attached", sessionId: "s1" },
      { t: "error", code: "not_attached", sessionId: "s1" },
    ]);
    assert.deepEqual(bridge.writes, []);
    assert.deepEqual(bridge.resizes, []);

    client.say({ t: "attach", sessionId: "s1" });
    client.say({ t: "input", sessionId: "s1", data: "ls\r" });
    client.say({ t: "resize", sessionId: "s1", cols: 100, rows: 30 });
    assert.deepEqual(
      (await client.sync()).map((m) => m.t),
      ["snapshot"],
    );
    assert.deepEqual(bridge.writes, [["s1", "ls\r"]]);
    assert.deepEqual(bridge.resizes, [["s1", 100, 30]]);
  });

  it("rejects stale input and accepts fresh input", async () => {
    const serverClock = { now: 5_000_000 };
    await boot({ now: () => serverClock.now, tuning: { beatIntervalMs: 60_000 } });
    bridge.append("s1", "");
    const client = await connect(await issue());
    client.say({ t: "attach", sessionId: "s1" });
    await client.sync();

    // Typed with everything on screen: fine however long ago the last frame was.
    serverClock.now += 60_000;
    client.say({ t: "input", sessionId: "s1", data: "a" });
    assert.deepEqual(await client.sync(), []);
    assert.deepEqual(bridge.writes, [["s1", "a"]]);

    // The terminal now asks a question the phone has not seen when it "types".
    const before = client.seen;
    bridge.output("s1", "Delete everything? [y/N] ");
    assert.deepEqual(
      (await client.sync()).map((m) => m.t),
      ["data"],
    );

    // Within the limit the keystroke still lands...
    serverClock.now += E2EE_STALE_ACK_MS;
    client.say({ t: "input", sessionId: "s1", data: "b", ack: before });
    assert.deepEqual(await client.sync(), []);
    assert.deepEqual(bridge.writes.at(-1), ["s1", "b"]);

    // ...and one that was held back past it does not.
    serverClock.now += 1;
    client.say({ t: "input", sessionId: "s1", data: "y\r", ack: before });
    client.say({ t: "resize", sessionId: "s1", cols: 100, rows: 30, ack: before });
    assert.deepEqual(await client.sync(), [
      { t: "error", code: "stale", sessionId: "s1" },
      { t: "error", code: "stale", sessionId: "s1" },
    ]);
    assert.equal(bridge.writes.length, 2);
    assert.deepEqual(bridge.resizes, []);
    assert.equal(client.closeCode, null, "a stale message is dropped, not fatal");

    // The same phone, caught up, is heard again.
    client.say({ t: "input", sessionId: "s1", data: "n\r" });
    assert.deepEqual(await client.sync(), []);
    assert.deepEqual(bridge.writes.at(-1), ["s1", "n\r"]);
  });

  it("forwards exit, meta and the terminal list", async () => {
    await boot();
    bridge.append("s1", "");
    const client = await connect(await issue());
    client.say({ t: "attach", sessionId: "s1" });
    await client.sync();

    bridge.emit({
      kind: "meta",
      sessionId: "s1",
      alive: false,
      cols: 80,
      rows: 24,
      exitCode: 2,
      commandRunning: null,
    });
    bridge.emit({ kind: "exit", sessionId: "s1", exitCode: 2 });
    bridge.append("s2", "");
    bridge.emit({ kind: "terminals" });
    const seen = await client.sync();
    assert.deepEqual(
      seen.map((m) => m.t),
      ["meta", "exit", "terminals"],
    );
    assert.ok(seen[2].t === "terminals");
    assert.equal(seen[2].terminals.length, 2);
  });

  // ── WebSocket: liveness, sign-out, caps ─────────────────────────────────

  it("keeps a socket that answers beats and counts the device as seen", async () => {
    await boot({ tuning: { beatIntervalMs: 15, beatTimeoutMs: 90 } });
    const phone = await issue();
    const client = await connect(phone);
    clock.now += 120_000;
    await sleep(300);
    assert.ok(client.beats >= 5, `got ${client.beats} beats`);
    assert.deepEqual(await client.sync(), []);
    assert.equal(lastSeen(phone.id), clock.now);
  });

  it("closes a socket that stops answering beats", async () => {
    await boot({ tuning: { beatIntervalMs: 15, beatTimeoutMs: 90 } });
    const phone = await issue();
    const healthy = await connect(phone);
    const dead = await connect(phone);
    // Still there at the WebSocket level (the library answers pings), but the
    // encrypted beats go unanswered.
    dead.answerBeats = false;
    assert.equal(await dead.closed, REMOTE_CLOSE_BEAT);
    assert.ok(dead.beats >= 2);
    assert.deepEqual(await healthy.sync(), []);
    assert.deepEqual(server.connectedDeviceIds(), [phone.id]);
  });

  it("dropDevice closes a held device's sockets without revoking it", async () => {
    const held = new Set<string>();
    await boot({ isHeld: (id) => held.has(id) });
    const a = await issue("A");
    const b = await issue("B");
    const a1 = await connect(a);
    const b1 = await connect(b);
    const a2 = await open(a.token);
    await a2.handshake(a);

    const framesBefore = a1.raw.length;
    held.add(a.id);
    server.dropDevice(a.id);
    assert.deepEqual(server.connectedDeviceIds(), [b.id]);
    // No `revoked`: the phone keeps its keys, and the desktop keeps the device.
    assert.equal(await a1.closed, REMOTE_CLOSE_POLICY);
    assert.equal(a1.raw.length, framesBefore, "nothing is sent, least of all `revoked`");
    assert.equal(await a2.closed, REMOTE_CLOSE_POLICY);
    assert.notEqual(auth.authenticate(a.token), null);

    // The phone retries on its own; the hold is what keeps it out.
    assert.equal(await refusal(dial({ token: a.token })), 403);
    assert.deepEqual(await b1.sync(), []);

    held.delete(a.id);
    await connect(a);
    assert.deepEqual(server.connectedDeviceIds().sort(), [a.id, b.id].sort());
  });

  it("disconnectDevice closes only that device's sockets", async () => {
    await boot();
    const a = await issue("A");
    const b = await issue("B");
    const a1 = await connect(a);
    const a2 = await connect(a);
    const b1 = await connect(b);
    // One of A's sockets is still in the handshake.
    const a3 = await open(a.token);
    await a3.handshake(a);
    assert.deepEqual(server.connectedDeviceIds().sort(), [a.id, b.id].sort());

    server.disconnectDevice(a.id);
    assert.deepEqual(server.connectedDeviceIds(), [b.id]);
    for (const c of [a1, a2]) {
      // Encrypted: the phone deletes its keys on this message and no other.
      assert.deepEqual(await c.next(), { t: "error", code: "revoked" });
      assert.equal(await c.closed, REMOTE_CLOSE_REVOKED);
    }
    assert.equal(await a3.closed, REMOTE_CLOSE_REVOKED);
    assert.equal(a3.raw.length, 1, "an unconfirmed socket is told nothing");
    assert.deepEqual(await b1.sync(), []);
  });

  it("signs a device out on an encrypted request", async () => {
    await boot();
    const a = await issue("A");
    const b = await issue("B");
    const asking = await connect(a);
    const sibling = await connect(a);
    const other = await connect(b);

    asking.say({ t: "signout" });
    for (const c of [asking, sibling]) {
      assert.deepEqual(await c.next(), { t: "error", code: "revoked" });
      assert.equal(await c.closed, REMOTE_CLOSE_REVOKED);
    }
    assert.equal(auth.authenticate(a.token), null);
    assert.deepEqual(
      saved.map((d) => d.id),
      [b.id],
    );
    assert.deepEqual(server.connectedDeviceIds(), [b.id]);
    assert.equal(
      (await http("GET", "/api/session", { headers: { Cookie: cookieFor(a.token) } })).status,
      401,
    );
    assert.equal(await refusal(dial({ token: a.token })), 401);
    assert.deepEqual(await other.sync(), []);
  });

  it("does not sign out on a stale request", async () => {
    const serverClock = { now: 5_000_000 };
    await boot({ now: () => serverClock.now, tuning: { beatIntervalMs: 60_000 } });
    bridge.append("s1", "");
    const phone = await issue();
    const client = await connect(phone);
    client.say({ t: "attach", sessionId: "s1" });
    await client.sync();
    const before = client.seen;
    bridge.output("s1", "x");
    await client.sync();
    serverClock.now += E2EE_STALE_ACK_MS + 1;
    client.say({ t: "signout", ack: before });
    assert.deepEqual(await client.sync(), [{ t: "error", code: "stale" }]);
    assert.equal(auth.authenticate(phone.token)?.id, phone.id);
  });

  it("cuts the sockets of a device that idled out", async () => {
    await boot({ tuning: { beatIntervalMs: 60_000 } });
    const phone = await issue("Lan phone", true);
    const client = await connect(phone);
    clock.now += E2EE_INSECURE_SESSION_IDLE_MS + 1;
    assert.deepEqual(auth.listDevices(), []);
    assert.deepEqual(await client.next(), { t: "error", code: "revoked" });
    assert.equal(await client.closed, REMOTE_CLOSE_REVOKED);
  });

  it("drops a device's oldest socket past the per-device cap", async () => {
    await boot({ tuning: { maxSocketsPerDevice: 2 } });
    const phone = await issue();
    const first = await connect(phone);
    const second = await connect(phone);
    const third = await connect(phone);
    await first.closed;
    assert.deepEqual(await second.sync(), []);
    assert.deepEqual(await third.sync(), []);
    assert.deepEqual(server.connectedDeviceIds(), [phone.id]);
  });

  it("refuses sockets past the total cap", async () => {
    await boot({ tuning: { maxSockets: 1 } });
    const first = await connect(await issue());
    const other = await issue("Other");
    const late = await open(other.token);
    await late.handshake(other);
    late.say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    assert.equal(await late.closed, REMOTE_CLOSE_FULL);
    assert.deepEqual(late.messages, []);
    assert.deepEqual(await first.sync(), []);
    assert.equal(server.connectedDeviceIds().length, 1);
  });

  it("stop resolves with sockets and keep-alive connections open", async () => {
    await boot();
    const phone = await issue();
    const client = await connect(phone);
    const pending = await open(phone.token);
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    await res.text();

    await Promise.race([
      server.stop(),
      sleep(3_000).then(() => {
        throw new Error("stop() did not resolve");
      }),
    ]);
    await client.closed;
    await pending.closed;
    assert.equal(bridge.listeners.size, 0);
    await noneConnected();
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
    await server.stop();
  });
});
