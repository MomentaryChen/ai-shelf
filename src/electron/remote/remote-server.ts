/**
 * HTTP + WebSocket server for remote access. It listens on 127.0.0.1 and is
 * published by `tailscale serve` or a tunnel, so those requests arrive as
 * plain HTTP from loopback with the public hostname in `Host`. With local
 * network access on it also listens on every interface; a request from any
 * other address came over the network without TLS, whatever its headers say.
 * The protocol logic lives
 * in remote-hub.ts and the encryption in remote-channel.ts; this file is
 * transport, gating, pairing endpoints and static files.
 *
 * The session cookie only gets a socket as far as the handshake (R6). Until
 * its first frame decrypts a socket is "pending": it is counted apart, never
 * pushes anything out, is sent nothing but `hs2`, and does not show the
 * device as connected or seen.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import type { Socket } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import type { Duplex } from "node:stream";
import WebSocket, { WebSocketServer } from "ws";
import {
  E2EE_BEAT_INTERVAL_MS,
  E2EE_HANDSHAKE_TIMEOUT_MS,
  E2EE_HS1_TIMEOUT_MS,
  E2EE_MAX_PENDING_SOCKETS_PER_DEVICE,
  E2EE_MAX_PENDING_SOCKETS_TOTAL,
  E2EE_PUBLIC_KEY_BYTES,
  base64UrlDecodeExact,
  base64UrlEncode,
  monotonicNow,
  type E2eeCrypto,
  type E2eeKeyPair,
} from "../../shared/remote-e2ee.js";
import {
  REMOTE_CLOSE_FULL,
  REMOTE_CLOSE_HANDSHAKE,
  REMOTE_CLOSE_POLICY,
  REMOTE_CLOSE_REVOKED,
  REMOTE_COOKIE_NAME,
  REMOTE_MAX_CLIENT_FRAME_BYTES,
  REMOTE_PAIR_POLL_PATH,
  REMOTE_PAIR_REVEAL_PATH,
  REMOTE_PAIR_START_PATH,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_SESSION_PATH,
  REMOTE_WS_PATH,
  parseRemotePairPollRequest,
  parseRemotePairRevealRequest,
  parseRemotePairStartRequest,
  type RemotePairError,
  type RemotePairFailure,
  type RemotePairPollRequest,
  type RemotePairPollResponse,
  type RemotePairRevealRequest,
  type RemotePairRevealResponse,
  type RemotePairStartRequest,
  type RemotePairStartResponse,
  type RemotePtyBridge,
  type RemoteSessionResponse,
} from "../../shared/remote-protocol.js";
import { nodeE2eeCrypto } from "./e2ee-node.js";
import { RemoteChannel } from "./remote-channel.js";
import { RemoteHub, type RemoteHubConnection, type RemoteHubLimits } from "./remote-hub.js";
import {
  remoteDeviceIdleMs,
  type RemotePairPollResult,
  type RemotePairRequestInfo,
  type RemotePairRevealResult,
  type RemotePairStartResult,
} from "./remote-pairing.js";

/** A paired device, as far as the server needs to know it. */
export interface RemoteServerDevice {
  id: string;
  name: string;
  /** `P_pub`, unpadded base64url. */
  devicePub: string;
  insecureContext: boolean;
}

/** What the server needs from pairing/auth (implemented in remote-pairing.ts). */
export interface RemoteServerAuth {
  pairStart(
    request: RemotePairStartRequest,
    info: RemotePairRequestInfo,
  ): Promise<RemotePairStartResult>;
  pairReveal(
    request: RemotePairRevealRequest,
    info: Pick<RemotePairRequestInfo, "insecureContext">,
  ): Promise<RemotePairRevealResult>;
  pairPoll(request: RemotePairPollRequest): Promise<RemotePairPollResult>;
  /** Null for unknown, revoked or expired tokens. Must not count as the device being seen. */
  authenticate(token: string): RemoteServerDevice | null;
  revoke(deviceId: string): boolean;
  /** A socket of the device proved it holds the device key. */
  touch?(deviceId: string): void;
}

/** Timing and caps; the defaults are what production uses, tests shrink them. */
export interface RemoteServerTuning extends RemoteHubLimits {
  /** From the upgrade until the phone's first frame has decrypted. */
  handshakeTimeoutMs: number;
  /** From the upgrade until `hs1` has arrived: a cookie alone holds a place no longer. */
  hs1TimeoutMs: number;
  /** How often every established socket is sent a `beat`. */
  beatIntervalMs: number;
  /** How often stalled sockets are checked for having drained. */
  drainPollMs: number;
  /** Established sockets; a device past its own cap loses its oldest. */
  maxSocketsPerDevice: number;
  maxSockets: number;
  /**
   * Sockets that have not finished the handshake. A device past its own cap
   * loses its oldest pending socket; past the total an upgrade is refused.
   */
  maxPendingSocketsPerDevice: number;
  maxPendingSockets: number;
}

export interface RemoteServerOptions {
  bridge: RemotePtyBridge;
  auth: RemoteServerAuth;
  /** The desktop identity key `D`. Called per handshake. */
  identity: () => E2eeKeyPair;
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
  /** Fired when a device's established socket opens or closes. */
  onConnectionsChanged?: () => void;
  /**
   * The user disconnected this device from the desktop: it stays paired, and
   * its sockets are refused (403) until this says otherwise.
   */
  isHeld?: (deviceId: string) => boolean;
  crypto?: E2eeCrypto;
  /**
   * Clock for frame freshness and beats. It must be monotonic (the default
   * is); dates come from the auth object's own wall clock.
   */
  now?: () => number;
  /** Where a request came from; the socket's remote address by default (tests). */
  peerAddress?: (req: IncomingMessage) => string | undefined;
  tuning?: Partial<RemoteServerTuning>;
}

export interface RemoteServer {
  /** Listens on 127.0.0.1, or on every interface when `lanHosts` is set. */
  start(): Promise<{ port: number }>;
  /** Closes every socket and keep-alive connection, then resolves. */
  stop(): Promise<void>;
  /** Devices with a socket that proved it holds the device key. */
  connectedDeviceIds(): string[];
  /** Tell every socket of that device it was revoked (encrypted), then close them. */
  disconnectDevice(deviceId: string): void;
  /**
   * Close every socket of that device and say nothing: without `revoked` the
   * phone keeps its keys and its pairing. It retries, so pair this with `isHeld`.
   */
  dropDevice(deviceId: string): void;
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
/** A closing socket gets this long to finish the close handshake. */
const CLOSE_GRACE_MS = 2_000;
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

const PAIR_ERROR_STATUS: Record<RemotePairError, number> = {
  bad_request: 400,
  unsupported_version: 400,
  invalid_code: 403,
  disabled: 403,
  rejected: 403,
  busy: 409,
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

/**
 * True for the addresses a loopback connection can come from: 127.0.0.0/8,
 * `::1`, and the IPv4 ones as a dual-stack socket reports them.
 */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const lower = address.toLowerCase();
  if (lower === "::1") return true;
  const v4 = lower.startsWith("::ffff:") ? lower.slice("::ffff:".length) : lower;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4);
  if (!octets || octets[1] !== "127") return false;
  return octets.slice(2).every((part) => Number(part) <= 255);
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

/** One accepted WebSocket. `conn` exists once its first frame has decrypted. */
interface LiveSocket {
  ws: WebSocket;
  device: RemoteServerDevice;
  channel: RemoteChannel;
  conn: RemoteHubConnection | null;
}

export function createRemoteServer(options: RemoteServerOptions): RemoteServer {
  const { bridge, auth } = options;
  const crypto = options.crypto ?? nodeE2eeCrypto;
  const now = options.now ?? monotonicNow;
  const tuning = {
    handshakeTimeoutMs: E2EE_HANDSHAKE_TIMEOUT_MS,
    hs1TimeoutMs: E2EE_HS1_TIMEOUT_MS,
    beatIntervalMs: E2EE_BEAT_INTERVAL_MS,
    drainPollMs: 250,
    maxSocketsPerDevice: 4,
    maxSockets: 16,
    maxPendingSocketsPerDevice: E2EE_MAX_PENDING_SOCKETS_PER_DEVICE,
    maxPendingSockets: E2EE_MAX_PENDING_SOCKETS_TOTAL,
    ...options.tuning,
  };
  const root = normalize(options.staticRoot);
  const rootPrefix = root.endsWith(sep) ? root : root + sep;

  const hub = new RemoteHub(bridge, options.tuning, now);
  /** Sockets whose first frame has decrypted. */
  const live = new Set<LiveSocket>();
  /** Sockets still in the handshake: a cookie got them this far and nothing else has. */
  const pending = new Set<LiveSocket>();
  const rawSockets = new Set<Socket>();
  let server: Server | null = null;
  let wss: WebSocketServer | null = null;
  let beatTimer: ReturnType<typeof setInterval> | null = null;
  let drainPoll: ReturnType<typeof setInterval> | null = null;

  // ── Request gating ────────────────────────────────────────────────────────

  /**
   * The request did not come from this machine, so it crossed the local
   * network in the clear. Decided from the socket: `Host` and `Origin` are
   * the client's to choose, and must not be able to claim the HTTPS name.
   */
  function isDirect(req: IncomingMessage): boolean {
    const address = options.peerAddress ? options.peerAddress(req) : req.socket.remoteAddress;
    return !isLoopbackAddress(address);
  }

  function isLanHost(hostname: string): boolean {
    return options.lanHosts?.().includes(hostname) ?? false;
  }

  /** A name that is reached without TLS: loopback always, this machine's LAN addresses when allowed. */
  function isPlainHttpHost(hostname: string): boolean {
    return LOCAL_HOSTS.has(hostname) || isLanHost(hostname);
  }

  /**
   * On a loopback socket (the tunnel, `tailscale serve`, or a local visit):
   * the public names and the plain-HTTP ones. On any other socket only this
   * machine's LAN addresses; the public name is never served there.
   */
  function isAllowedHostname(hostname: string | null, direct: boolean): hostname is string {
    if (!hostname) return false;
    if (direct) return isLanHost(hostname);
    if (isPlainHttpHost(hostname)) return true;
    return options.allowedHosts().some((h) => normalizeHostname(h.trim()) === hostname);
  }

  /** How an acceptable request reached us; null when its `Host` is not one of ours. */
  function routeOf(req: IncomingMessage): { plainHttp: boolean } | null {
    const direct = isDirect(req);
    const host = hostnameOfHostHeader(req.headers.host);
    if (!isAllowedHostname(host, direct)) return null;
    return { plainHttp: direct || isPlainHttpHost(host) };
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
    const direct = isDirect(req);
    if (!isAllowedHostname(hostname, direct)) return false;
    const plainOk = from.protocol === "http:" && isPlainHttpHost(hostname);
    // A page that claims HTTPS cannot be what is talking on a socket without TLS.
    if (direct ? !plainOk : from.protocol !== "https:" && !plainOk) return false;
    return hostname === normalizeHostname(to.hostname) && from.port === to.port;
  }

  function tokenOf(req: IncomingMessage): string | null {
    return parseCookieHeader(req.headers.cookie).get(REMOTE_COOKIE_NAME) || null;
  }

  function deviceOf(req: IncomingMessage): RemoteServerDevice | null {
    const token = tokenOf(req);
    return token ? auth.authenticate(token) : null;
  }

  function cookie(value: string, maxAgeSeconds: number, plainHttp: boolean): string {
    // The tunnel or `tailscale serve` terminates TLS; everything else is plain HTTP.
    const secure = plainHttp ? "" : "; Secure";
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
    const route = routeOf(req);
    if (!route) {
      text(res, 421, "Misdirected request");
      return;
    }
    const { plainHttp } = route;

    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      text(res, 400, "Bad request");
      return;
    }

    if (pathname === REMOTE_PAIR_START_PATH) {
      await handlePairStart(req, res, plainHttp);
    } else if (pathname === REMOTE_PAIR_REVEAL_PATH) {
      await handlePairReveal(req, res, plainHttp);
    } else if (pathname === REMOTE_PAIR_POLL_PATH) {
      await handlePairPoll(req, res, plainHttp);
    } else if (pathname === REMOTE_SESSION_PATH) {
      handleSession(req, res, plainHttp);
    } else if (pathname === REMOTE_WS_PATH) {
      text(res, 426, "Upgrade required", { Upgrade: "websocket" });
    } else if (pathname.startsWith("/api/")) {
      text(res, 404, "Not found");
    } else {
      await handleStatic(req, res, pathname);
    }
  }

  function pairError(res: ServerResponse, error: RemotePairError): void {
    const body: RemotePairFailure = { ok: false, error };
    json(res, PAIR_ERROR_STATUS[error], body);
  }

  /**
   * The checks every pairing endpoint shares, then the JSON body. Null when
   * the request was already answered.
   */
  async function readPairBody(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<{ value: unknown } | null> {
    if (req.method !== "POST") {
      text(res, 405, "Method not allowed", { Allow: "POST" });
      return null;
    }
    if (!hasAllowedOrigin(req)) {
      text(res, 403, "Forbidden");
      return null;
    }
    const mediaType = (req.headers["content-type"] ?? "").split(";")[0] ?? "";
    const contentType = mediaType.trim().toLowerCase();
    if (contentType !== "application/json") {
      pairError(res, "bad_request");
      return null;
    }
    const raw = await readBody(req, MAX_PAIR_BODY_BYTES);
    if (raw === null) {
      // An oversized body may still be in flight; do not reuse the connection.
      res.setHeader("Connection", "close");
      pairError(res, "bad_request");
      return null;
    }
    try {
      const value: unknown = JSON.parse(raw);
      return { value };
    } catch {
      pairError(res, "bad_request");
      return null;
    }
  }

  async function handlePairStart(
    req: IncomingMessage,
    res: ServerResponse,
    plainHttp: boolean,
  ): Promise<void> {
    const body = await readPairBody(req, res);
    if (!body) return;
    const parsed = parseRemotePairStartRequest(body.value);
    if (!parsed.ok) {
      pairError(res, parsed.error);
      return;
    }
    const result = await auth.pairStart(parsed.request, {
      userAgent: (req.headers["user-agent"] ?? "").slice(0, 400),
      // Decided here, from where the request came in (R1), never by the phone.
      insecureContext: plainHttp,
    });
    if (!result.ok) {
      pairError(res, result.error);
      return;
    }
    const ok: RemotePairStartResponse = { ok: true, nd: base64UrlEncode(result.nd) };
    json(res, 200, ok);
  }

  async function handlePairReveal(
    req: IncomingMessage,
    res: ServerResponse,
    plainHttp: boolean,
  ): Promise<void> {
    const body = await readPairBody(req, res);
    if (!body) return;
    const request = parseRemotePairRevealRequest(body.value);
    if (!request) {
      pairError(res, "bad_request");
      return;
    }
    const result = await auth.pairReveal(request, { insecureContext: plainHttp });
    if (!result.ok) {
      pairError(res, result.error);
      return;
    }
    const ok: RemotePairRevealResponse = { ok: true };
    json(res, 200, ok);
  }

  async function handlePairPoll(
    req: IncomingMessage,
    res: ServerResponse,
    plainHttp: boolean,
  ): Promise<void> {
    const body = await readPairBody(req, res);
    if (!body) return;
    const request = parseRemotePairPollRequest(body.value);
    if (!request) {
      pairError(res, "bad_request");
      return;
    }
    const result = await auth.pairPoll(request);
    if (!result.ok) {
      pairError(res, result.error);
      return;
    }
    if (result.status !== "paired") {
      const waiting: RemotePairPollResponse = { ok: true, status: result.status };
      json(res, 200, waiting);
      return;
    }
    const paired: RemotePairPollResponse = {
      ok: true,
      status: "paired",
      deviceId: result.deviceId,
      tag2: base64UrlEncode(result.tag2),
    };
    json(res, 200, paired, {
      "Set-Cookie": cookie(result.token, sessionMaxAge(result), plainHttp),
    });
  }

  /** Says whether the cookie is known and nothing else; it changes nothing but the cookie's own age. */
  function handleSession(req: IncomingMessage, res: ServerResponse, plainHttp: boolean): void {
    if (req.method !== "GET" && req.method !== "HEAD") {
      // Signing out is an encrypted WebSocket message (R6): a cookie cannot unpair.
      text(res, 405, "Method not allowed", { Allow: "GET, HEAD" });
      return;
    }
    const token = tokenOf(req);
    const device = token ? auth.authenticate(token) : null;
    if (!token || !device) {
      const unknown: RemoteSessionResponse = { ok: false, v: REMOTE_PROTOCOL_VERSION };
      json(res, 401, unknown);
      return;
    }
    const body: RemoteSessionResponse = { ok: true, v: REMOTE_PROTOCOL_VERSION };
    // Sliding expiry: every visit pushes the cookie's lifetime out again. The
    // device's own idle clock only moves when it proves it holds its key.
    json(res, 200, body, {
      "Set-Cookie": cookie(token, sessionMaxAge(device), plainHttp),
    });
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
    if (!routeOf(req)) {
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
    if (options.isHeld?.(device.id)) {
      refuseUpgrade(socket, 403, "Forbidden");
      return;
    }

    // Sockets that have not proved anything are capped apart. They never push
    // out an established socket: a stolen cookie must not be able to cut the
    // real phone off. Nor may it keep the real phone out by sitting on every
    // place, so a device past its own cap loses its oldest pending socket
    // (the set keeps them in arrival order).
    const minePending = [...pending].filter((entry) => entry.device.id === device.id);
    const surplus = minePending.length - tuning.maxPendingSocketsPerDevice + 1;
    for (const oldest of minePending.slice(0, Math.max(0, surplus))) {
      forget(oldest);
      oldest.ws.terminate();
    }
    if (pending.size >= tuning.maxPendingSockets) {
      refuseUpgrade(socket, 503, "Service Unavailable");
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      onSocket(ws, device);
    });
  }

  function onSocket(ws: WebSocket, device: RemoteServerDevice): void {
    const devicePub = base64UrlDecodeExact(device.devicePub, E2EE_PUBLIC_KEY_BYTES);
    if (!devicePub) {
      closeSocket(ws, REMOTE_CLOSE_HANDSHAKE, "no device key");
      return;
    }

    const channel = new RemoteChannel({
      crypto,
      device: { id: device.id, devicePub },
      identity: options.identity,
      now,
      transport: {
        sendText: (frame) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(frame);
        },
        sendBinary: (frame) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(frame, { binary: true });
        },
        bufferedAmount: () => ws.bufferedAmount,
        close: (code, reason) => {
          closeSocket(ws, code, reason);
        },
      },
      onConfirmed: () => establish(entry),
      onFrame: (frame) => {
        entry.conn?.handleFrame(frame);
      },
    });
    const entry: LiveSocket = { ws, device, channel, conn: null };
    pending.add(entry);

    const handshakeTimer = setTimeout(() => {
      if (pending.has(entry)) channel.close(REMOTE_CLOSE_HANDSHAKE, "handshake timeout");
    }, tuning.handshakeTimeoutMs);
    handshakeTimer.unref();
    // The real page sends `hs1` the moment the socket opens. One that shows a
    // cookie and then says nothing is only holding a place.
    const hs1Timer = setTimeout(() => {
      if (pending.has(entry) && channel.awaitingHs1) {
        channel.close(REMOTE_CLOSE_HANDSHAKE, "handshake timeout");
      }
    }, tuning.hs1TimeoutMs);
    hs1Timer.unref();

    ws.on("message", (data, isBinary) => {
      channel.handleMessage(rawDataToBytes(data), isBinary);
    });
    // An oversized frame lands here; ws closes the socket itself (1009).
    ws.on("error", () => {});
    ws.on("close", () => {
      clearTimeout(handshakeTimer);
      clearTimeout(hs1Timer);
      forget(entry);
    });
  }

  /**
   * The socket's first frame decrypted: its phone holds the device key. Only
   * now does it count as a connection of that device.
   */
  function establish(entry: LiveSocket): boolean {
    if (!pending.delete(entry)) return false;
    const { device, channel } = entry;

    const mine = [...live].filter((s) => s.device.id === device.id);
    if (live.size >= tuning.maxSockets && mine.length < tuning.maxSocketsPerDevice) {
      channel.close(REMOTE_CLOSE_FULL, "too many connections");
      return false;
    }
    // A phone that changed networks leaves dead sockets behind until the
    // beat notices; make room by dropping its oldest instead of refusing.
    for (const old of mine.slice(0, Math.max(0, mine.length - tuning.maxSocketsPerDevice + 1))) {
      forget(old);
      old.ws.terminate();
    }

    entry.conn = hub.open(
      device,
      {
        send: (msg) => {
          channel.send(JSON.stringify(msg));
        },
        bufferedAmount: () => channel.bufferedAmount(),
        ackVerdict: (ack) => channel.ackVerdict(ack),
        close: (code, reason) => {
          channel.close(code, reason);
        },
      },
      {
        onAlive: () => auth.touch?.(device.id),
        onSignOut: () => {
          auth.revoke(device.id);
          disconnectDevice(device.id);
        },
      },
    );
    live.add(entry);
    auth.touch?.(device.id);
    options.onConnectionsChanged?.();
    return true;
  }

  /** Drop a socket from the books (once) and tell the owner. */
  function forget(entry: LiveSocket): void {
    entry.conn?.dispose();
    entry.channel.dispose();
    pending.delete(entry);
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
      if (entry.device.id !== deviceId) continue;
      // The connection stops handling frames at once; the encrypted `revoked`
      // goes out, then the socket closes.
      entry.conn?.revoke();
      forget(entry);
    }
    for (const entry of [...pending]) {
      if (entry.device.id !== deviceId) continue;
      // Nothing is sent to a socket that has not proved its key; just close it.
      entry.channel.close(REMOTE_CLOSE_REVOKED, "revoked");
      forget(entry);
    }
  }

  function dropDevice(deviceId: string): void {
    for (const entry of [...live, ...pending]) {
      if (entry.device.id !== deviceId) continue;
      entry.channel.close(REMOTE_CLOSE_POLICY, "disconnected");
      forget(entry);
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
    beatTimer = setInterval(() => {
      hub.beat();
    }, tuning.beatIntervalMs);
    beatTimer.unref();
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

    if (beatTimer) clearInterval(beatTimer);
    if (drainPoll) clearInterval(drainPoll);
    beatTimer = null;
    drainPoll = null;
    hub.stop();

    const hadSockets = live.size > 0;
    for (const entry of [...live, ...pending]) {
      live.delete(entry);
      pending.delete(entry);
      entry.channel.dispose();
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
    connectedDeviceIds: () => [...new Set([...live].map((s) => s.device.id))],
    disconnectDevice,
    dropDevice,
  };
}

/** Cookie lifetime in seconds: as long as the device may stay away. */
function sessionMaxAge(device: { insecureContext: boolean }): number {
  return Math.floor(remoteDeviceIdleMs(device) / 1000);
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

function rawDataToBytes(data: WebSocket.RawData): Uint8Array {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}
