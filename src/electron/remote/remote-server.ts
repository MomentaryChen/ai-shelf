/**
 * HTTP + WebSocket server for remote access. It listens on 127.0.0.1 only and
 * is published by `tailscale serve`, so every request arrives as plain HTTP
 * from loopback with the public hostname in `Host`. The protocol logic lives
 * in remote-hub.ts; this file is transport, auth gating and static files.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import type { Socket } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import type { Duplex } from "node:stream";
import WebSocket, { WebSocketServer } from "ws";
import {
  REMOTE_COOKIE_NAME,
  REMOTE_MAX_CLIENT_FRAME_BYTES,
  REMOTE_PAIR_PATH,
  REMOTE_SESSION_IDLE_MS,
  REMOTE_SESSION_PATH,
  REMOTE_WS_PATH,
  type RemotePairError,
  type RemotePairResponse,
  type RemotePtyBridge,
  type RemoteSessionResponse,
} from "../../shared/remote-protocol.js";
import {
  REMOTE_CLOSE_POLICY,
  RemoteHub,
  type RemoteHubConnection,
  type RemoteHubLimits,
} from "./remote-hub.js";

/** What the server needs from pairing/auth (implemented in remote-pairing.ts). */
export interface RemoteServerAuth {
  redeemPairingCode(
    code: string,
    info: { deviceName?: string; userAgent: string },
  ):
    | { ok: true; token: string; device: { id: string; name: string } }
    | { ok: false; error: RemotePairError };
  /** Null for unknown, revoked or expired tokens. */
  authenticate(token: string): { id: string; name: string } | null;
  revoke(deviceId: string): boolean;
  /** The device still has a live socket. */
  touch?(deviceId: string): void;
}

/** Timing and caps; the defaults are what production uses, tests shrink them. */
export interface RemoteServerTuning extends RemoteHubLimits {
  helloTimeoutMs: number;
  heartbeatMs: number;
  /** How often stalled sockets are checked for having drained. */
  drainPollMs: number;
  maxSocketsPerDevice: number;
  maxSockets: number;
}

export interface RemoteServerOptions {
  bridge: RemotePtyBridge;
  auth: RemoteServerAuth;
  /** Directory of the built phone bundle (index.html + assets). */
  staticRoot: string;
  /** 0 picks a free port (tests). */
  port: number;
  /** Hostnames (no scheme/port) allowed in Host and Origin besides localhost/127.0.0.1. Called per request. */
  allowedHosts: () => string[];
  /**
   * Direct access from the local network, without TLS. When set, the server
   * listens on every interface and these addresses (this machine's own) may be
   * used over plain HTTP, with a cookie that is not marked Secure.
   */
  lanHosts?: () => string[];
  /** Fired when a device's socket opens or closes. */
  onConnectionsChanged?: () => void;
  tuning?: Partial<RemoteServerTuning>;
}

export interface RemoteServer {
  /** Listens on 127.0.0.1, or on every interface when `lanHosts` is set. */
  start(): Promise<{ port: number }>;
  /** Closes every socket and keep-alive connection, then resolves. */
  stop(): Promise<void>;
  connectedDeviceIds(): string[];
  /** Send `error: revoked`, then close every socket of that device. */
  disconnectDevice(deviceId: string): void;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".map": "application/json",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self' data:; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const MAX_PAIR_BODY_BYTES = 4 * 1024;
const MAX_CODE_CHARS = 256;
const MAX_DEVICE_NAME_CHARS = 80;
/** A closing socket gets this long to finish the close handshake. */
const CLOSE_GRACE_MS = 2_000;
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

const PAIR_ERROR_STATUS: Record<RemotePairError, number> = {
  bad_request: 400,
  invalid_code: 403,
  disabled: 403,
  rate_limited: 429,
};

/** Hostname of a `Host` header value, lower-cased, without port. Null when malformed. */
export function hostnameOfHostHeader(value: string | undefined): string | null {
  if (!value || /[\s/@?#\\]/.test(value)) return null;
  try {
    return normalizeHostname(new URL(`http://${value}`).hostname);
  } catch {
    return null;
  }
}

/** Hostname of an `Origin` header value. Null when missing, opaque or malformed. */
export function hostnameOfOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return normalizeHostname(url.hostname);
  } catch {
    return null;
  }
}

function normalizeHostname(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host || null;
}

export function parseCookieHeader(header: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"'))
      value = value.slice(1, -1);
    if (!name || out.has(name)) continue;
    try {
      out.set(name, decodeURIComponent(value));
    } catch {
      // A value we could not have issued; skip it.
    }
  }
  return out;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

interface LiveSocket {
  ws: WebSocket;
  conn: RemoteHubConnection;
  deviceId: string;
  alive: boolean;
}

export function createRemoteServer(options: RemoteServerOptions): RemoteServer {
  const { bridge, auth } = options;
  const tuning = {
    helloTimeoutMs: 10_000,
    heartbeatMs: 30_000,
    drainPollMs: 250,
    maxSocketsPerDevice: 4,
    maxSockets: 16,
    ...options.tuning,
  };
  const root = normalize(options.staticRoot);
  const rootPrefix = root.endsWith(sep) ? root : root + sep;

  const hub = new RemoteHub(bridge, options.tuning);
  const live = new Set<LiveSocket>();
  const rawSockets = new Set<Socket>();
  let server: Server | null = null;
  let wss: WebSocketServer | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let drainPoll: ReturnType<typeof setInterval> | null = null;

  // ── Request gating ────────────────────────────────────────────────────────

  /** Reached without TLS: loopback always, this machine's LAN addresses when allowed. */
  function isPlainHttpHost(hostname: string): boolean {
    if (LOCAL_HOSTS.has(hostname)) return true;
    return options.lanHosts?.().includes(hostname) ?? false;
  }

  function isAllowedHostname(hostname: string | null): hostname is string {
    if (!hostname) return false;
    if (isPlainHttpHost(hostname)) return true;
    return options.allowedHosts().some((h) => normalizeHostname(h.trim()) === hostname);
  }

  function hostOf(req: IncomingMessage): string | null {
    const host = hostnameOfHostHeader(req.headers.host);
    return isAllowedHostname(host) ? host : null;
  }

  /**
   * The page must come from the very origin it is calling. Hostname alone is
   * not enough: cookies ignore the port, so any other site served from the same
   * machine name (another `tailscale serve` port, a dev server on localhost)
   * would otherwise ride a paired browser's session.
   */
  function hasAllowedOrigin(req: IncomingMessage): boolean {
    const origin = headerValue(req.headers.origin);
    const hostHeader = req.headers.host;
    if (!origin || !hostHeader || /[\s/@?#\\]/.test(hostHeader)) return false;
    let from: URL;
    let to: URL;
    try {
      from = new URL(origin);
      // Same scheme on both sides, so a default port is dropped from both or neither.
      to = new URL(`${from.protocol}//${hostHeader}`);
    } catch {
      return false;
    }
    const hostname = normalizeHostname(from.hostname);
    if (!isAllowedHostname(hostname)) return false;
    if (from.protocol !== "https:" && !(from.protocol === "http:" && isPlainHttpHost(hostname))) {
      return false;
    }
    return hostname === normalizeHostname(to.hostname) && from.port === to.port;
  }

  function tokenOf(req: IncomingMessage): string | null {
    return parseCookieHeader(req.headers.cookie).get(REMOTE_COOKIE_NAME) || null;
  }

  function deviceOf(req: IncomingMessage): { id: string; name: string } | null {
    const token = tokenOf(req);
    return token ? auth.authenticate(token) : null;
  }

  function cookie(value: string, maxAgeSeconds: number, host: string): string {
    // tailscale serve terminates TLS, so only a direct loopback visit is plain HTTP.
    const secure = isPlainHttpHost(host) ? "" : "; Secure";
    return `${REMOTE_COOKIE_NAME}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${String(maxAgeSeconds)}${secure}`;
  }

  // ── Responses ─────────────────────────────────────────────────────────────

  function respond(
    res: ServerResponse,
    status: number,
    headers: Record<string, string>,
    body?: string | Buffer,
  ): void {
    res.writeHead(status, {
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Cache-Control": "no-store",
      ...headers,
    });
    res.end(body);
  }

  function text(
    res: ServerResponse,
    status: number,
    message: string,
    extra: Record<string, string> = {},
  ): void {
    respond(res, status, { "Content-Type": "text/plain; charset=utf-8", ...extra }, message);
  }

  function json(
    res: ServerResponse,
    status: number,
    body: unknown,
    extra: Record<string, string> = {},
  ): void {
    respond(res, status, { "Content-Type": "application/json", ...extra }, JSON.stringify(body));
  }

  // ── HTTP ──────────────────────────────────────────────────────────────────

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = hostOf(req);
    if (!host) {
      text(res, 421, "Misdirected request");
      return;
    }

    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      text(res, 400, "Bad request");
      return;
    }

    if (pathname === REMOTE_PAIR_PATH) {
      await handlePair(req, res, host);
    } else if (pathname === REMOTE_SESSION_PATH) {
      handleSession(req, res, host);
    } else if (pathname === REMOTE_WS_PATH) {
      text(res, 426, "Upgrade required", { Upgrade: "websocket" });
    } else if (pathname.startsWith("/api/")) {
      text(res, 404, "Not found");
    } else {
      await handleStatic(req, res, pathname);
    }
  }

  function pairError(res: ServerResponse, error: RemotePairError): void {
    const body: RemotePairResponse = { ok: false, error };
    json(res, PAIR_ERROR_STATUS[error], body);
  }

  async function handlePair(
    req: IncomingMessage,
    res: ServerResponse,
    host: string,
  ): Promise<void> {
    if (req.method !== "POST") {
      text(res, 405, "Method not allowed", { Allow: "POST" });
      return;
    }
    if (!hasAllowedOrigin(req)) {
      text(res, 403, "Forbidden");
      return;
    }
    const contentType = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (contentType !== "application/json") {
      pairError(res, "bad_request");
      return;
    }

    const raw = await readBody(req, MAX_PAIR_BODY_BYTES);
    let parsed: unknown = null;
    if (raw !== null) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    const body =
      typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
    const code = body?.code;
    const rawName = body?.deviceName;
    if (
      typeof code !== "string" ||
      code.length === 0 ||
      code.length > MAX_CODE_CHARS ||
      (rawName !== undefined && typeof rawName !== "string")
    ) {
      // An oversized body may still be in flight; do not reuse the connection.
      if (raw === null) res.setHeader("Connection", "close");
      pairError(res, "bad_request");
      return;
    }
    const deviceName = rawName?.trim().slice(0, MAX_DEVICE_NAME_CHARS) || undefined;

    const result = auth.redeemPairingCode(code, {
      deviceName,
      userAgent: (req.headers["user-agent"] ?? "").slice(0, 400),
    });
    if (!result.ok) {
      pairError(res, result.error);
      return;
    }
    const ok: RemotePairResponse = { ok: true, deviceName: result.device.name };
    json(res, 200, ok, { "Set-Cookie": cookie(result.token, sessionMaxAge(), host) });
  }

  function handleSession(req: IncomingMessage, res: ServerResponse, host: string): void {
    const signedOut: RemoteSessionResponse = { ok: false };

    if (req.method === "GET" || req.method === "HEAD") {
      const token = tokenOf(req);
      const device = token ? auth.authenticate(token) : null;
      if (!token || !device) {
        json(res, 401, signedOut);
        return;
      }
      const body: RemoteSessionResponse = { ok: true, deviceName: device.name };
      // Sliding expiry: every visit pushes the cookie's lifetime out again.
      json(res, 200, body, { "Set-Cookie": cookie(token, sessionMaxAge(), host) });
      return;
    }

    if (req.method === "DELETE") {
      if (!hasAllowedOrigin(req)) {
        text(res, 403, "Forbidden");
        return;
      }
      const device = deviceOf(req);
      if (device) {
        auth.revoke(device.id);
        disconnectDevice(device.id);
      }
      json(res, device ? 200 : 401, signedOut, { "Set-Cookie": cookie("", 0, host) });
      return;
    }

    text(res, 405, "Method not allowed", { Allow: "GET, HEAD, DELETE" });
  }

  async function handleStatic(
    req: IncomingMessage,
    res: ServerResponse,
    rawPath: string,
  ): Promise<void> {
    if (req.method !== "GET" && req.method !== "HEAD") {
      text(res, 405, "Method not allowed", { Allow: "GET, HEAD" });
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(rawPath);
    } catch {
      text(res, 400, "Bad request");
      return;
    }
    if (pathname === "/") pathname = "/index.html";
    // NUL never names a file; ':' would reach drive letters and NTFS streams on Windows.
    if (pathname.includes("\0") || pathname.includes(":")) {
      text(res, 404, "Not found");
      return;
    }

    const filePath = normalize(join(root, pathname));
    const body = filePath.startsWith(rootPrefix) ? await readFileOrNull(filePath) : null;
    if (!body) {
      if (!(await isFile(join(root, "index.html")))) {
        text(res, 503, "The remote access web app has not been built.");
      } else {
        text(res, 404, "Not found");
      }
      return;
    }

    const ext = extname(filePath).toLowerCase();
    const headers: Record<string, string> = {
      "Content-Type": MIME[ext] ?? "application/octet-stream",
      "Content-Length": String(body.length),
    };
    if (ext === ".html") {
      headers["Content-Security-Policy"] = CSP;
    } else if (pathname.startsWith("/assets/")) {
      // Vite puts a content hash in these names.
      headers["Cache-Control"] = "public, max-age=31536000, immutable";
    }
    respond(res, 200, headers, req.method === "HEAD" ? undefined : body);
  }

  // ── WebSocket ─────────────────────────────────────────────────────────────

  function refuseUpgrade(socket: Duplex, status: number, reason: string): void {
    socket.end(
      `HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      () => {
        socket.destroy();
      },
    );
  }

  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => {});
    if (!wss) {
      socket.destroy();
      return;
    }
    if (!hostOf(req)) {
      refuseUpgrade(socket, 421, "Misdirected Request");
      return;
    }

    let pathname = "";
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      // Falls through to 404.
    }
    if (pathname !== REMOTE_WS_PATH) {
      refuseUpgrade(socket, 404, "Not Found");
      return;
    }
    if (!hasAllowedOrigin(req)) {
      refuseUpgrade(socket, 403, "Forbidden");
      return;
    }

    const device = deviceOf(req);
    if (!device) {
      refuseUpgrade(socket, 401, "Unauthorized");
      return;
    }

    const mine = [...live].filter((s) => s.deviceId === device.id);
    if (live.size >= tuning.maxSockets && mine.length < tuning.maxSocketsPerDevice) {
      refuseUpgrade(socket, 503, "Service Unavailable");
      return;
    }
    // A phone that changed networks leaves dead sockets behind until the
    // heartbeat notices; make room by dropping its oldest instead of refusing.
    for (const old of mine.slice(0, Math.max(0, mine.length - tuning.maxSocketsPerDevice + 1))) {
      forget(old);
      old.ws.terminate();
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      onSocket(ws, device);
    });
  }

  function onSocket(ws: WebSocket, device: { id: string; name: string }): void {
    const conn = hub.open(device, {
      send: (msg) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
      },
      bufferedAmount: () => ws.bufferedAmount,
      close: (code, reason) => {
        closeSocket(ws, code, reason);
      },
    });
    const entry: LiveSocket = { ws, conn, deviceId: device.id, alive: true };
    live.add(entry);

    const helloTimer = setTimeout(() => {
      if (!conn.ready) {
        conn.dispose();
        closeSocket(ws, REMOTE_CLOSE_POLICY, "hello timeout");
      }
    }, tuning.helloTimeoutMs);
    helloTimer.unref();

    ws.on("message", (data, isBinary) => {
      conn.handleFrame(isBinary ? null : rawDataToText(data));
    });
    ws.on("pong", () => {
      entry.alive = true;
      auth.touch?.(device.id);
    });
    // An oversized frame lands here; ws closes the socket itself (1009).
    ws.on("error", () => {});
    ws.on("close", () => {
      clearTimeout(helloTimer);
      forget(entry);
    });

    options.onConnectionsChanged?.();
  }

  /** Drop a socket from the books (once) and tell the owner. */
  function forget(entry: LiveSocket): void {
    entry.conn.dispose();
    if (live.delete(entry)) options.onConnectionsChanged?.();
  }

  function closeSocket(ws: WebSocket, code: number, reason: string): void {
    if (ws.readyState === WebSocket.CLOSED) return;
    ws.close(code, reason);
    // Do not wait on a peer that never answers the close frame.
    const timer = setTimeout(() => {
      ws.terminate();
    }, CLOSE_GRACE_MS);
    timer.unref();
    ws.once("close", () => {
      clearTimeout(timer);
    });
  }

  function disconnectDevice(deviceId: string): void {
    for (const entry of [...live]) {
      if (entry.deviceId !== deviceId) continue;
      // The connection stops handling frames at once; the socket follows.
      entry.conn.revoke();
      forget(entry);
    }
  }

  function beat(): void {
    for (const entry of [...live]) {
      if (!entry.alive) {
        forget(entry);
        entry.ws.terminate();
        continue;
      }
      entry.alive = false;
      if (entry.ws.readyState === WebSocket.OPEN) entry.ws.ping();
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  async function start(): Promise<{ port: number }> {
    if (server) throw new Error("Remote server already started");

    const httpServer = createServer((req, res) => {
      handleRequest(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else text(res, 500, "Internal error");
      });
    });
    httpServer.on("upgrade", handleUpgrade);
    httpServer.on("connection", (socket) => {
      rawSockets.add(socket);
      socket.once("close", () => rawSockets.delete(socket));
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        httpServer.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        httpServer.off("error", onError);
        resolve();
      };
      httpServer.once("error", onError);
      httpServer.once("listening", onListening);
      httpServer.listen(options.port, options.lanHosts ? "0.0.0.0" : "127.0.0.1");
    });

    const addr = httpServer.address();
    if (!addr || typeof addr === "string") {
      httpServer.close();
      throw new Error("Failed to start remote HTTP server");
    }

    server = httpServer;
    wss = new WebSocketServer({
      noServer: true,
      maxPayload: REMOTE_MAX_CLIENT_FRAME_BYTES,
      perMessageDeflate: false,
    });
    hub.start();
    heartbeat = setInterval(beat, tuning.heartbeatMs);
    heartbeat.unref();
    drainPoll = setInterval(() => {
      hub.poll();
    }, tuning.drainPollMs);
    drainPoll.unref();
    return { port: addr.port };
  }

  async function stop(): Promise<void> {
    const httpServer = server;
    if (!httpServer) return;
    server = null;

    if (heartbeat) clearInterval(heartbeat);
    if (drainPoll) clearInterval(drainPoll);
    heartbeat = null;
    drainPoll = null;
    hub.stop();

    const hadSockets = live.size > 0;
    for (const entry of [...live]) {
      live.delete(entry);
      entry.ws.terminate();
    }
    wss?.close();
    wss = null;

    const closed = new Promise<void>((resolve) =>
      httpServer.close(() => {
        resolve();
      }),
    );
    // Covers idle keep-alive connections, requests in flight and half-done upgrades.
    for (const socket of [...rawSockets]) socket.destroy();
    rawSockets.clear();
    await closed;
    if (hadSockets) options.onConnectionsChanged?.();
  }

  return {
    start,
    stop,
    connectedDeviceIds: () => [...new Set([...live].map((s) => s.deviceId))],
    disconnectDevice,
  };
}

function sessionMaxAge(): number {
  return Math.floor(REMOTE_SESSION_IDLE_MS / 1000);
}

/** The request body as UTF-8, or null when it is larger than `limit` bytes. */
function readBody(req: IncomingMessage, limit: number): Promise<string | null> {
  return new Promise((resolve) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      resolve(null);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (value: string | null) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    req.on("data", (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      finish(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", () => {
      finish(null);
    });
    req.on("close", () => {
      finish(null);
    });
  });
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function readFileOrNull(path: string): Promise<Buffer | null> {
  if (!(await isFile(path))) return null;
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

function rawDataToText(data: WebSocket.RawData): string {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}
