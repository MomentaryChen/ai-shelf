/**
 * `E2eeCrypto` over WebCrypto, for pages in a secure context. Private keys are
 * non-extractable `CryptoKey`s: script on the page can use one but never read
 * it, and IndexedDB stores it as is.
 *
 * WebCrypto has no point decompression, so the one compressed key the phone
 * ever sees (the desktop key in the QR code) goes through `@noble/curves`.
 */
import {
  E2EE_PUBLIC_KEY_BYTES,
  E2EE_RECORD_KEY_BYTES,
  E2EE_RECORD_NONCE_BYTES,
  E2EE_RECORD_TAG_BYTES,
  E2EE_SHARED_SECRET_BYTES,
  E2eeError,
  assertPublicKeyShape,
  compressValidatedPublicKey,
  type E2eeCrypto,
  type E2eeKeyPair,
  type E2eePrivateKey,
} from "../../shared/remote-e2ee.js";
import { nobleDecompressPublicKey, nobleIsValidPublicKey } from "./e2ee-noble.js";

type Subtle = typeof globalThis.crypto.subtle;

const ECDH_P256 = { name: "ECDH", namedCurve: "P-256" } as const;

class WebCryptoPrivateKey {
  constructor(readonly key: CryptoKey) {}
}

/** A `CryptoKey` read back from IndexedDB → handle. It must be an ECDH P-256 private key. */
export function webCryptoPrivateKeyHandle(key: CryptoKey): E2eePrivateKey {
  if (key.type !== "private" || key.algorithm.name !== "ECDH") {
    throw new E2eeError("bad_state", "not an ECDH private key");
  }
  return new WebCryptoPrivateKey(key) as unknown as E2eePrivateKey;
}

/** The `CryptoKey` behind a handle, to put into IndexedDB. */
export function webCryptoPrivateKeyOf(handle: E2eePrivateKey): CryptoKey {
  const value: unknown = handle;
  if (!(value instanceof WebCryptoPrivateKey)) {
    throw new E2eeError("bad_state", "private key belongs to another provider");
  }
  return value.key;
}

/** WebCrypto wants a view over a plain ArrayBuffer; this also detaches from the caller's copy. */
function own(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

function requireAeadSizes(key: Uint8Array, nonce: Uint8Array): void {
  if (key.length !== E2EE_RECORD_KEY_BYTES) throw new E2eeError("bad_length", "bad AES key size");
  if (nonce.length !== E2EE_RECORD_NONCE_BYTES) {
    throw new E2eeError("bad_length", "bad nonce size");
  }
}

export function createWebCryptoE2ee(subtle: Subtle = globalThis.crypto.subtle): E2eeCrypto {
  /**
   * Shape, then the curve, twice over: noble decodes the point, and the
   * browser's own import has to accept it as well.
   */
  async function importPublicKey(publicKey: Uint8Array): Promise<CryptoKey> {
    assertPublicKeyShape(publicKey);
    if (!nobleIsValidPublicKey(publicKey)) {
      throw new E2eeError("bad_public_key", "not a point on P-256");
    }
    try {
      return await subtle.importKey("raw", own(publicKey), ECDH_P256, true, []);
    } catch {
      throw new E2eeError("bad_public_key", "not a point on P-256");
    }
  }

  async function aesKey(key: Uint8Array, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
    return subtle.importKey("raw", own(key), { name: "AES-GCM" }, false, [usage]);
  }

  return {
    name: "webcrypto",

    async generateKeyPair(): Promise<E2eeKeyPair> {
      // extractable = false covers the private key; a public key can always be exported.
      const pair = await subtle.generateKey(ECDH_P256, false, ["deriveBits"]);
      const publicKey = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
      assertPublicKeyShape(publicKey);
      return { privateKey: webCryptoPrivateKeyHandle(pair.privateKey), publicKey };
    },

    async ecdh(privateKey: E2eePrivateKey, peerPublicKey: Uint8Array): Promise<Uint8Array> {
      const key = webCryptoPrivateKeyOf(privateKey);
      const peer = await importPublicKey(peerPublicKey);
      const bits = await subtle.deriveBits(
        { name: "ECDH", public: peer },
        key,
        E2EE_SHARED_SECRET_BYTES * 8,
      );
      return new Uint8Array(bits);
    },

    async hkdf(
      ikm: Uint8Array,
      salt: Uint8Array,
      info: Uint8Array,
      length: number,
    ): Promise<Uint8Array> {
      const key = await subtle.importKey("raw", own(ikm), "HKDF", false, ["deriveBits"]);
      const bits = await subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: own(salt), info: own(info) },
        key,
        length * 8,
      );
      return new Uint8Array(bits);
    },

    async hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
      const hmacKey = await subtle.importKey(
        "raw",
        own(key),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      return new Uint8Array(await subtle.sign("HMAC", hmacKey, own(data)));
    },

    async sha256(data: Uint8Array): Promise<Uint8Array> {
      return new Uint8Array(await subtle.digest("SHA-256", own(data)));
    },

    async aesGcmSeal(
      key: Uint8Array,
      nonce: Uint8Array,
      plaintext: Uint8Array,
      aad: Uint8Array,
    ): Promise<Uint8Array> {
      requireAeadSizes(key, nonce);
      const sealed = await subtle.encrypt(
        {
          name: "AES-GCM",
          iv: own(nonce),
          additionalData: own(aad),
          tagLength: E2EE_RECORD_TAG_BYTES * 8,
        },
        await aesKey(key, "encrypt"),
        own(plaintext),
      );
      return new Uint8Array(sealed);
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
      const cryptoKey = await aesKey(key, "decrypt");
      try {
        const plaintext = await subtle.decrypt(
          {
            name: "AES-GCM",
            iv: own(nonce),
            additionalData: own(aad),
            tagLength: E2EE_RECORD_TAG_BYTES * 8,
          },
          cryptoKey,
          own(sealed),
        );
        return new Uint8Array(plaintext);
      } catch {
        throw new E2eeError("decrypt_failed");
      }
    },

    // eslint-disable-next-line @typescript-eslint/require-await -- the interface is async
    async randomBytes(length: number): Promise<Uint8Array> {
      const out = new Uint8Array(length);
      // getRandomValues refuses more than 65536 bytes a call.
      for (let offset = 0; offset < length; offset += 65_536) {
        globalThis.crypto.getRandomValues(out.subarray(offset, Math.min(length, offset + 65_536)));
      }
      return out;
    },

    async validatePublicKey(publicKey: Uint8Array): Promise<Uint8Array> {
      await importPublicKey(publicKey);
      return publicKey.slice();
    },

    async compressPublicKey(publicKey: Uint8Array): Promise<Uint8Array> {
      await importPublicKey(publicKey);
      return compressValidatedPublicKey(publicKey);
    },

    async decompressPublicKey(compressed: Uint8Array): Promise<Uint8Array> {
      const publicKey = nobleDecompressPublicKey(compressed);
      if (publicKey.length !== E2EE_PUBLIC_KEY_BYTES) throw new E2eeError("bad_public_key");
      await importPublicKey(publicKey);
      return publicKey;
    },
  };
}
