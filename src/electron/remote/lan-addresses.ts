/** One entry of `os.networkInterfaces()`, reduced to what is read here. */
export interface LanInterfaceAddress {
  address: string;
  family: string | number;
  internal: boolean;
}

/** RFC 1918 ranges: addresses that only make sense inside a local network. */
export function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : -1));
  if (octets.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  return a === 192 && b === 168;
}

/**
 * The address a pairing code should point at. The settings page may ask for a
 * local network address when an HTTPS one also exists; anything that is not one
 * of the addresses on offer right now falls back to the default.
 */
export function pairingBaseFor(
  requested: unknown,
  lanUrls: readonly string[],
  fallback: string | null,
): string | null {
  return typeof requested === "string" && lanUrls.includes(requested) ? requested : fallback;
}

/**
 * This machine's addresses on the local network. Public and VPN-assigned
 * addresses are left out: plain HTTP is only offered where the traffic stays on
 * a network the user is physically on.
 */
export function lanAddresses(
  interfaces: Record<string, readonly LanInterfaceAddress[] | undefined>,
): string[] {
  const out: string[] = [];
  for (const list of Object.values(interfaces)) {
    for (const entry of list ?? []) {
      const ipv4 = entry.family === "IPv4" || entry.family === 4;
      if (!ipv4 || entry.internal || !isPrivateIpv4(entry.address)) continue;
      if (!out.includes(entry.address)) out.push(entry.address);
    }
  }
  return out;
}
