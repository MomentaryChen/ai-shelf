/** Longest pairing code worth sending; anything bigger is not one of ours. */
const MAX_CODE_LENGTH = 256;

export interface PairHash {
  /** Pairing code from `#pair=<code>`, or null when the fragment has none. */
  code: string | null;
  /** The fragment without the pairing entry: "" or "#…". */
  rest: string;
}

/**
 * Pull the pairing code out of a URL fragment. The caller rewrites the URL to
 * `rest` straight away so the code does not stay in history or a shared link.
 */
export function parsePairHash(hash: string): PairHash {
  const body = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!body) return { code: null, rest: "" };

  let code: string | null = null;
  let found = false;
  const kept: string[] = [];
  for (const part of body.split("&")) {
    if (!part.startsWith("pair=")) {
      kept.push(part);
      continue;
    }
    // Every pair entry leaves the URL, even a malformed or repeated one.
    if (found) continue;
    found = true;
    code = decodeCode(part.slice("pair=".length));
  }
  if (!found) return { code: null, rest: hash.startsWith("#") ? hash : `#${hash}` };
  return { code, rest: kept.length > 0 ? `#${kept.join("&")}` : "" };
}

function decodeCode(raw: string): string | null {
  let value: string;
  try {
    value = decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
  if (!value || value.length > MAX_CODE_LENGTH) return null;
  return value;
}
