/**
 * `E2eeCrypto` over node:crypto, for the desktop end of remote access.
 * Private keys are `KeyObject`s; the raw scalar leaves this file only through
 * `nodePrivateKeyToRaw`, which exists for the settings store.
 */
import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  ECDH,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type webcrypto,
  type KeyObject,
} from "node:crypto";
import {
  E2EE_COMPRESSED_PUBLIC_KEY_BYTES,
  E2EE_PUBLIC_KEY_BYTES,
  E2EE_RECORD_KEY_BYTES,
  E2EE_RECORD_NONCE_BYTES,
  E2EE_RECORD_TAG_BYTES,
  E2EE_SHARED_SECRET_BYTES,
  E2eeError,
  assertCompressedPublicKeyShape,
  assertPublicKeyShape,
  compressValidatedPublicKey,
  type E2eeCrypto,
  type E2eeKeyPair,
  type E2eePrivateKey,
} from "../../shared/remote-e2ee.js";

type JsonWebKey = webcrypto.JsonWebKey;

const CURVE = "prime256v1";
const SCALAR_BYTES = 32;

class NodePrivateKey {
  constructor(readonly key: KeyObject) {}
}

function wrap(key: KeyObject): E2eePrivateKey {
  return new NodePrivateKey(key) as unknown as E2eePrivateKey;
}

function unwrap(handle: E2eePrivateKey): KeyObject {
  const value: unknown = handle;
  if (!(value instanceof NodePrivateKey)) {
    throw new E2eeError("bad_state", "private key belongs to another provider");
  }
  return value.key;
}

function bytes(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer);
}

function publicJwk(publicKey: Uint8Array): JsonWebKey {
  return {
    kty: "EC",
    crv: "P-256",
    x: Buffer.from(publicKey.subarray(1, 33)).toString("base64url"),
    y: Buffer.from(publicKey.subarray(33, 65)).toString("base64url"),
  };
}

function rawFromJwk(jwk: JsonWebKey): Uint8Array {
  if (typeof jwk.x !== "string" || typeof jwk.y !== "string") {
    throw new E2eeError("bad_public_key", "key has no coordinates");
  }
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  if (x.length !== 32 || y.length !== 32) {
    throw new E2eeError("bad_public_key", "bad coordinate size");
  }
  const out = new Uint8Array(E2EE_PUBLIC_KEY_BYTES);
  out[0] = 0x04;
  out.set(x, 1);
  out.set(y, 33);
  return out;
}

/** Shape check, then the curve check OpenSSL does on import. */
function importPublicKey(publicKey: Uint8Array): KeyObject {
  assertPublicKeyShape(publicKey);
  try {
    // Decoding the point is where OpenSSL rejects coordinates off the curve.
    ECDH.convertKey(publicKey, CURVE, undefined, undefined, "uncompressed");
    return createPublicKey({ key: publicJwk(publicKey), format: "jwk" });
  } catch {
    throw new E2eeError("bad_public_key", "not a point on P-256");
  }
}

/** A stored 32-byte scalar → handle. Throws `bad_length` if it is not a valid key. */
export function nodePrivateKeyFromRaw(scalar: Uint8Array): E2eeKeyPair {
  if (scalar.length !== SCALAR_BYTES) throw new E2eeError("bad_length", "bad private key size");
  try {
    const ecdh = createECDH(CURVE);
    ecdh.setPrivateKey(scalar);
    const publicKey = bytes(ecdh.getPublicKey());
    const jwk: JsonWebKey = {
      ...publicJwk(publicKey),
      d: Buffer.from(scalar).toString("base64url"),
    };
    return { privateKey: wrap(createPrivateKey({ key: jwk, format: "jwk" })), publicKey };
  } catch {
    throw new E2eeError("bad_length", "not a P-256 private key");
  }
}

/** The 32-byte scalar, for `remote-access.json`. Treat the result as a secret. */
export function nodePrivateKeyToRaw(privateKey: E2eePrivateKey): Uint8Array {
  const jwk = unwrap(privateKey).export({ format: "jwk" });
  if (typeof jwk.d !== "string") throw new E2eeError("bad_state", "not a private key");
  const d = Buffer.from(jwk.d, "base64url");
  if (d.length !== SCALAR_BYTES) throw new E2eeError("bad_state", "bad private key size");
  return bytes(d);
}

/** A fresh P-256 key pair, without the promise: the settings store is synchronous. */
export function nodeGenerateKeyPair(): E2eeKeyPair {
  const pair = generateKeyPairSync("ec", { namedCurve: CURVE });
  return {
    privateKey: wrap(pair.privateKey),
    publicKey: rawFromJwk(pair.publicKey.export({ format: "jwk" })),
  };
}

function requireAeadSizes(key: Uint8Array, nonce: Uint8Array): void {
  if (key.length !== E2EE_RECORD_KEY_BYTES) throw new E2eeError("bad_length", "bad AES key size");
  if (nonce.length !== E2EE_RECORD_NONCE_BYTES) {
    throw new E2eeError("bad_length", "bad nonce size");
  }
}

/* eslint-disable @typescript-eslint/require-await -- the interface is async; node:crypto is not */
export const nodeE2eeCrypto: E2eeCrypto = {
  name: "node",

  async generateKeyPair(): Promise<E2eeKeyPair> {
    return nodeGenerateKeyPair();
  },

  async ecdh(privateKey: E2eePrivateKey, peerPublicKey: Uint8Array): Promise<Uint8Array> {
    const publicKey = importPublicKey(peerPublicKey);
    const secret = diffieHellman({ privateKey: unwrap(privateKey), publicKey });
    if (secret.length !== E2EE_SHARED_SECRET_BYTES) {
      throw new E2eeError("bad_length", "unexpected shared secret size");
    }
    return bytes(secret);
  },

  async hkdf(
    ikm: Uint8Array,
    salt: Uint8Array,
    info: Uint8Array,
    length: number,
  ): Promise<Uint8Array> {
    return new Uint8Array(hkdfSync("sha256", ikm, salt, info, length));
  },

  async hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    return bytes(createHmac("sha256", key).update(data).digest());
  },

  async sha256(data: Uint8Array): Promise<Uint8Array> {
    return bytes(createHash("sha256").update(data).digest());
  },

  async aesGcmSeal(
    key: Uint8Array,
    nonce: Uint8Array,
    plaintext: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array> {
    requireAeadSizes(key, nonce);
    const cipher = createCipheriv("aes-256-gcm", key, nonce, {
      authTagLength: E2EE_RECORD_TAG_BYTES,
    });
    cipher.setAAD(aad);
    return bytes(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
  },

  async aesGcmOpen(
    key: Uint8Array,
    nonce: Uint8Array,
    sealed: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array> {
    requireAeadSizes(key, nonce);
    if (sealed.length < E2EE_RECORD_TAG_BYTES) {
      throw new E2eeError("decrypt_failed", "frame shorter than a tag");
    }
    const split = sealed.length - E2EE_RECORD_TAG_BYTES;
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, {
      authTagLength: E2EE_RECORD_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(split));
    try {
      return bytes(Buffer.concat([decipher.update(sealed.subarray(0, split)), decipher.final()]));
    } catch {
      throw new E2eeError("decrypt_failed");
    }
  },

  async randomBytes(length: number): Promise<Uint8Array> {
    return bytes(randomBytes(length));
  },

  async validatePublicKey(publicKey: Uint8Array): Promise<Uint8Array> {
    importPublicKey(publicKey);
    return publicKey.slice();
  },

  async compressPublicKey(publicKey: Uint8Array): Promise<Uint8Array> {
    importPublicKey(publicKey);
    return compressValidatedPublicKey(publicKey);
  },

  async decompressPublicKey(compressed: Uint8Array): Promise<Uint8Array> {
    assertCompressedPublicKeyShape(compressed);
    let out: Uint8Array;
    try {
      out = bytes(
        ECDH.convertKey(compressed, CURVE, undefined, undefined, "uncompressed") as Buffer,
      );
    } catch {
      throw new E2eeError("bad_public_key", "not a point on P-256");
    }
    if (compressed.length !== E2EE_COMPRESSED_PUBLIC_KEY_BYTES) {
      throw new E2eeError("bad_public_key");
    }
    return assertPublicKeyShape(out);
  },
};
/* eslint-enable @typescript-eslint/require-await */
