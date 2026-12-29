import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import {
  REMOTE_COOKIE_NAME,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_SESSION_IDLE_MS,
  type RemotePtyBridge,
  type RemotePtyEvent,
  type RemoteServerMessage,
  type RemoteTerminalState,
} from "../../shared/remote-protocol.js";
import {
  createRemoteServer,
  hostnameOfHostHeader,
  hostnameOfOrigin,
  parseCookieHeader,
  type RemoteServer,
  type RemoteServerAuth,
  type RemoteServerOptions,
} from "./remote-server.js";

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

class FakeAuth implements RemoteServerAuth {
  code: string | null = "good-code";
  rateLimited = false;
  readonly tokens = new Map<string, { id: string; name: string }>();
  readonly redeemed: Array<{ deviceName?: string; userAgent: string }> = [];
  private next = 1;

  /** Pair a device directly, bypassing HTTP. */
  issue(name = "Phone"): { token: string; id: string } {
    const id = `dev${this.next++}`;
    const token = `tok+${id}/=`;
    this.tokens.set(token, { id, name });
    return { token, id };
  }
  redeemPairingCode(code: string, info: { deviceName?: string; userAgent: string }) {
    if (this.rateLimited) return { ok: false as const, error: "rate_limited" as const };
    if (code !== this.code) return { ok: false as const, error: "invalid_code" as const };
    this.code = null;
    this.redeemed.push(info);
    const { token, id } = this.issue(info.deviceName ?? "Unnamed");
    return { ok: true as const, token, device: { id, name: info.deviceName ?? "Unnamed" } };
  }
  authenticate(token: string) {
    return this.tokens.get(token) ?? null;
  }
  revoke(deviceId: string): boolean {
    for (const [token, device] of this.tokens) {
      if (device.id === deviceId) {
        this.tokens.delete(token);
        return true;
      }
    }
    return false;
  }
}

interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A client for one WebSocket that lets a test await messages in order. */
class Client {
  readonly messages: RemoteServerMessage[] = [];
  closeCode: number | null = null;
  private cursor = 0;
  private waiters: Array<() => void> = [];
  readonly closed: Promise<number>;
  readonly opened: Promise<void>;

  constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => {
      this.messages.push(JSON.parse(data.toString()) as RemoteServerMessage);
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
  say(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  async next(): Promise<RemoteServerMessage> {
    const deadline = Date.now() + 3_000;
    while (this.cursor >= this.messages.length) {
      if (this.closeCode !== null)
        throw new Error(`socket closed (${this.closeCode}) while waiting`);
      if (Date.now() > deadline) throw new Error("timed out waiting for a message");
      await Promise.race([new Promise<void>((r) => this.waiters.push(r)), sleep(100)]);
    }
    return this.messages[this.cursor++];
  }
  async hello(): Promise<void> {
    this.say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    assert.equal((await this.next()).t, "welcome");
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
  let auth: FakeAuth;
  let server: RemoteServer;
  let port: number;
  let changes: number;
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
    auth = new FakeAuth();
    changes = 0;
    server = createRemoteServer({
      bridge,
      auth,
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

  function pair(
    body: unknown,
    headers: Record<string, string> = {},
    host?: string,
  ): Promise<HttpResult> {
    return http("POST", "/api/pair", {
      host,
      headers: { "Content-Type": "application/json", Origin: PUBLIC_ORIGIN, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  function cookieFor(token: string): string {
    return `${REMOTE_COOKIE_NAME}=${encodeURIComponent(token)}`;
  }

  function dial(
    opts: { token?: string; origin?: string | null; host?: string; path?: string } = {},
  ): WebSocket {
    const headers: Record<string, string> = { Host: opts.host ?? PUBLIC_HOST };
    if (opts.token) headers.Cookie = cookieFor(opts.token);
    if (opts.origin !== null) headers.Origin = opts.origin ?? PUBLIC_ORIGIN;
    return new WebSocket(`ws://127.0.0.1:${port}${opts.path ?? "/ws"}`, { headers });
  }

  async function connect(token: string): Promise<Client> {
    const client = new Client(dial({ token }));
    clients.push(client);
    await client.opened;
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
    assert.equal((await http("GET", "/", { host: "evil.example" })).status, 421);
    assert.equal((await http("GET", "/api/session", { host: "evil.example" })).status, 421);
    assert.equal((await pair({ code: "good-code" }, {}, "evil.example")).status, 421);
    assert.equal(auth.code, "good-code");
    for (const host of [
      PUBLIC_HOST,
      `${PUBLIC_HOST}:443`,
      `localhost:${port}`,
      `127.0.0.1:${port}`,
    ]) {
      assert.equal((await http("GET", "/", { host })).status, 200, host);
    }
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

  it("pairs and sets the session cookie", async () => {
    await boot();
    const res = await pair(
      { code: "good-code", deviceName: "  Pixel  " },
      { "User-Agent": "TestBrowser/1", "Content-Type": "application/json; charset=utf-8" },
    );
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, deviceName: "Pixel" });
    assert.deepEqual(auth.redeemed, [{ deviceName: "Pixel", userAgent: "TestBrowser/1" }]);
    assert.equal(res.headers["cache-control"], "no-store");

    const [token] = [...auth.tokens.keys()];
    const setCookie = res.headers["set-cookie"];
    assert.equal(setCookie?.length, 1);
    const attrs = setCookie![0].split("; ");
    assert.equal(attrs[0], `${REMOTE_COOKIE_NAME}=${encodeURIComponent(token)}`);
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

    // The cookie value round-trips through the server's own parser.
    const session = await http("GET", "/api/session", { headers: { Cookie: attrs[0] } });
    assert.equal(session.status, 200);
    assert.deepEqual(JSON.parse(session.body), { ok: true, deviceName: "Pixel" });
  });

  it("leaves Secure off on localhost only", async () => {
    await boot();
    const res = await pair(
      { code: "good-code" },
      { Origin: `http://localhost:${port}` },
      `localhost:${port}`,
    );
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.headers["set-cookie"]![0], /Secure/);
    assert.match(res.headers["set-cookie"]![0], /HttpOnly; SameSite=Strict; Path=\//);
  });

  it("serves a local network address over plain HTTP only when allowed", async () => {
    const lanHost = "192.168.1.20";
    const lanPair = () =>
      http("POST", "/api/pair", {
        host: `${lanHost}:${port}`,
        headers: { "Content-Type": "application/json", Origin: `http://${lanHost}:${port}` },
        body: JSON.stringify({ code: "good-code" }),
      });

    await boot();
    assert.equal((await http("GET", "/", { host: `${lanHost}:${port}` })).status, 421);
    assert.equal((await lanPair()).status, 421);
    await server.stop();

    await boot({ lanHosts: () => [lanHost] });
    const paired = await lanPair();
    assert.equal(paired.status, 200);
    const cookie = String(paired.headers["set-cookie"]);
    assert.match(cookie, /HttpOnly/);
    assert.doesNotMatch(cookie, /Secure/);
    // The public name still has to be HTTPS.
    const plainPublic = await http("POST", "/api/pair", {
      headers: {
        "Content-Type": "application/json",
        Origin: PUBLIC_ORIGIN.replace("https:", "http:"),
      },
      body: JSON.stringify({ code: "good-code" }),
    });
    assert.equal(plainPublic.status, 403);
  });

  it("refuses to pair without an allowed Origin", async () => {
    await boot();
    const noOrigin = await http("POST", "/api/pair", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "good-code" }),
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(
      (await pair({ code: "good-code" }, { Origin: "https://evil.example" })).status,
      403,
    );
    assert.equal((await pair({ code: "good-code" }, { Origin: "null" })).status, 403);
    assert.equal(auth.code, "good-code", "the code was not spent");
    assert.equal(noOrigin.headers["set-cookie"], undefined);
  });

  it("maps pairing failures to status codes", async () => {
    await boot();
    const wrong = await pair({ code: "nope" });
    assert.equal(wrong.status, 403);
    assert.deepEqual(JSON.parse(wrong.body), { ok: false, error: "invalid_code" });

    for (const body of [
      "{",
      "[]",
      "{}",
      JSON.stringify({ code: 5 }),
      JSON.stringify({ code: "good-code", deviceName: 1 }),
    ]) {
      const res = await pair(body);
      assert.equal(res.status, 400, body);
      assert.deepEqual(JSON.parse(res.body), { ok: false, error: "bad_request" });
    }
    assert.equal((await pair({ code: "good-code" }, { "Content-Type": "text/plain" })).status, 400);
    assert.equal((await pair({ code: "good-code", pad: "x".repeat(5000) })).status, 400);
    assert.equal(auth.code, "good-code");
    assert.equal((await http("GET", "/api/pair")).status, 405);

    auth.rateLimited = true;
    const limited = await pair({ code: "good-code" });
    assert.equal(limited.status, 429);
    assert.deepEqual(JSON.parse(limited.body), { ok: false, error: "rate_limited" });
  });

  it("reports the session and slides the cookie", async () => {
    await boot();
    const none = await http("GET", "/api/session");
    assert.equal(none.status, 401);
    assert.deepEqual(JSON.parse(none.body), { ok: false });
    assert.equal(
      (await http("GET", "/api/session", { headers: { Cookie: cookieFor("bogus") } })).status,
      401,
    );

    const { token } = auth.issue("Tablet");
    const res = await http("GET", "/api/session", {
      headers: { Cookie: `other=1; ${cookieFor(token)}` },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, deviceName: "Tablet" });
    assert.match(
      res.headers["set-cookie"]![0],
      new RegExp(`Max-Age=${REMOTE_SESSION_IDLE_MS / 1000}`),
    );
    assert.match(res.headers["set-cookie"]![0], /Secure/);
  });

  it("signs a device out and cuts its sockets", async () => {
    await boot();
    const { token, id } = auth.issue();
    const client = await connect(token);
    await client.hello();

    const noOrigin = await http("DELETE", "/api/session", {
      headers: { Cookie: cookieFor(token) },
    });
    assert.equal(noOrigin.status, 403);
    assert.ok(auth.authenticate(token));

    const res = await http("DELETE", "/api/session", {
      headers: { Cookie: cookieFor(token), Origin: PUBLIC_ORIGIN },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers["set-cookie"]![0], new RegExp(`^${REMOTE_COOKIE_NAME}=; .*Max-Age=0`));
    assert.equal(auth.authenticate(token), null);
    assert.deepEqual(server.connectedDeviceIds().includes(id), false);
    assert.deepEqual(await client.next(), { t: "error", code: "revoked" });
    await client.closed;
    assert.equal(
      (await http("GET", "/api/session", { headers: { Cookie: cookieFor(token) } })).status,
      401,
    );
  });

  // ── WebSocket ───────────────────────────────────────────────────────────

  it("refuses upgrades that fail a check", async () => {
    await boot();
    const { token } = auth.issue();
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
    assert.deepEqual(server.connectedDeviceIds(), []);
    assert.equal(changes, 0);
  });

  it("welcomes after hello and tracks the connection", async () => {
    await boot();
    bridge.append("s1", "");
    const { token, id } = auth.issue("Pixel");
    const client = await connect(token);
    assert.deepEqual(server.connectedDeviceIds(), [id]);
    assert.equal(changes, 1);

    client.say({ t: "hello", v: REMOTE_PROTOCOL_VERSION });
    const welcome = await client.next();
    assert.ok(welcome.t === "welcome");
    assert.equal(welcome.deviceName, "Pixel");
    assert.deepEqual(
      welcome.terminals.map((t) => t.sessionId),
      ["s1"],
    );

    client.ws.close();
    await client.closed;
    await sleep(20);
    assert.deepEqual(server.connectedDeviceIds(), []);
    assert.equal(changes, 2);
    assert.equal(bridge.listeners.size, 1, "one subscription however many sockets come and go");
  });

  it("closes on a wrong protocol version", async () => {
    await boot();
    const client = await connect(auth.issue().token);
    client.say({ t: "hello", v: 99 });
    assert.deepEqual(await client.next(), { t: "error", code: "unsupported_version" });
    assert.equal(await client.closed, 1008);
  });

  it("closes a socket that never says hello", async () => {
    await boot({ tuning: { helloTimeoutMs: 50 } });
    const client = await connect(auth.issue().token);
    assert.equal(await client.closed, 1008);
  });

  it("closes after three invalid frames, binary included", async () => {
    await boot();
    const client = await connect(auth.issue().token);
    await client.hello();
    client.ws.send("garbage");
    client.ws.send(Buffer.from(JSON.stringify({ t: "ping", id: 1 })), { binary: true });
    client.say({ t: "resize", sessionId: "s1", cols: 1, rows: 1 });
    for (let i = 0; i < 3; i++)
      assert.deepEqual(await client.next(), { t: "error", code: "bad_message" });
    assert.equal(await client.closed, 1008);
  });

  it("attaches with a snapshot and then gap-free live data", async () => {
    await boot();
    bridge.append("s1", "history ");
    const client = await connect(auth.issue().token);
    await client.hello();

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
  });

  it("passes input and resize to the bridge only when attached", async () => {
    await boot();
    bridge.append("s1", "");
    const client = await connect(auth.issue().token);
    await client.hello();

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

  it("forwards exit, meta and the terminal list", async () => {
    await boot();
    bridge.append("s1", "");
    const client = await connect(auth.issue().token);
    await client.hello();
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

  it("disconnectDevice closes only that device's sockets", async () => {
    await boot();
    const a = auth.issue("A");
    const b = auth.issue("B");
    const a1 = await connect(a.token);
    const a2 = await connect(a.token);
    const b1 = await connect(b.token);
    await Promise.all([a1.hello(), a2.hello(), b1.hello()]);
    assert.deepEqual(server.connectedDeviceIds().sort(), [a.id, b.id].sort());

    server.disconnectDevice(a.id);
    assert.deepEqual(server.connectedDeviceIds(), [b.id]);
    for (const c of [a1, a2]) {
      assert.deepEqual(await c.next(), { t: "error", code: "revoked" });
      assert.equal(await c.closed, 4001);
    }
    assert.deepEqual(await b1.sync(), []);
  });

  it("drops a device's oldest socket past the per-device cap", async () => {
    await boot({ tuning: { maxSocketsPerDevice: 2 } });
    const { token, id } = auth.issue();
    const first = await connect(token);
    const second = await connect(token);
    const third = await connect(token);
    await first.closed;
    await Promise.all([second.hello(), third.hello()]);
    assert.deepEqual(server.connectedDeviceIds(), [id]);
  });

  it("refuses sockets past the total cap", async () => {
    await boot({ tuning: { maxSockets: 1 } });
    await connect(auth.issue().token);
    assert.equal(await refusal(dial({ token: auth.issue().token })), 503);
  });

  it("terminates a socket that stops answering pings", async () => {
    await boot({ tuning: { heartbeatMs: 40 } });
    const { token } = auth.issue();
    const healthy = await connect(token);
    const dead = new Client(dial({ token }));
    clients.push(dead);
    await dead.opened;
    // Swallow pings without answering them.
    dead.ws.pong = () => {};
    await dead.closed;
    await healthy.hello();
    assert.equal(server.connectedDeviceIds().length, 1);
  });

  it("stop resolves with sockets and keep-alive connections open", async () => {
    await boot();
    const client = await connect(auth.issue().token);
    await client.hello();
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
    assert.equal(bridge.listeners.size, 0);
    assert.deepEqual(server.connectedDeviceIds(), []);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
    await server.stop();
  });
});
