/**
 * End-to-end encryption for remote access (protocol v2): pairing derivations,
 * the session handshake and the record layer. See docs/design/remote-e2ee.md;
 * "Revision 2" there is normative.
 *
 * Everything here is written against `E2eeCrypto`, which the desktop implements
 * with node:crypto and the phone with WebCrypto or the noble packages. This
 * file holds no primitive of its own and stays free of Electron, Node and DOM
 * imports.
 */

// ── Constants ───────────────────────────────────────────────────────────────

export const E2EE_PROTOCOL_VERSION = 2;

export const E2EE_INFO_PAIR_ID = "aishelf-remote/v2 pair id";
export const E2EE_INFO_PAIR_AUTH = "aishelf-remote/v2 pair auth";
export const E2EE_INFO_SAS = "aishelf-remote/v2 sas";
export const E2EE_INFO_HANDSHAKE = "aishelf-remote/v2 hs";
export const E2EE_INFO_KEYS = "aishelf-remote/v2 keys";

export const E2EE_LABEL_START = "start";
export const E2EE_LABEL_POLL = "poll";
export const E2EE_LABEL_DONE = "done";

/** Uncompressed P-256 point: 0x04 || X || Y. The only form allowed on the wire. */
export const E2EE_PUBLIC_KEY_BYTES = 65;
/** Compressed P-256 point: 0x02/0x03 || X. Only ever inside the QR code. */
export const E2EE_COMPRESSED_PUBLIC_KEY_BYTES = 33;
export const E2EE_SHARED_SECRET_BYTES = 32;
/** `S`, the secret in the QR code. */
export const E2EE_PAIR_SECRET_BYTES = 32;
export const E2EE_PAIR_ID_BYTES = 16;
export const E2EE_AUTH_KEY_BYTES = 32;
/** `N_p` and `N_d`. */
export const E2EE_PAIR_NONCE_BYTES = 32;
export const E2EE_COMMIT_BYTES = 32;
export const E2EE_TAG_BYTES = 32;
export const E2EE_SAS_DIGITS = 6;
export const E2EE_TRANSCRIPT_BYTES = 32;
export const E2EE_RECORD_KEY_BYTES = 32;
export const E2EE_RECORD_NONCE_BYTES = 12;
export const E2EE_RECORD_TAG_BYTES = 16;

/** Longest serialized `hs1` / `hs2` accepted, in JS string units. */
export const E2EE_MAX_HANDSHAKE_CHARS = 512;
export const E2EE_MAX_DEVICE_ID_CHARS = 64;

/** Both handshake messages must have arrived this long after the upgrade. */
export const E2EE_HANDSHAKE_TIMEOUT_MS = 10_000;
/** A socket that has not sent `hs1` this long after the upgrade is closed. */
export const E2EE_HS1_TIMEOUT_MS = 2_000;
/** The desktop sends an encrypted `beat` this often. */
export const E2EE_BEAT_INTERVAL_MS = 2_000;
/** No `beat` answer for this long closes the socket. */
export const E2EE_BEAT_TIMEOUT_MS = 10_000;
/** A state-changing message whose `ack` names a frame older than this is dropped. */
export const E2EE_STALE_ACK_MS = 5_000;
export const E2EE_PAIR_POLL_INTERVAL_MS = 1_000;
/** Wrong codes typed on the desktop before the offer is consumed. */
export const E2EE_SAS_MAX_ATTEMPTS = 3;
/** Sockets that have not finished the handshake. */
export const E2EE_MAX_PENDING_SOCKETS_PER_DEVICE = 4;
export const E2EE_MAX_PENDING_SOCKETS_TOTAL = 16;
/** Idle expiry for a device paired over plain HTTP. */
export const E2EE_INSECURE_SESSION_IDLE_MS = 7 * 24 * 60 * 60_000;

// ── Errors ──────────────────────────────────────────────────────────────────

export type E2eeErrorCode =
  /** A value has the wrong size or type for its field. */
  | "bad_length"
  | "bad_encoding"
  /** Not 65 bytes starting 0x04, or not a point on P-256. */
  | "bad_public_key"
  /** A handshake message is oversized, not JSON, or not exactly the expected shape. */
  | "bad_handshake"
  /** A frame did not authenticate. The record layer is dead from then on. */
  | "decrypt_failed"
  | "seal_failed"
  /** A handshake object was used twice, or a counter ran out. */
  | "bad_state";

export class E2eeError extends Error {
  readonly code: E2eeErrorCode;

  constructor(code: E2eeErrorCode, message?: string) {
    super(message ?? code);
    this.name = "E2eeError";
    this.code = code;
  }
}

// ── Crypto provider ─────────────────────────────────────────────────────────

declare const e2eePrivateKeyBrand: unique symbol;

/**
 * A P-256 private key as its provider holds it: a `KeyObject`, a non-extractable
 * `CryptoKey`, or raw bytes. Only the provider that made a handle can use it.
 */
export interface E2eePrivateKey {
  readonly [e2eePrivateKeyBrand]: true;
}

export interface E2eeKeyPair {
  privateKey: E2eePrivateKey;
  /** 65 bytes, uncompressed. */
  publicKey: Uint8Array;
}

export interface E2eeCrypto {
  /** For logs and test titles. */
  readonly name: string;
  generateKeyPair(): Promise<E2eeKeyPair>;
  /**
   * The 32-byte X coordinate of the shared point. Validates `peerPublicKey`
   * like `validatePublicKey` and rejects with `bad_public_key` if it fails.
   */
  ecdh(privateKey: E2eePrivateKey, peerPublicKey: Uint8Array): Promise<Uint8Array>;
  /** HKDF-SHA-256 (RFC 5869), extract then expand. */
  hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array>;
  hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array>;
  sha256(data: Uint8Array): Promise<Uint8Array>;
  /** AES-256-GCM. Returns ciphertext followed by the 16-byte tag. */
  aesGcmSeal(
    key: Uint8Array,
    nonce: Uint8Array,
    plaintext: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array>;
  /** Rejects when the tag does not verify. */
  aesGcmOpen(
    key: Uint8Array,
    nonce: Uint8Array,
    sealed: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array>;
  randomBytes(length: number): Promise<Uint8Array>;
  /**
   * Accepts exactly 65 bytes starting 0x04 that are a point on P-256 and returns
   * a copy. Anything else rejects with `bad_public_key`.
   */
  validatePublicKey(publicKey: Uint8Array): Promise<Uint8Array>;
  /** 65 bytes → 33 bytes. Validates first. */
  compressPublicKey(publicKey: Uint8Array): Promise<Uint8Array>;
  /** 33 bytes → 65 bytes. Rejects with `bad_public_key` when it is not a point. */
  decompressPublicKey(compressed: Uint8Array): Promise<Uint8Array>;
}

// ── Bytes ───────────────────────────────────────────────────────────────────

const textEncoder = new TextEncoder();
const textDecoderStrict = new TextDecoder("utf-8", { fatal: true });

export function utf8Encode(text: string): Uint8Array {
  return textEncoder.encode(text);
}

/** Throws `bad_encoding` on malformed UTF-8. */
export function utf8Decode(bytes: Uint8Array): string {
  try {
    return textDecoderStrict.decode(bytes);
  } catch {
    throw new E2eeError("bad_encoding", "not valid UTF-8");
  }
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function u16be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new E2eeError("bad_length", "u16 out of range");
  }
  return new Uint8Array([value >>> 8, value & 0xff]);
}

/** `LP(x)`: u16be length, then the bytes. Strings are taken as UTF-8. */
export function lengthPrefixed(value: Uint8Array | string): Uint8Array {
  const bytes = typeof value === "string" ? utf8Encode(value) : value;
  if (bytes.length > 0xffff) throw new E2eeError("bad_length", "value too long to length-prefix");
  const out = new Uint8Array(2 + bytes.length);
  out[0] = bytes.length >>> 8;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

/**
 * Compares without stopping at the first difference. Lengths are public, so
 * unequal lengths answer false at once.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_VALUES: readonly number[] = (() => {
  const table = new Array<number>(128).fill(-1);
  for (let i = 0; i < B64URL_ALPHABET.length; i++) table[B64URL_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

/** Unpadded base64url. */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const left = bytes.length - i;
    out += B64URL_ALPHABET.charAt(b0 >>> 2);
    out += B64URL_ALPHABET.charAt(((b0 & 0x03) << 4) | (b1 >>> 4));
    if (left > 1) out += B64URL_ALPHABET.charAt(((b1 & 0x0f) << 2) | (b2 >>> 6));
    if (left > 2) out += B64URL_ALPHABET.charAt(b2 & 0x3f);
  }
  return out;
}

/**
 * Strict unpadded base64url: no padding, no other alphabet, no stray bits. One
 * byte string has exactly one accepted spelling. Throws `bad_encoding`.
 */
export function base64UrlDecode(text: string): Uint8Array {
  const tail = text.length % 4;
  if (tail === 1) throw new E2eeError("bad_encoding", "bad base64url length");
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let pos = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const value = code < 128 ? (B64URL_VALUES[code] ?? -1) : -1;
    if (value < 0) throw new E2eeError("bad_encoding", "bad base64url character");
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[pos++] = (acc >>> bits) & 0xff;
      acc &= (1 << bits) - 1;
    }
  }
  if (acc !== 0) throw new E2eeError("bad_encoding", "non-canonical base64url");
  return out;
}

/** `base64UrlDecode` that also insists on the decoded size. Null instead of throwing. */
export function base64UrlDecodeExact(text: unknown, length: number): Uint8Array | null {
  if (typeof text !== "string") return null;
  // Reject by text length first so an oversized field is never decoded.
  if (text.length !== Math.ceil((length * 4) / 3)) return null;
  try {
    const bytes = base64UrlDecode(text);
    return bytes.length === length ? bytes : null;
  } catch {
    return null;
  }
}

function requireLength(name: string, value: Uint8Array, length: number): void {
  if (!(value instanceof Uint8Array) || value.length !== length) {
    throw new E2eeError("bad_length", `${name} must be ${String(length)} bytes`);
  }
}

/** True for exactly 65 bytes starting 0x04. Says nothing about the curve. */
export function hasPublicKeyShape(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array && value.length === E2EE_PUBLIC_KEY_BYTES && value[0] === 0x04;
}

/** Throws `bad_public_key` unless `value` is 65 bytes starting 0x04. */
export function assertPublicKeyShape(value: unknown, name = "public key"): Uint8Array {
  if (!hasPublicKeyShape(value)) {
    throw new E2eeError("bad_public_key", `${name} must be 65 bytes starting 0x04`);
  }
  return value;
}

/** Throws `bad_public_key` unless `value` is 33 bytes starting 0x02 or 0x03. */
export function assertCompressedPublicKeyShape(value: unknown): Uint8Array {
  if (
    !(value instanceof Uint8Array) ||
    value.length !== E2EE_COMPRESSED_PUBLIC_KEY_BYTES ||
    (value[0] !== 0x02 && value[0] !== 0x03)
  ) {
    throw new E2eeError("bad_public_key", "compressed key must be 33 bytes starting 0x02/0x03");
  }
  return value;
}

/**
 * 65 bytes → 33 bytes by re-encoding only. Providers call this after they have
 * checked the point is on the curve.
 */
export function compressValidatedPublicKey(publicKey: Uint8Array): Uint8Array {
  assertPublicKeyShape(publicKey);
  const out = new Uint8Array(E2EE_COMPRESSED_PUBLIC_KEY_BYTES);
  out[0] = ((publicKey[E2EE_PUBLIC_KEY_BYTES - 1] ?? 0) & 1) === 1 ? 0x03 : 0x02;
  out.set(publicKey.subarray(1, 33), 1);
  return out;
}

export function isE2eeDeviceId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= E2EE_MAX_DEVICE_ID_CHARS &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

function requireDeviceId(deviceId: string): void {
  if (!isE2eeDeviceId(deviceId)) throw new E2eeError("bad_length", "bad device id");
}

// ── Pairing (R3) ────────────────────────────────────────────────────────────

const EMPTY = new Uint8Array(0);

export interface E2eePairingKeys {
  /** 16 bytes; names the offer on the wire. */
  pairId: Uint8Array;
  /** 32 bytes; keys every pairing MAC and the SAS. Never sent. */
  authKey: Uint8Array;
}

/** `pairId` and `authKey` from the QR code's secret `S`. */
export async function derivePairingKeys(
  crypto: E2eeCrypto,
  secret: Uint8Array,
): Promise<E2eePairingKeys> {
  requireLength("pairing secret", secret, E2EE_PAIR_SECRET_BYTES);
  const [pairId, authKey] = await Promise.all([
    crypto.hkdf(secret, EMPTY, utf8Encode(E2EE_INFO_PAIR_ID), E2EE_PAIR_ID_BYTES),
    crypto.hkdf(secret, EMPTY, utf8Encode(E2EE_INFO_PAIR_AUTH), E2EE_AUTH_KEY_BYTES),
  ]);
  return { pairId, authKey };
}

/** `commit = SHA-256(LP(P_pub) || LP(N_p))`. */
export function pairCommit(
  crypto: E2eeCrypto,
  devicePub: Uint8Array,
  np: Uint8Array,
): Promise<Uint8Array> {
  assertPublicKeyShape(devicePub, "device public key");
  requireLength("N_p", np, E2EE_PAIR_NONCE_BYTES);
  return crypto.sha256(concatBytes(lengthPrefixed(devicePub), lengthPrefixed(np)));
}

/** Desktop, on reveal: does the revealed key and nonce open the bound commit? */
export async function verifyPairCommit(
  crypto: E2eeCrypto,
  commit: Uint8Array,
  devicePub: Uint8Array,
  np: Uint8Array,
): Promise<boolean> {
  if (!hasPublicKeyShape(devicePub)) return false;
  if (!(np instanceof Uint8Array) || np.length !== E2EE_PAIR_NONCE_BYTES) return false;
  if (!(commit instanceof Uint8Array) || commit.length !== E2EE_COMMIT_BYTES) return false;
  return constantTimeEqual(await pairCommit(crypto, devicePub, np), commit);
}

export interface E2eePairStartFields {
  pairId: Uint8Array;
  commit: Uint8Array;
  deviceName: string;
  desktopPub: Uint8Array;
}

/** `HMAC(authKey, "start" || LP(pairId) || LP(commit) || LP(deviceName) || LP(D_pub))`. */
export function pairStartTag(
  crypto: E2eeCrypto,
  authKey: Uint8Array,
  fields: E2eePairStartFields,
): Promise<Uint8Array> {
  requireLength("auth key", authKey, E2EE_AUTH_KEY_BYTES);
  requireLength("pair id", fields.pairId, E2EE_PAIR_ID_BYTES);
  requireLength("commit", fields.commit, E2EE_COMMIT_BYTES);
  assertPublicKeyShape(fields.desktopPub, "desktop public key");
  return crypto.hmac(
    authKey,
    concatBytes(
      utf8Encode(E2EE_LABEL_START),
      lengthPrefixed(fields.pairId),
      lengthPrefixed(fields.commit),
      lengthPrefixed(fields.deviceName),
      lengthPrefixed(fields.desktopPub),
    ),
  );
}

export interface E2eePairPollFields {
  pairId: Uint8Array;
  devicePub: Uint8Array;
}

/** `HMAC(authKey, "poll" || LP(pairId) || LP(P_pub))`. */
export function pairPollTag(
  crypto: E2eeCrypto,
  authKey: Uint8Array,
  fields: E2eePairPollFields,
): Promise<Uint8Array> {
  requireLength("auth key", authKey, E2EE_AUTH_KEY_BYTES);
  requireLength("pair id", fields.pairId, E2EE_PAIR_ID_BYTES);
  assertPublicKeyShape(fields.devicePub, "device public key");
  return crypto.hmac(
    authKey,
    concatBytes(
      utf8Encode(E2EE_LABEL_POLL),
      lengthPrefixed(fields.pairId),
      lengthPrefixed(fields.devicePub),
    ),
  );
}

export interface E2eePairDoneFields {
  pairId: Uint8Array;
  devicePub: Uint8Array;
  desktopPub: Uint8Array;
  deviceId: string;
}

/** `tag2 = HMAC(authKey, "done" || LP(pairId) || LP(P_pub) || LP(D_pub) || LP(deviceId))`. */
export function pairDoneTag(
  crypto: E2eeCrypto,
  authKey: Uint8Array,
  fields: E2eePairDoneFields,
): Promise<Uint8Array> {
  requireLength("auth key", authKey, E2EE_AUTH_KEY_BYTES);
  requireLength("pair id", fields.pairId, E2EE_PAIR_ID_BYTES);
  assertPublicKeyShape(fields.devicePub, "device public key");
  assertPublicKeyShape(fields.desktopPub, "desktop public key");
  requireDeviceId(fields.deviceId);
  return crypto.hmac(
    authKey,
    concatBytes(
      utf8Encode(E2EE_LABEL_DONE),
      lengthPrefixed(fields.pairId),
      lengthPrefixed(fields.devicePub),
      lengthPrefixed(fields.desktopPub),
      lengthPrefixed(fields.deviceId),
    ),
  );
}

/**
 * Constant-time check of a received tag. Malformed fields and a tag of the
 * wrong size answer false, the same as a wrong tag.
 */
async function verifyTag(expected: () => Promise<Uint8Array>, tag: unknown): Promise<boolean> {
  if (!(tag instanceof Uint8Array) || tag.length !== E2EE_TAG_BYTES) return false;
  let want: Uint8Array;
  try {
    want = await expected();
  } catch (err) {
    if (err instanceof E2eeError) return false;
    throw err;
  }
  return constantTimeEqual(want, tag);
}

export function verifyPairStartTag(
  crypto: E2eeCrypto,
  authKey: Uint8Array,
  fields: E2eePairStartFields,
  tag: Uint8Array,
): Promise<boolean> {
  return verifyTag(async () => pairStartTag(crypto, authKey, fields), tag);
}

export function verifyPairPollTag(
  crypto: E2eeCrypto,
  authKey: Uint8Array,
  fields: E2eePairPollFields,
  tag: Uint8Array,
): Promise<boolean> {
  return verifyTag(async () => pairPollTag(crypto, authKey, fields), tag);
}

export function verifyPairDoneTag(
  crypto: E2eeCrypto,
  authKey: Uint8Array,
  fields: E2eePairDoneFields,
  tag: Uint8Array,
): Promise<boolean> {
  return verifyTag(async () => pairDoneTag(crypto, authKey, fields), tag);
}

export interface E2eePairSasFields {
  devicePub: Uint8Array;
  desktopPub: Uint8Array;
  np: Uint8Array;
  nd: Uint8Array;
}

/**
 * The six digits the phone shows and the user types on the desktop: the first
 * four bytes of `HKDF(authKey, info = "aishelf-remote/v2 sas" || LP(P_pub) ||
 * LP(D_pub) || LP(N_p) || LP(N_d))` as u32be, modulo 1 000 000, zero-padded.
 */
export async function pairSas(
  crypto: E2eeCrypto,
  authKey: Uint8Array,
  fields: E2eePairSasFields,
): Promise<string> {
  requireLength("auth key", authKey, E2EE_AUTH_KEY_BYTES);
  assertPublicKeyShape(fields.devicePub, "device public key");
  assertPublicKeyShape(fields.desktopPub, "desktop public key");
  requireLength("N_p", fields.np, E2EE_PAIR_NONCE_BYTES);
  requireLength("N_d", fields.nd, E2EE_PAIR_NONCE_BYTES);
  const info = concatBytes(
    utf8Encode(E2EE_INFO_SAS),
    lengthPrefixed(fields.devicePub),
    lengthPrefixed(fields.desktopPub),
    lengthPrefixed(fields.np),
    lengthPrefixed(fields.nd),
  );
  const okm = await crypto.hkdf(authKey, EMPTY, info, 4);
  requireLength("sas output", okm, 4);
  const value = new DataView(okm.buffer, okm.byteOffset, okm.byteLength).getUint32(0, false);
  return String(value % 10 ** E2EE_SAS_DIGITS).padStart(E2EE_SAS_DIGITS, "0");
}

/**
 * Compares the code the user typed with the expected one in constant time.
 * Anything that is not exactly six ASCII digits is a mismatch.
 */
export function sasEquals(expected: string, typed: string): boolean {
  const shape = /^[0-9]{6}$/;
  if (!shape.test(expected) || typeof typed !== "string" || !shape.test(typed)) return false;
  return constantTimeEqual(utf8Encode(expected), utf8Encode(typed));
}

// ── Session handshake ───────────────────────────────────────────────────────

/** Phone → desktop, cleartext text frame. `ec` is the phone's ephemeral key. */
export interface E2eeHs1Message {
  t: "hs1";
  v: typeof E2EE_PROTOCOL_VERSION;
  deviceId: string;
  ec: string;
}

/** Desktop → phone, cleartext text frame. `es` is the desktop's ephemeral key. */
export interface E2eeHs2Message {
  t: "hs2";
  es: string;
}

export interface E2eeHs1 {
  deviceId: string;
  /** 65 bytes, shape-checked; the curve check happens in the handshake. */
  ecPub: Uint8Array;
}

export interface E2eeHs2 {
  esPub: Uint8Array;
}

function parseExactObject(raw: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof raw !== "string") throw new E2eeError("bad_handshake", "handshake must be text");
  if (raw.length > E2EE_MAX_HANDSHAKE_CHARS) {
    throw new E2eeError("bad_handshake", "handshake message too large");
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new E2eeError("bad_handshake", "handshake message is not JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new E2eeError("bad_handshake", "handshake message is not an object");
  }
  const record = value as Record<string, unknown>;
  const present = Object.keys(record);
  if (present.length !== keys.length || !keys.every((key) => Object.hasOwn(record, key))) {
    throw new E2eeError("bad_handshake", "handshake message has unexpected fields");
  }
  return record;
}

function parseWirePublicKey(value: unknown): Uint8Array {
  const bytes = base64UrlDecodeExact(value, E2EE_PUBLIC_KEY_BYTES);
  if (!bytes || !hasPublicKeyShape(bytes)) {
    throw new E2eeError("bad_handshake", "bad public key in handshake");
  }
  return bytes;
}

export function serializeE2eeHs1(deviceId: string, ecPub: Uint8Array): string {
  requireDeviceId(deviceId);
  assertPublicKeyShape(ecPub, "ephemeral key");
  const message: E2eeHs1Message = {
    t: "hs1",
    v: E2EE_PROTOCOL_VERSION,
    deviceId,
    ec: base64UrlEncode(ecPub),
  };
  return JSON.stringify(message);
}

export function serializeE2eeHs2(esPub: Uint8Array): string {
  assertPublicKeyShape(esPub, "ephemeral key");
  const message: E2eeHs2Message = { t: "hs2", es: base64UrlEncode(esPub) };
  return JSON.stringify(message);
}

/** Throws `bad_handshake` unless `raw` is exactly one well-formed `hs1`. */
export function parseE2eeHs1(raw: unknown): E2eeHs1 {
  const msg = parseExactObject(raw, ["t", "v", "deviceId", "ec"]);
  if (msg.t !== "hs1") throw new E2eeError("bad_handshake", "expected hs1");
  if (msg.v !== E2EE_PROTOCOL_VERSION) {
    throw new E2eeError("bad_handshake", "unsupported version");
  }
  if (!isE2eeDeviceId(msg.deviceId)) throw new E2eeError("bad_handshake", "bad device id");
  return { deviceId: msg.deviceId, ecPub: parseWirePublicKey(msg.ec) };
}

/** Throws `bad_handshake` unless `raw` is exactly one well-formed `hs2`. */
export function parseE2eeHs2(raw: unknown): E2eeHs2 {
  const msg = parseExactObject(raw, ["t", "es"]);
  if (msg.t !== "hs2") throw new E2eeError("bad_handshake", "expected hs2");
  return { esPub: parseWirePublicKey(msg.es) };
}

export interface E2eeTranscriptFields {
  deviceId: string;
  /** `P_pub` */
  devicePub: Uint8Array;
  /** `D_pub` */
  desktopPub: Uint8Array;
  /** `e_c_pub` */
  ecPub: Uint8Array;
  /** `e_s_pub` */
  esPub: Uint8Array;
}

/**
 * R4: `SHA-256("aishelf-remote/v2 hs" || u16be(2) || LP(deviceId) || LP(P_pub) ||
 * LP(D_pub) || LP(e_c_pub) || LP(e_s_pub))`.
 */
export function transcriptHash(
  crypto: E2eeCrypto,
  fields: E2eeTranscriptFields,
): Promise<Uint8Array> {
  requireDeviceId(fields.deviceId);
  assertPublicKeyShape(fields.devicePub, "device public key");
  assertPublicKeyShape(fields.desktopPub, "desktop public key");
  assertPublicKeyShape(fields.ecPub, "client ephemeral key");
  assertPublicKeyShape(fields.esPub, "server ephemeral key");
  return crypto.sha256(
    concatBytes(
      utf8Encode(E2EE_INFO_HANDSHAKE),
      u16be(E2EE_PROTOCOL_VERSION),
      lengthPrefixed(fields.deviceId),
      lengthPrefixed(fields.devicePub),
      lengthPrefixed(fields.desktopPub),
      lengthPrefixed(fields.ecPub),
      lengthPrefixed(fields.esPub),
    ),
  );
}

export interface E2eeSessionKeys {
  /** Phone → desktop. */
  c2s: Uint8Array;
  /** Desktop → phone. */
  s2c: Uint8Array;
}

/**
 * `okm = HKDF(ikm = dh1 || dh2 || dh3, salt = th, info = "aishelf-remote/v2 keys", 64)`,
 * split into the two direction keys.
 *
 * - `dh1 = ECDH(e_c, e_s)`: forward secrecy
 * - `dh2 = ECDH(P, e_s)`: the phone holds `P`
 * - `dh3 = ECDH(e_c, D)`: the desktop holds `D`
 */
export async function deriveSessionKeys(
  crypto: E2eeCrypto,
  dh1: Uint8Array,
  dh2: Uint8Array,
  dh3: Uint8Array,
  transcript: Uint8Array,
): Promise<E2eeSessionKeys> {
  requireLength("dh1", dh1, E2EE_SHARED_SECRET_BYTES);
  requireLength("dh2", dh2, E2EE_SHARED_SECRET_BYTES);
  requireLength("dh3", dh3, E2EE_SHARED_SECRET_BYTES);
  requireLength("transcript", transcript, E2EE_TRANSCRIPT_BYTES);
  const ikm = concatBytes(dh1, dh2, dh3);
  try {
    const okm = await crypto.hkdf(
      ikm,
      transcript,
      utf8Encode(E2EE_INFO_KEYS),
      2 * E2EE_RECORD_KEY_BYTES,
    );
    requireLength("session keys", okm, 2 * E2EE_RECORD_KEY_BYTES);
    const keys = {
      c2s: okm.slice(0, E2EE_RECORD_KEY_BYTES),
      s2c: okm.slice(E2EE_RECORD_KEY_BYTES),
    };
    okm.fill(0);
    return keys;
  } finally {
    ikm.fill(0);
  }
}

// ── Record layer ────────────────────────────────────────────────────────────

/** Nonce for frame `counter`: four zero bytes, then the counter as u64be. */
export function recordNonce(counter: number): Uint8Array {
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new E2eeError("bad_state", "record counter out of range");
  }
  const nonce = new Uint8Array(E2EE_RECORD_NONCE_BYTES);
  const high = Math.floor(counter / 0x1_0000_0000);
  const low = counter % 0x1_0000_0000;
  nonce[4] = (high >>> 24) & 0xff;
  nonce[5] = (high >>> 16) & 0xff;
  nonce[6] = (high >>> 8) & 0xff;
  nonce[7] = high & 0xff;
  nonce[8] = (low >>> 24) & 0xff;
  nonce[9] = (low >>> 16) & 0xff;
  nonce[10] = (low >>> 8) & 0xff;
  nonce[11] = low & 0xff;
  return nonce;
}

function ignore(): void {
  // Keeps the queue's tail from rejecting; each caller sees its own result.
}

/**
 * Sending half of one direction. `seal` takes its counter before it returns,
 * so frames are numbered in call order whatever the provider's timing, and
 * results settle in that same order: send them as they resolve.
 */
export class E2eeRecordSealer {
  private next = 0;
  private tail: Promise<void> = Promise.resolve();
  private failure: E2eeError | null = null;

  constructor(
    private readonly crypto: E2eeCrypto,
    private readonly key: Uint8Array,
    private readonly aad: Uint8Array,
  ) {
    requireLength("record key", key, E2EE_RECORD_KEY_BYTES);
    requireLength("transcript", aad, E2EE_TRANSCRIPT_BYTES);
  }

  /** Frames handed to `seal` so far; also the counter the next one gets. */
  get count(): number {
    return this.next;
  }

  get failed(): boolean {
    return this.failure !== null;
  }

  /** One binary WebSocket message: ciphertext followed by the tag. */
  seal(plaintext: Uint8Array): Promise<Uint8Array> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.next >= Number.MAX_SAFE_INTEGER) {
      this.failure = new E2eeError("bad_state", "record counter exhausted");
      return Promise.reject(this.failure);
    }
    const nonce = recordNonce(this.next);
    this.next += 1;
    const result = this.tail.then(async () => {
      if (this.failure) throw this.failure;
      try {
        return await this.crypto.aesGcmSeal(this.key, nonce, plaintext, this.aad);
      } catch {
        // The counter is spent and its frame will never arrive: the stream is broken.
        this.failure = new E2eeError("seal_failed");
        throw this.failure;
      }
    });
    this.tail = result.then(ignore, ignore);
    return result;
  }

  sealText(text: string): Promise<Uint8Array> {
    return this.seal(utf8Encode(text));
  }
}

/**
 * Receiving half of one direction. Call `open` from the socket's `message`
 * handler, in arrival order and before any await: the counter is taken at the
 * call. The first frame that fails to authenticate kills the opener; that
 * call and every later one reject with `decrypt_failed`, and the socket must
 * be closed.
 */
export class E2eeRecordOpener {
  private next = 0;
  private opened = 0;
  private tail: Promise<void> = Promise.resolve();
  private failure: E2eeError | null = null;

  constructor(
    private readonly crypto: E2eeCrypto,
    private readonly key: Uint8Array,
    private readonly aad: Uint8Array,
  ) {
    requireLength("record key", key, E2EE_RECORD_KEY_BYTES);
    requireLength("transcript", aad, E2EE_TRANSCRIPT_BYTES);
  }

  /** Frames that decrypted so far. This is the `ack` the phone reports. */
  get count(): number {
    return this.opened;
  }

  get failed(): boolean {
    return this.failure !== null;
  }

  open(sealed: Uint8Array): Promise<Uint8Array> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.next >= Number.MAX_SAFE_INTEGER) {
      this.failure = new E2eeError("bad_state", "record counter exhausted");
      return Promise.reject(this.failure);
    }
    const nonce = recordNonce(this.next);
    this.next += 1;
    const result = this.tail.then(async () => {
      if (this.failure) throw this.failure;
      try {
        if (!(sealed instanceof Uint8Array) || sealed.length < E2EE_RECORD_TAG_BYTES) {
          throw new E2eeError("decrypt_failed", "frame shorter than a tag");
        }
        const plaintext = await this.crypto.aesGcmOpen(this.key, nonce, sealed, this.aad);
        this.opened += 1;
        return plaintext;
      } catch {
        this.failure = new E2eeError("decrypt_failed");
        throw this.failure;
      }
    });
    this.tail = result.then(ignore, ignore);
    return result;
  }

  /** `open`, then strict UTF-8. Malformed text also kills the opener. */
  async openText(sealed: Uint8Array): Promise<string> {
    const plaintext = await this.open(sealed);
    try {
      return utf8Decode(plaintext);
    } catch {
      this.failure ??= new E2eeError("decrypt_failed", "frame is not UTF-8");
      throw this.failure;
    }
  }
}

/** An established channel, as one end sees it. */
export interface E2eeSession {
  /** `th`; the AAD of every frame. */
  transcript: Uint8Array;
  /** Frames this end sends. */
  sealer: E2eeRecordSealer;
  /** Frames this end receives. */
  opener: E2eeRecordOpener;
}

export interface E2eeClientHandshakeOptions {
  deviceId: string;
  /** `P` */
  deviceKey: E2eePrivateKey;
  devicePub: Uint8Array;
  /** `D_pub`, as stored at pairing. */
  desktopPub: Uint8Array;
}

export interface E2eeClientHandshake {
  /** Serialized `hs1`: send it as the first text frame. */
  readonly hs1: string;
  /**
   * Consume the desktop's `hs2`. Single use. Nothing is confirmed until the
   * first frame from the desktop decrypts: a desktop without `D` gets this far
   * and then fails there.
   */
  finish(hs2: unknown): Promise<E2eeSession>;
}

/** Phone side: make a fresh ephemeral key and `hs1`. */
export async function startClientHandshake(
  crypto: E2eeCrypto,
  options: E2eeClientHandshakeOptions,
): Promise<E2eeClientHandshake> {
  const { deviceId, deviceKey } = options;
  requireDeviceId(deviceId);
  const devicePub = await crypto.validatePublicKey(options.devicePub);
  const desktopPub = await crypto.validatePublicKey(options.desktopPub);
  const ephemeral = await crypto.generateKeyPair();
  const ecPub = assertPublicKeyShape(ephemeral.publicKey, "ephemeral key");
  let used = false;
  return {
    hs1: serializeE2eeHs1(deviceId, ecPub),
    async finish(hs2: unknown): Promise<E2eeSession> {
      if (used) throw new E2eeError("bad_state", "handshake already finished");
      used = true;
      const { esPub: received } = parseE2eeHs2(hs2);
      const esPub = await crypto.validatePublicKey(received);
      const [dh1, dh2, dh3, transcript] = await Promise.all([
        crypto.ecdh(ephemeral.privateKey, esPub),
        crypto.ecdh(deviceKey, esPub),
        crypto.ecdh(ephemeral.privateKey, desktopPub),
        transcriptHash(crypto, { deviceId, devicePub, desktopPub, ecPub, esPub }),
      ]);
      const keys = await deriveSessionKeys(crypto, dh1, dh2, dh3, transcript);
      dh1.fill(0);
      dh2.fill(0);
      dh3.fill(0);
      return {
        transcript,
        sealer: new E2eeRecordSealer(crypto, keys.c2s, transcript),
        opener: new E2eeRecordOpener(crypto, keys.s2c, transcript),
      };
    },
  };
}

export interface E2eeServerHandshakeOptions {
  /** From `parseE2eeHs1`. */
  hs1: E2eeHs1;
  /**
   * `P_pub` from the stored record for `hs1.deviceId`. The caller has already
   * checked that this record is the one the cookie authenticated.
   */
  devicePub: Uint8Array;
  /** `D` */
  desktopKey: E2eePrivateKey;
  desktopPub: Uint8Array;
}

export interface E2eeServerHandshakeResult {
  /** Serialized `hs2`: send it as a text frame. */
  hs2: string;
  /**
   * Not yet confirmed. Send nothing and accept nothing until the phone's first
   * frame opens: only that proves it holds `P`.
   */
  session: E2eeSession;
}

/** Desktop side: answer a parsed `hs1` with `hs2` and the session. */
export async function respondServerHandshake(
  crypto: E2eeCrypto,
  options: E2eeServerHandshakeOptions,
): Promise<E2eeServerHandshakeResult> {
  const { deviceId } = options.hs1;
  if (!isE2eeDeviceId(deviceId)) throw new E2eeError("bad_handshake", "bad device id");
  if (!hasPublicKeyShape(options.hs1.ecPub)) {
    throw new E2eeError("bad_handshake", "bad public key in handshake");
  }
  const ecPub = await crypto.validatePublicKey(options.hs1.ecPub);
  const devicePub = await crypto.validatePublicKey(options.devicePub);
  const desktopPub = await crypto.validatePublicKey(options.desktopPub);
  const ephemeral = await crypto.generateKeyPair();
  const esPub = assertPublicKeyShape(ephemeral.publicKey, "ephemeral key");
  const [dh1, dh2, dh3, transcript] = await Promise.all([
    crypto.ecdh(ephemeral.privateKey, ecPub),
    crypto.ecdh(ephemeral.privateKey, devicePub),
    crypto.ecdh(options.desktopKey, ecPub),
    transcriptHash(crypto, { deviceId, devicePub, desktopPub, ecPub, esPub }),
  ]);
  const keys = await deriveSessionKeys(crypto, dh1, dh2, dh3, transcript);
  dh1.fill(0);
  dh2.fill(0);
  dh3.fill(0);
  return {
    hs2: serializeE2eeHs2(esPub),
    session: {
      transcript,
      sealer: new E2eeRecordSealer(crypto, keys.s2c, transcript),
      opener: new E2eeRecordOpener(crypto, keys.c2s, transcript),
    },
  };
}

// ── Freshness of input (R5) ─────────────────────────────────────────────────

export type E2eeAckVerdict =
  /** The phone had seen everything the desktop sent up to at most `staleMs` ago. */
  | "fresh"
  /** The oldest frame the phone had not seen was sent more than `staleMs` ago. */
  | "stale"
  /** Not a count, or more frames than the desktop ever sent. */
  | "invalid";

/**
 * Milliseconds on a clock that only moves forward. Freshness, beats and every
 * other "how long ago" must use it: the wall clock can be set back, and a
 * frame sent before the step would then look recent for as long as the step.
 */
export function monotonicNow(): number {
  return performance.now();
}

export interface E2eeFreshnessOptions {
  /** A monotonic clock, in milliseconds. Defaults to `monotonicNow`; never pass the wall clock. */
  now?: () => number;
  staleMs?: number;
}

/**
 * Desktop side of R5. `ack` is how many desktop frames the phone had decrypted
 * when it sent a message, so with counters starting at 0 the frame numbered
 * `ack` is the oldest one it had not seen. If that frame went out more than
 * `staleMs` ago the message was held back somewhere and is refused.
 *
 * Send times are kept as runs of consecutive counters sharing a millisecond
 * and dropped once every frame in a run is past the limit, so memory is
 * bounded by the limit and not by the frame rate.
 */
export class E2eeFreshness {
  private readonly now: () => number;
  private readonly staleMs: number;
  /** Ascending in both fields; a run covers counters up to the next run's first. */
  private runs: { first: number; sentAt: number }[] = [];
  private sentCount = 0;
  /** Counters below this were sent more than `staleMs` before some past `now`. */
  private staleBelow = 0;
  private clock = Number.NEGATIVE_INFINITY;

  constructor(options: E2eeFreshnessOptions = {}) {
    this.now = options.now ?? monotonicNow;
    this.staleMs = options.staleMs ?? E2EE_STALE_ACK_MS;
  }

  /** Frames recorded so far. */
  get sent(): number {
    return this.sentCount;
  }

  /** For tests: how many runs are held. */
  get tracked(): number {
    return this.runs.length;
  }

  /**
   * Record that the frame with this counter is being sent now. Call it once
   * per sealed frame, in order; `counter` must be the sealer's `count` from
   * just before the `seal` call.
   */
  noteSent(counter: number): void {
    if (counter !== this.sentCount) {
      throw new E2eeError("bad_state", "frames must be noted in counter order");
    }
    const now = this.tick();
    const last = this.runs.at(-1);
    if (!last || last.sentAt !== now) this.runs.push({ first: counter, sentAt: now });
    this.sentCount += 1;
    this.prune(now);
  }

  /** Judge the `ack` of a state-changing message that has just been decrypted. */
  check(ack: unknown): E2eeAckVerdict {
    if (typeof ack !== "number" || !Number.isSafeInteger(ack) || ack < 0) return "invalid";
    if (ack > this.sentCount) return "invalid";
    // Nothing is outstanding: the phone was up to date.
    if (ack === this.sentCount) return "fresh";
    const now = this.tick();
    this.prune(now);
    if (ack < this.staleBelow) return "stale";
    let sentAt: number | null = null;
    let lo = 0;
    let hi = this.runs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const run = this.runs.at(mid);
      if (run && run.first <= ack) {
        sentAt = run.sentAt;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (sentAt === null) return "stale";
    return now - sentAt > this.staleMs ? "stale" : "fresh";
  }

  /** A clock that steps backwards must not make old frames look recent. */
  private tick(): number {
    const now = this.now();
    if (now > this.clock) this.clock = now;
    return this.clock;
  }

  private prune(now: number): void {
    let drop = 0;
    while (drop < this.runs.length - 1) {
      const run = this.runs.at(drop);
      const following = this.runs.at(drop + 1);
      if (!run || !following || now - run.sentAt <= this.staleMs) break;
      this.staleBelow = following.first;
      drop += 1;
    }
    if (drop > 0) this.runs.splice(0, drop);
  }
}
