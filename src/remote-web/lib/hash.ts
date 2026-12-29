import {
  E2EE_COMPRESSED_PUBLIC_KEY_BYTES,
  E2EE_PAIR_SECRET_BYTES,
  base64UrlDecodeExact,
} from "../../shared/remote-e2ee.js";

/** What the QR code hands the phone. Neither part is ever sent to the server. */
export interface PairOffer {
  /** `S`, 32 bytes. */
  secret: Uint8Array;
  /** The desktop key `D_pub`, compressed: 33 bytes starting 0x02 or 0x03. */
  desktopKey: Uint8Array;
}

export interface PairFragment {
  /** The fragment had a `pair=` or `dk=` entry, well-formed or not. */
  present: boolean;
  /** Null when there was nothing to read or it was not exactly what a QR code carries. */
  offer: PairOffer | null;
  /** The fragment without the pairing entries: "" or "#…". */
  rest: string;
}

const KEYS = ["pair", "dk"] as const;

/**
 * Read `#pair=<S>&dk=<desktop key>` (unpadded base64url). The caller rewrites
 * the URL to `rest` straight away, so the secret does not stay in the address
 * bar, the history or a shared link. Every `pair` and `dk` entry leaves the
 * URL, malformed and repeated ones included.
 */
export function parsePairFragment(hash: string): PairFragment {
  const body = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!body) return { present: false, offer: null, rest: "" };

  const first: Partial<Record<(typeof KEYS)[number], string>> = {};
  let present = false;
  let repeated = false;
  const kept: string[] = [];
  for (const part of body.split("&")) {
    const key = KEYS.find((name) => part.startsWith(`${name}=`));
    if (!key) {
      kept.push(part);
      continue;
    }
    present = true;
    if (key in first) repeated = true;
    else first[key] = part.slice(key.length + 1);
  }
  if (!present) {
    return { present: false, offer: null, rest: hash.startsWith("#") ? hash : `#${hash}` };
  }

  const rest = kept.length > 0 ? `#${kept.join("&")}` : "";
  // A fragment that names two secrets or two keys is not one of ours.
  if (repeated) return { present, offer: null, rest };
  const secret = base64UrlDecodeExact(first.pair, E2EE_PAIR_SECRET_BYTES);
  const desktopKey = base64UrlDecodeExact(first.dk, E2EE_COMPRESSED_PUBLIC_KEY_BYTES);
  if (!secret || !desktopKey || (desktopKey[0] !== 0x02 && desktopKey[0] !== 0x03)) {
    return { present, offer: null, rest };
  }
  return { present, offer: { secret, desktopKey }, rest };
}
