/**
 * `E2eeCrypto` over the noble packages, for pages opened over plain HTTP on
 * the local network, where `crypto.subtle` does not exist. Private keys are
 * raw bytes here: nothing in an insecure context can hold them any better.
 * Randomness still comes from `crypto.getRandomValues`, which insecure
 * contexts do have.
 */
import { gcm } from "@noble/ciphers/aes.js";
import { p256 } from "@noble/curves/nist.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  E2EE_RECORD_KEY_BYTES,
  E2EE_RECORD_NONCE_BYTES,
  E2EE_RECORD_TAG_BYTES,
  E2eeError,
  assertCompressedPublicKeyShape,
  assertPublicKeyShape,
  compressValidatedPublicKey,
  type E2eeCrypto,
  type E2eeKeyPair,
  type E2eePrivateKey,
} from "../../shared/remote-e2ee.js";

const SCALAR_BYTES = 32;

class NoblePrivateKey {
  constructor(readonly scalar: Uint8Array) {}
}

function unwrap(handle: E2eePrivateKey): Uint8Array {
  const value: unknown = handle;
  if (!(value instanceof NoblePrivateKey)) {
    throw new E2eeError("bad_state", "private key belongs to another provider");
  }
  return value.scalar;
}

/** A stored 32-byte scalar → handle. Throws `bad_length` if it is not a valid key. */
export function noblePrivateKeyFromRaw(scalar: Uint8Array): E2eeKeyPair {
  if (scalar.length !== SCALAR_BYTES || !p256.utils.isValidSecretKey(scalar)) {
    throw new E2eeError("bad_length", "not a P-256 private key");
  }
  const copy = scalar.slice();
  return {
    privateKey: new NoblePrivateKey(copy) as unknown as E2eePrivateKey,
    publicKey: p256.getPublicKey(copy, false),
  };
}

/** The 32-byte scalar, for IndexedDB. Treat the result as a secret. */
export function noblePrivateKeyToRaw(privateKey: E2eePrivateKey): Uint8Array {
  return unwrap(privateKey).slice();
}

/** Shape check, then decode the point: noble rejects coordinates off the curve. */
function checkPublicKey(publicKey: Uint8Array): void {
  assertPublicKeyShape(publicKey);
  try {
    p256.Point.fromBytes(publicKey).assertValidity();
  } catch {
    throw new E2eeError("bad_public_key", "not a point on P-256");
  }
}

/** 33 bytes → 65 bytes. Shared with the WebCrypto provider, which cannot decompress. */
export function nobleDecompressPublicKey(compressed: Uint8Array): Uint8Array {
  assertCompressedPublicKeyShape(compressed);
  try {
    const point = p256.Point.fromBytes(compressed);
    point.assertValidity();
    return assertPublicKeyShape(point.toBytes(false));
  } catch {
    throw new E2eeError("bad_public_key", "not a point on P-256");
  }
}

/** True when 65 bytes starting 0x04 are a point on P-256. */
export function nobleIsValidPublicKey(publicKey: Uint8Array): boolean {
  try {
    checkPublicKey(publicKey);
    return true;
  } catch {
    return false;
  }
}

function requireAeadSizes(key: Uint8Array, nonce: Uint8Array): void {
  if (key.length !== E2EE_RECORD_KEY_BYTES) throw new E2eeError("bad_length", "bad AES key size");
  if (nonce.length !== E2EE_RECORD_NONCE_BYTES) {
    throw new E2eeError("bad_length", "bad nonce size");
  }
}

function random(length: number): Uint8Array {
  const out = new Uint8Array(length);
  // getRandomValues refuses more than 65536 bytes a call.
  for (let offset = 0; offset < length; offset += 65_536) {
    globalThis.crypto.getRandomValues(out.subarray(offset, Math.min(length, offset + 65_536)));
  }
  return out;
}

/* eslint-disable @typescript-eslint/require-await -- the interface is async; noble is not */
export const nobleE2eeCrypto: E2eeCrypto = {
  name: "noble",

  async generateKeyPair(): Promise<E2eeKeyPair> {
    let scalar = random(SCALAR_BYTES);
    // Rejection sampling: all but about 2^-32 of draws are a valid scalar.
    while (!p256.utils.isValidSecretKey(scalar)) scalar = random(SCALAR_BYTES);
    return noblePrivateKeyFromRaw(scalar);
  },

  async ecdh(privateKey: E2eePrivateKey, peerPublicKey: Uint8Array): Promise<Uint8Array> {
    checkPublicKey(peerPublicKey);
    // Compressed result is 0x02/0x03 || X; the secret is X.
    return p256.getSharedSecret(unwrap(privateKey), peerPublicKey, true).slice(1);
  },

  async hkdf(
    ikm: Uint8Array,
    salt: Uint8Array,
    info: Uint8Array,
    length: number,
  ): Promise<Uint8Array> {
    return hkdf(sha256, ikm, salt, info, length);
  },

  async hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    return hmac(sha256, key, data);
  },

  async sha256(data: Uint8Array): Promise<Uint8Array> {
    return sha256(data);
  },

  async aesGcmSeal(
    key: Uint8Array,
    nonce: Uint8Array,
    plaintext: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array> {
    requireAeadSizes(key, nonce);
    return gcm(key, nonce, aad).encrypt(plaintext);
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
    try {
      return gcm(key, nonce, aad).decrypt(sealed);
    } catch {
      throw new E2eeError("decrypt_failed");
    }
  },

  async randomBytes(length: number): Promise<Uint8Array> {
    return random(length);
  },

  async validatePublicKey(publicKey: Uint8Array): Promise<Uint8Array> {
    checkPublicKey(publicKey);
    return publicKey.slice();
  },

  async compressPublicKey(publicKey: Uint8Array): Promise<Uint8Array> {
    checkPublicKey(publicKey);
    return compressValidatedPublicKey(publicKey);
  },

  async decompressPublicKey(compressed: Uint8Array): Promise<Uint8Array> {
    return nobleDecompressPublicKey(compressed);
  },
};
/* eslint-enable @typescript-eslint/require-await */
