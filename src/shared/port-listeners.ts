/** Parse OS port-listener listings. Used by the Ports tool (main process, renderer, tests). */
import { isProtectedProcessName, normalizeProcessName } from "./process-guard.js";
import { isValidWslDistroName } from "./wsl-paths.js";

export type PortProtocol = "tcp" | "udp";

export type PortListener = {
  protocol: PortProtocol;
  port: number;
  address: string;
  pid: number;
  processName: string;
  /** Set for sockets listed inside a WSL distro (pid is in the Linux namespace, 0 when unknown). */
  wslDistro?: string;
};

export type PortListenerRow = PortListener & { canKill: boolean };

/** Per-distro outcome of a WSL port scan (only running distros are scanned). */
export type WslPortScan = {
  distro: string;
  ok: boolean;
  count: number;
  error?: string;
};

export type ParsedSocket = {
  protocol: PortProtocol;
  address: string;
  port: number;
  pid: number;
  state: string | null;
};

export type PortQuery = { ok: true; port: number | null } | { ok: false; reason: "invalid" };

const WINDOWS_SYSTEM_PIDS = new Set([0, 4]);

export function isPortNumber(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

export function parsePortQuery(input: string): PortQuery {
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, port: null };
  if (/^\d+$/u.test(trimmed)) {
    const port = Number(trimmed);
    return isPortNumber(port) ? { ok: true, port } : { ok: false, reason: "invalid" };
  }
  const loc = splitHostPort(trimmed.startsWith(":") ? `*${trimmed}` : trimmed);
  return loc ? { ok: true, port: loc.port } : { ok: false, reason: "invalid" };
}

export function splitHostPort(addr: string): { address: string; port: number } | null {
  const trimmed = addr.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const m = trimmed.match(/^\[([^\]]+)\]:(\d+)$/u);
    if (!m) return null;
    const port = Number(m[2]);
    if (!isPortNumber(port)) return null;
    return { address: m[1] || "*", port };
  }
  const i = trimmed.lastIndexOf(":");
  if (i <= 0 || i === trimmed.length - 1) return null;
  const port = Number(trimmed.slice(i + 1));
  if (!isPortNumber(port)) return null;
  return { address: trimmed.slice(0, i) || "*", port };
}

export function isListenState(state: string | null): boolean {
  if (!state) return false;
  const s = state.toUpperCase();
  return s === "LISTENING" || s === "LISTEN";
}

export function isProtectedPid(
  pid: number,
  opts: { selfPid: number; parentPid: number; platform: string },
): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return true;
  if (pid === opts.selfPid || pid === opts.parentPid) return true;
  if (opts.platform === "win32" && WINDOWS_SYSTEM_PIDS.has(pid)) return true;
  return false;
}

export function listenerKey(
  row: Pick<PortListener, "protocol" | "address" | "port" | "pid" | "wslDistro">,
): string {
  const host = row.wslDistro ? `wsl:${row.wslDistro}` : "host";
  return `${host}|${row.protocol}|${row.address}|${String(row.port)}|${String(row.pid)}`;
}

export function dedupeAndSortListeners(rows: PortListener[]): PortListener[] {
  const seen = new Set<string>();
  const out: PortListener[] = [];
  for (const row of rows) {
    const key = listenerKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  out.sort((a, b) => {
    if (a.port !== b.port) return a.port - b.port;
    if (a.protocol !== b.protocol) return a.protocol.localeCompare(b.protocol);
    const hostA = a.wslDistro ?? "";
    const hostB = b.wslDistro ?? "";
    if (hostA !== hostB) return hostA.localeCompare(hostB);
    const addr = a.address.localeCompare(b.address);
    if (addr !== 0) return addr;
    return a.pid - b.pid;
  });
  return out;
}

export function filterListeners(rows: PortListener[], port: number | null): PortListener[] {
  if (port == null) return rows.filter((row) => row.protocol === "tcp");
  return rows.filter((row) => row.port === port);
}

export function parseTasklistCsv(stdout: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const line of stdout.split(/\r?\n/u)) {
    const m = line.match(/^"([^"]+)","(\d+)"/u);
    if (!m) continue;
    const name = m[1];
    const pidText = m[2];
    if (!name || !pidText) continue;
    map.set(Number(pidText), name);
  }
  return map;
}

export function attachProcessNames(
  rows: Array<Omit<PortListener, "processName"> & { processName?: string }>,
  names: Map<number, string>,
): PortListener[] {
  return rows.map((row) => ({
    protocol: row.protocol,
    port: row.port,
    address: row.address,
    pid: row.pid,
    processName: names.get(row.pid) || row.processName || `pid ${String(row.pid)}`,
  }));
}

function asProtocol(value: string): PortProtocol | null {
  const p = value.toLowerCase();
  if (p === "tcp" || p === "tcpv6") return "tcp";
  if (p === "udp" || p === "udpv6") return "udp";
  return null;
}

export function parseNetstatAno(stdout: string): ParsedSocket[] {
  const rows: ParsedSocket[] = [];
  for (const raw of stdout.split(/\r?\n/u)) {
    const parts = raw.trim().split(/\s+/u);
    if (parts.length < 4) continue;
    const protocol = asProtocol(parts[0] ?? "");
    if (!protocol) continue;
    const pid = Number(parts[parts.length - 1]);
    if (!Number.isInteger(pid) || pid < 0) continue;
    const local = parts[1];
    if (!local) continue;
    const loc = splitHostPort(local);
    if (!loc) continue;
    let state: string | null = null;
    if (protocol === "tcp") {
      if (parts.length < 5) continue;
      state = parts[parts.length - 2] ?? null;
    }
    rows.push({
      protocol,
      address: loc.address,
      port: loc.port,
      pid,
      state,
    });
  }
  return rows;
}

export function netstatToListeners(rows: ParsedSocket[]): Array<Omit<PortListener, "processName">> {
  return rows
    .filter((row) => row.protocol === "udp" || isListenState(row.state))
    .map((row) => ({
      protocol: row.protocol,
      port: row.port,
      address: row.address,
      pid: row.pid,
    }));
}

function parseSockName(name: string): { address: string; port: number } | null {
  let s = name.replace(/\s*\([^)]*\)\s*$/u, "").trim();
  const arrow = s.indexOf("->");
  if (arrow >= 0) s = s.slice(0, arrow);
  s = s.replace(/^(TCP|UDP)\s+/iu, "");
  return splitHostPort(s);
}

export function parseLsofFields(stdout: string): PortListener[] {
  const out: PortListener[] = [];
  let pid = 0;
  let command = "";
  let proto: PortProtocol | null = null;
  let name = "";
  let state = "";

  const flushFile = (): void => {
    if (pid > 0 && name) {
      const loc = parseSockName(name);
      if (loc) {
        const protocol = proto ?? (state ? "tcp" : "udp");
        const listen = protocol === "udp" || isListenState(state) || /\(LISTEN\)/iu.test(name);
        if (listen) {
          out.push({
            protocol,
            port: loc.port,
            address: loc.address,
            pid,
            processName: command || `pid ${String(pid)}`,
          });
        }
      }
    }
    proto = null;
    name = "";
    state = "";
  };

  for (const raw of stdout.split(/\r?\n/u)) {
    if (!raw) continue;
    const code = raw[0];
    const value = raw.slice(1);
    switch (code) {
      case "p":
        flushFile();
        pid = Number(value);
        command = "";
        break;
      case "c":
        command = value;
        break;
      case "f":
        flushFile();
        break;
      case "P": {
        const parsed = asProtocol(value);
        if (parsed) proto = parsed;
        break;
      }
      case "n":
        name = value;
        break;
      case "T":
        if (value.startsWith("ST=")) state = value.slice(3);
        break;
      default:
        break;
    }
  }
  flushFile();
  return out;
}

export type ParseSsOptions = {
  /** Keep rows without `users:((…))` — non-root `ss` cannot see other users' sockets. */
  allowMissingPid?: boolean;
};

/** Drop an interface scope (`127.0.0.53%lo:53`, `[fe80::1%eth0]:546`). */
function stripScopeId(local: string): string {
  return local.replace(/%[^:\]\s]+(?=\]?:\d+$)/u, "");
}

/**
 * Parse `ss -l[tu]n[p][H]` output. The leading Netid column (`tcp LISTEN …`,
 * printed when several protocols are requested) is optional, and a header row
 * (old `ss` without `-H`) is skipped because it does not match.
 */
export function parseSsListen(stdout: string, options: ParseSsOptions = {}): PortListener[] {
  const out: PortListener[] = [];
  for (const raw of stdout.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(
      /^(?:(tcp6?|udp6?)\s+)?(LISTEN|UNCONN)\s+\S+\s+\S+\s+(\S+)\s+\S+(?:\s+users:\(\((.*)\)\))?\s*$/iu,
    );
    if (!m) continue;
    const local = m[3];
    if (!local) continue;
    const loc = splitHostPort(stripScopeId(local));
    if (!loc) continue;
    // Optional capture groups are undefined at runtime when they did not match.
    const netid = (m[1] as string | undefined)?.toLowerCase();
    const state = (m[2] as string | undefined)?.toUpperCase();
    const protocol: PortProtocol = netid
      ? netid.startsWith("udp")
        ? "udp"
        : "tcp"
      : state === "UNCONN"
        ? "udp"
        : "tcp";
    let pid = 0;
    let processName = "";
    const users = m[4];
    if (users) {
      const um = users.match(/"([^"]+)",pid=(\d+)/u);
      if (um) {
        const name = um[1];
        const pidText = um[2];
        if (name) processName = name;
        if (pidText) pid = Number(pidText);
      }
    }
    if (!Number.isInteger(pid) || pid < 0) continue;
    if (pid < 1 && !options.allowMissingPid) continue;
    out.push({
      protocol,
      port: loc.port,
      address: loc.address,
      pid,
      processName: processName || (pid > 0 ? `pid ${String(pid)}` : ""),
    });
  }
  return out;
}

/** `/proc/net/tcp` stores each 32-bit word in host (little-endian) byte order. */
function procHexWord(word: string): string {
  return [6, 4, 2, 0].map((i) => word.slice(i, i + 2)).join("");
}

function procHexToAddress(hex: string): string | null {
  if (/^[0-9a-f]{8}$/iu.test(hex)) {
    const be = procHexWord(hex);
    return [0, 2, 4, 6].map((i) => String(parseInt(be.slice(i, i + 2), 16))).join(".");
  }
  if (/^[0-9a-f]{32}$/iu.test(hex)) {
    const groups: number[] = [];
    for (let w = 0; w < 4; w += 1) {
      const be = procHexWord(hex.slice(w * 8, w * 8 + 8));
      groups.push(parseInt(be.slice(0, 4), 16), parseInt(be.slice(4, 8), 16));
    }
    if (groups.every((g) => g === 0)) return "::";
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return "::1";
    // IPv4-mapped (::ffff:a.b.c.d)
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
      const a = groups[6] ?? 0;
      const b = groups[7] ?? 0;
      return `::ffff:${String(a >> 8)}.${String(a & 0xff)}.${String(b >> 8)}.${String(b & 0xff)}`;
    }
    return groups.map((g) => g.toString(16)).join(":");
  }
  return null;
}

/**
 * Parse `/proc/net/tcp` + `/proc/net/tcp6` (concatenated) for LISTEN sockets
 * (`st == 0A`). Fallback when `ss` is not installed — no pid / process name.
 */
export function parseProcNetTcp(stdout: string): PortListener[] {
  const out: PortListener[] = [];
  for (const raw of stdout.split(/\r?\n/u)) {
    const parts = raw.trim().split(/\s+/u);
    if (parts.length < 4 || !/^\d+:$/u.test(parts[0] ?? "")) continue;
    if ((parts[3] ?? "").toUpperCase() !== "0A") continue;
    const local = parts[1] ?? "";
    const sep = local.lastIndexOf(":");
    if (sep <= 0) continue;
    const port = parseInt(local.slice(sep + 1), 16);
    if (!isPortNumber(port)) continue;
    const address = procHexToAddress(local.slice(0, sep));
    if (!address) continue;
    out.push({ protocol: "tcp", port, address, pid: 0, processName: "" });
  }
  return out;
}

/**
 * WSL2 distros share one network namespace, so every running distro lists every
 * WSL socket, but only the distro that owns the process can name it. Keep the
 * named row, or a single unnamed one when nobody can tell.
 */
export function mergeWslListeners(rows: PortListener[]): PortListener[] {
  // `ss` prints the IPv6 wildcard as `*`; the /proc fallback prints `::`.
  const socketKey = (row: PortListener) =>
    `${row.protocol}|${row.address === "*" ? "::" : row.address}|${String(row.port)}`;
  const named = new Set(rows.filter((row) => row.pid > 0).map(socketKey));
  const seenUnnamed = new Set<string>();
  return rows.filter((row) => {
    if (row.pid > 0) return true;
    const key = socketKey(row);
    if (named.has(key) || seenUnnamed.has(key)) return false;
    seenUnnamed.add(key);
    return true;
  });
}

/**
 * Client sockets, not servers. One busy app can hold over ten thousand of them,
 * which is too much to send to the window on every poll.
 */
export function isEphemeralUdp(row: Pick<PortListener, "protocol" | "port">): boolean {
  return row.protocol === "udp" && row.port >= 49152;
}

/** One process on one port; IPv4 and IPv6 sockets are listed together. */
export type PortListenerGroup = Omit<PortListenerRow, "address"> & {
  key: string;
  addresses: string[];
};

export function groupListeners(rows: PortListenerRow[]): PortListenerGroup[] {
  const wslPorts = new Set(rows.filter((row) => row.wslDistro).map((row) => row.port));
  const groups = new Map<string, PortListenerGroup>();
  for (const row of rows) {
    // wslrelay.exe only forwards localhost into WSL; the WSL row is the real owner.
    if (
      !row.wslDistro &&
      normalizeProcessName(row.processName) === "wslrelay" &&
      wslPorts.has(row.port)
    ) {
      continue;
    }
    const key = [row.wslDistro ?? "", row.protocol, row.port, row.pid].join("|");
    const group = groups.get(key);
    if (group) {
      if (!group.addresses.includes(row.address)) group.addresses.push(row.address);
      continue;
    }
    const { address, ...rest } = row;
    groups.set(key, { ...rest, key, addresses: [address] });
  }
  return [...groups.values()];
}

const DEV_PROCESS_RE =
  /^(node|nodejs|bun|deno|python[\d.]*|pythonw|java|javaw|ruby|php[\d.]*|php-fpm.*|dotnet|go|air|cargo|nginx|httpd|apache2|caddy|uvicorn|gunicorn.*|hypercorn|flask|django.*|puma.*|rails|next-server.*|vite|esbuild|webpack|turbo|postgres|mysqld|mariadbd|mongod|redis-server|memcached|ollama.*|docker-proxy)$/u;
const DEV_PORTS = new Set([
  80, 443, 1433, 3000, 3001, 3306, 4173, 4200, 4321, 5000, 5173, 5174, 5432, 5500, 6006, 6379, 8000,
  8080, 8081, 8443, 8888, 9000, 9200, 9229, 11434, 27017,
]);

/** The rows worth showing first: runtimes, databases, well-known dev ports and anything in WSL. */
export function isLikelyDevServer(row: Omit<PortListenerGroup, "key" | "addresses">): boolean {
  if (row.protocol !== "tcp") return false;
  if (DEV_PROCESS_RE.test(normalizeProcessName(row.processName))) return true;
  if (row.wslDistro) return row.port >= 1024 || DEV_PORTS.has(row.port);
  return DEV_PORTS.has(row.port) && !isProtectedProcessName(row.processName);
}

/** Ports that speak something other than HTTP, so "Open" would only show an error page. */
const NON_HTTP_PORTS = new Set([
  21, 22, 25, 53, 110, 135, 139, 143, 445, 587, 993, 1433, 1521, 1883, 2181, 3306, 3389, 5432, 5433,
  5672, 6379, 9042, 9092, 9229, 11211, 27017,
]);

/** Browser URL for a listener, or null when it is not a web port. */
export function listenerUrl(
  row: Pick<PortListenerGroup, "protocol" | "port" | "addresses">,
): string | null {
  if (row.protocol !== "tcp" || NON_HTTP_PORTS.has(row.port)) return null;
  const local = new Set(["0.0.0.0", "::", "*", "127.0.0.1", "::1", "::ffff:127.0.0.1"]);
  const first = row.addresses[0];
  if (!first) return null;
  const host = row.addresses.some((address) => local.has(address))
    ? "localhost"
    : first.includes(":")
      ? `[${first}]`
      : first;
  const scheme = row.port === 443 || row.port === 8443 ? "https" : "http";
  return `${scheme}://${host}:${String(row.port)}`;
}

/** Match by port prefix, pid, process name or distro; an exact port match sorts first. */
export function searchListeners(rows: PortListenerGroup[], query: string): PortListenerGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  const parsed = parsePortQuery(q);
  if (parsed.ok && parsed.port != null) {
    const digits = String(parsed.port);
    return rows
      .filter((row) => String(row.port).startsWith(digits) || String(row.pid) === digits)
      .sort((a, b) => Number(b.port === parsed.port) - Number(a.port === parsed.port));
  }
  return rows.filter((row) =>
    `${row.processName} ${row.wslDistro ?? ""}`.toLowerCase().includes(q),
  );
}

export type PortKillRequest = {
  pid: number;
  port: number;
  protocol: PortProtocol;
  processName: string;
  wslDistro?: string;
  /** SIGKILL instead of SIGTERM. Windows always ends the process tree. */
  force: boolean;
};

export type PortKillResult =
  | { ok: true }
  | {
      ok: false;
      code: "invalid" | "changed" | "protected" | "denied" | "still-running" | "failed";
      error: string;
    };

export function parsePortKillRequest(value: unknown): PortKillRequest | null {
  if (!value || typeof value !== "object") return null;
  const { pid, port, protocol, processName, wslDistro, force } = value as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 1) return null;
  if (typeof port !== "number" || !isPortNumber(port)) return null;
  if (protocol !== "tcp" && protocol !== "udp") return null;
  if (typeof processName !== "string" || !processName) return null;
  if (
    wslDistro !== undefined &&
    (typeof wslDistro !== "string" || !isValidWslDistroName(wslDistro))
  ) {
    return null;
  }
  return {
    pid,
    port,
    protocol,
    processName,
    force: force === true,
    ...(wslDistro === undefined ? {} : { wslDistro }),
  };
}

/** True while the process the user confirmed still owns that port (guards against pid reuse). */
export function matchesKillTarget(rows: PortListener[], target: PortKillRequest): boolean {
  return rows.some(
    (row) =>
      row.pid === target.pid &&
      row.port === target.port &&
      row.protocol === target.protocol &&
      row.processName === target.processName &&
      row.wslDistro === target.wslDistro,
  );
}
