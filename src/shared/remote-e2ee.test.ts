import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  nodeE2eeCrypto,
  nodePrivateKeyFromRaw,
  nodePrivateKeyToRaw,
} from "../electron/remote/e2ee-node.js";
import {
  nobleE2eeCrypto,
  noblePrivateKeyFromRaw,
  noblePrivateKeyToRaw,
} from "../remote-web/lib/e2ee-noble.js";
import {
  createWebCryptoE2ee,
  webCryptoPrivateKeyHandle,
  webCryptoPrivateKeyOf,
} from "../remote-web/lib/e2ee-webcrypto.js";
import {
  E2EE_MAX_HANDSHAKE_CHARS,
  E2EE_STALE_ACK_MS,
  E2eeError,
  E2eeFreshness,
  E2eeRecordOpener,
  E2eeRecordSealer,
  base64UrlDecode,
  base64UrlDecodeExact,
  base64UrlEncode,
  concatBytes,
  constantTimeEqual,
  derivePairingKeys,
  deriveSessionKeys,
  lengthPrefixed,
  pairCommit,
  pairDoneTag,
  pairPollTag,
  pairSas,
  pairStartTag,
  parseE2eeHs1,
  parseE2eeHs2,
  recordNonce,
  respondServerHandshake,
  sasEquals,
  serializeE2eeHs1,
  serializeE2eeHs2,
  startClientHandshake,
  transcriptHash,
  utf8Decode,
  utf8Encode,
  verifyPairCommit,
  verifyPairDoneTag,
  verifyPairPollTag,
  verifyPairStartTag,
  type E2eeCrypto,
  type E2eeErrorCode,
  type E2eeKeyPair,
  type E2eePairStartFields,
  type E2eeSession,
} from "./remote-e2ee.js";

// ── Known answers ───────────────────────────────────────────────────────────
// Generated once with a standalone node:crypto script that does not import
// this module: it spells every formula out from docs/design/remote-e2ee.md.

const KEYS = {
  P: {
    d: "1112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f30",
    pub: "044c6336e3b8b3de771b613a1c7a1734834cd69c1a4f5ffecb240c63bc0ddb1574f6896c5d14ca44e0037791c2300333259a71b901e5258575d107e5b8ac48b424",
    compressed: "024c6336e3b8b3de771b613a1c7a1734834cd69c1a4f5ffecb240c63bc0ddb1574",
  },
  D: {
    d: "4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60",
    pub: "04261efbd3550cf068ef013ed7366ba32f5d6fe557b4b2abce8ade58cba168a55e1788a0b29a56a6abec4084c0c96bd3dcbca6b507f35dbea9e985708479d8bdc9",
    compressed: "03261efbd3550cf068ef013ed7366ba32f5d6fe557b4b2abce8ade58cba168a55e",
  },
  EC: {
    d: "7172737475767778797a7b7c7d7e7f808182838485868788898a8b8c8d8e8f90",
    pub: "048ab547c60e31c0032115c895ddeed6d8319b5da62e4a92ded1df03a879b190cdc501aafa10c3d2cf4566c6c53667b9626d12e97ed229ce90b8ca29a06427dd58",
    compressed: "028ab547c60e31c0032115c895ddeed6d8319b5da62e4a92ded1df03a879b190cd",
  },
  ES: {
    d: "a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0",
    pub: "04ad137f7ef829eef8a8571bf4d307664ea8e024e05bda4e26da8f7ae884456058a88e48c9a1d9386471f13f2559758edc4bc1e11394eb415d63e2d33e4d38519d",
    compressed: "03ad137f7ef829eef8a8571bf4d307664ea8e024e05bda4e26da8f7ae884456058",
  },
} as const;
type KeyName = keyof typeof KEYS;

const ECDH = {
  dh1: "bf7ed7339dca7172199a8f2ba34469f11df5a5bcf3cdfe146526abfca9b90150",
  dh2: "345c1ac1a3391caeebefb323d59d33c10520fb556f51e44225374d142c7037dd",
  dh3: "2a4c4b797ff8235ece2b5335eaac78b78721f7a05c0ab4117b603aec65f75d58",
} as const;

const HKDF = [
  {
    ikm: "000102030405060708090a0b0c0d0e0f101112131415",
    salt: "202122232425262728292a2b2c",
    info: "f0f1f2f3f4f5f6f7f8f9",
    length: 42,
    okm: "685248676a3e1e870dcf990466b61b7d474bfadf46fa9bbd5f2efde61a9c5dedfba80132101580ceef8d",
  },
  {
    ikm: "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60",
    salt: "",
    info: "696e666f",
    length: 64,
    okm: "9cc39579b76d46e3dda3c430ac8e71df6fb3330fbd0eaded356c2414745b5e8347848a8b2a58ed46c6698ba13fadd997665d42f3cb29430d8f2afe5601f65cc8",
  },
  {
    ikm: "090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728",
    salt: "030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122",
    info: "",
    length: 4,
    okm: "39ee8a3a",
  },
] as const;

const HMAC = {
  key: "05060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f2021222324",
  data: "61697368656c6620686d616320766563746f72",
  mac: "eebc4968b49e3ad7b4aa7afd64bf7ff976d2621d715717ca8e1450c8adab2f7b",
} as const;

const SHA256 = {
  data: "61697368656c662073686120766563746f72",
  digest: "538c72bad118787ac7e28f554f7e818e30570a05db8880c06920d8678b959dc1",
} as const;

const GCM = [
  {
    key: "303132333435363738393a3b3c3d3e3f404142434445464748494a4b4c4d4e4f",
    nonce: "000102030405060708090a0b",
    plaintext: "68656c6c6f2067636d",
    aad: "0708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20212223242526",
    sealed: "073074d8757aecaa5f8429bc1b3e49649466f87c3afac69273",
  },
  {
    key: "3132333435363738393a3b3c3d3e3f404142434445464748494a4b4c4d4e4f50",
    nonce: "000000000000000000000001",
    plaintext: "",
    aad: "",
    sealed: "af7fb9329b6f070f205a55a10624318c",
  },
] as const;

const PAIRING = {
  secret: "c0c1c2c3c4c5c6c7c8c9cacbcccdcecfd0d1d2d3d4d5d6d7d8d9dadbdcdddedf",
  np: "505152535455565758595a5b5c5d5e5f606162636465666768696a6b6c6d6e6f",
  nd: "909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaf",
  deviceName: "Pixel 8 📱",
  deviceId: "dev_Abc-123",
  pairId: "8f408e716a136001d7e88652e25455ab",
  authKey: "24a135760abad9d7fcd51fb00318c4803f7adfccbf00f1ad7b612203189cd3bf",
  commit: "4467887394bc074ba5fe105000ef00ac2f3dcc72fce5905fe65860be7e5a19fb",
  startTag: "4b1217dbf48ff5a7a030fac86ca2d2c1a6c25365e207ac9adb6921faafa03afd",
  pollTag: "7458f59cc9991806e3f53bb5de1a4b8e9f7a34807eb87ed1f7c210787aa64f51",
  doneTag: "f58db92f46dd550d02327e92ed4916171f3dd0fc741733139e6635339f642961",
  sas: "023209",
} as const;

const SESSION = {
  transcript: "365636112e1354881c93ba2e5f0715e693234f05b2af05a2cc3900cbb4a99437",
  c2s: "6172fec3404e4c0b87f6c494c447fb9b5a835c7ec3ee492a6897a093a2ecbbbe",
  s2c: "1e5004706f5850022cebba77cd16fb1e782c33dea1513dddde0073fb89c0537a",
  c2sFrame0Text: '{"t":"hello","v":2}',
  c2sFrame0: "280508bafaae51ae339a66717b1f402298ad2e58be958a29d996e2ac41119df1c82956",
  c2sFrame1Text: '{"t":"beat","n":1}',
  c2sFrame1: "73bc1ccd05b1d1c10588564c7bb626f038cbf8c6b00c1f854067524dc91da65be93b",
  s2cFrame0Text: '{"t":"welcome"}',
  s2cFrame0: "b378cdfcf945ffe4ee38f2f8826a197a4c438cd6036ddb465409d7c7c7faea",
} as const;

// ── Helpers ─────────────────────────────────────────────────────────────────

function unhex(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, "hex"));
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function pub(name: KeyName): Uint8Array {
  return unhex(KEYS[name].pub);
}

interface Provider {
  crypto: E2eeCrypto;
  /** A handle for one of the fixed test keys. */
  fixedKey(name: KeyName): Promise<E2eeKeyPair>;
}

const webCrypto = createWebCryptoE2ee();

const PROVIDERS: readonly Provider[] = [
  {
    crypto: nodeE2eeCrypto,
    fixedKey: (name) => Promise.resolve(nodePrivateKeyFromRaw(unhex(KEYS[name].d))),
  },
  {
    crypto: webCrypto,
    async fixedKey(name) {
      const publicKey = pub(name);
      const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
      const key = await globalThis.crypto.subtle.importKey(
        "jwk",
        {
          kty: "EC",
          crv: "P-256",
          d: b64(unhex(KEYS[name].d)),
          x: b64(publicKey.subarray(1, 33)),
          y: b64(publicKey.subarray(33, 65)),
        },
        { name: "ECDH", namedCurve: "P-256" },
        false,
        ["deriveBits"],
      );
      return { privateKey: webCryptoPrivateKeyHandle(key), publicKey };
    },
  },
  {
    crypto: nobleE2eeCrypto,
    fixedKey: (name) => Promise.resolve(noblePrivateKeyFromRaw(unhex(KEYS[name].d))),
  },
];

/** The same provider, but its next key pairs are the given fixed ones. */
function withEphemerals(provider: Provider, names: KeyName[]): E2eeCrypto {
  const queue = [...names];
  return {
    ...provider.crypto,
    generateKeyPair: () => {
      const name = queue.shift();
      if (!name) throw new Error("no fixed ephemeral left");
      return provider.fixedKey(name);
    },
  };
}

async function rejectsWith(promise: Promise<unknown>, code: E2eeErrorCode): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof E2eeError, `expected E2eeError, got ${String(err)}`);
    assert.equal(err.code, code);
    return true;
  });
}

function throwsWith(fn: () => unknown, code: E2eeErrorCode): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof E2eeError, `expected E2eeError, got ${String(err)}`);
    assert.equal(err.code, code);
    return true;
  });
}

const DEVICE_ID = PAIRING.deviceId;

interface Established {
  client: E2eeSession;
  server: E2eeSession;
}

/** A full handshake with fresh keys: `phone` plays the phone, `desktop` the desktop. */
async function establish(phone: E2eeCrypto, desktop: E2eeCrypto): Promise<Established> {
  const device = await phone.generateKeyPair();
  const identity = await desktop.generateKeyPair();
  const handshake = await startClientHandshake(phone, {
    deviceId: DEVICE_ID,
    deviceKey: device.privateKey,
    devicePub: device.publicKey,
    desktopPub: identity.publicKey,
  });
  const answer = await respondServerHandshake(desktop, {
    hs1: parseE2eeHs1(handshake.hs1),
    devicePub: device.publicKey,
    desktopKey: identity.privateKey,
    desktopPub: identity.publicKey,
  });
  return { client: await handshake.finish(answer.hs2), server: answer.session };
}

// ── Encoding ────────────────────────────────────────────────────────────────

describe("e2ee encoding helpers", () => {
  it("round-trips base64url at every length", () => {
    for (let length = 0; length < 70; length++) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + length) & 0xff);
      const text = base64UrlEncode(bytes);
      assert.equal(text, Buffer.from(bytes).toString("base64url"));
      assert.deepEqual(base64UrlDecode(text), bytes);
    }
  });

  it("rejects padding, the standard alphabet, stray bits and bad lengths", () => {
    for (const bad of ["AA==", "A", "AAAAA", "+/8", "AA A", "AB", "AAB", "é", "AA\n"]) {
      throwsWith(() => base64UrlDecode(bad), "bad_encoding");
    }
    assert.deepEqual(base64UrlDecode("AA"), new Uint8Array([0]));
    assert.deepEqual(base64UrlDecode(""), new Uint8Array(0));
  });

  it("decodes an exact size or nothing", () => {
    const text = base64UrlEncode(pub("P"));
    assert.deepEqual(base64UrlDecodeExact(text, 65), pub("P"));
    assert.equal(base64UrlDecodeExact(text, 64), null);
    assert.equal(base64UrlDecodeExact(`${text}A`, 65), null);
    assert.equal(base64UrlDecodeExact(text.slice(1), 65), null);
    assert.equal(base64UrlDecodeExact(42, 65), null);
    assert.equal(base64UrlDecodeExact(`${text.slice(0, -1)}=`, 65), null);
  });

  it("length-prefixes with u16be", () => {
    assert.deepEqual(lengthPrefixed(new Uint8Array(0)), new Uint8Array([0, 0]));
    assert.deepEqual(lengthPrefixed("é"), new Uint8Array([0, 2, 0xc3, 0xa9]));
    const long = lengthPrefixed(new Uint8Array(0x1234));
    assert.equal(long.length, 0x1234 + 2);
    assert.deepEqual(long.subarray(0, 2), new Uint8Array([0x12, 0x34]));
    assert.equal(lengthPrefixed(new Uint8Array(0xffff)).length, 0xffff + 2);
    throwsWith(() => lengthPrefixed(new Uint8Array(0x10000)), "bad_length");
  });

  it("keeps neighbouring fields apart", () => {
    const a = concatBytes(lengthPrefixed("ab"), lengthPrefixed("c"));
    const b = concatBytes(lengthPrefixed("a"), lengthPrefixed("bc"));
    assert.notDeepEqual(a, b);
  });

  it("compares in constant time, by content", () => {
    assert.equal(constantTimeEqual(unhex("00ff10"), unhex("00ff10")), true);
    assert.equal(constantTimeEqual(unhex("00ff10"), unhex("00ff11")), false);
    assert.equal(constantTimeEqual(unhex("80ff10"), unhex("00ff10")), false);
    assert.equal(constantTimeEqual(unhex("00ff"), unhex("00ff10")), false);
    assert.equal(constantTimeEqual(new Uint8Array(0), new Uint8Array(0)), true);
  });

  it("builds the record nonce from the counter", () => {
    assert.equal(hex(recordNonce(0)), "000000000000000000000000");
    assert.equal(hex(recordNonce(1)), "000000000000000000000001");
    assert.equal(hex(recordNonce(0xffff_ffff)), "0000000000000000ffffffff");
    assert.equal(hex(recordNonce(4_294_967_298)), "000000000000000100000002");
    assert.equal(hex(recordNonce(Number.MAX_SAFE_INTEGER)), "00000000001fffffffffffff");
    throwsWith(() => recordNonce(-1), "bad_state");
    throwsWith(() => recordNonce(1.5), "bad_state");
    throwsWith(() => recordNonce(Number.MAX_SAFE_INTEGER + 1), "bad_state");
  });

  it("decodes only well-formed UTF-8", () => {
    assert.equal(utf8Decode(utf8Encode("héllo 📱")), "héllo 📱");
    throwsWith(() => utf8Decode(unhex("c328")), "bad_encoding");
  });

  it("compares typed codes strictly", () => {
    assert.equal(sasEquals("023209", "023209"), true);
    assert.equal(sasEquals("023209", "023208"), false);
    assert.equal(sasEquals("023209", "23209"), false);
    assert.equal(sasEquals("023209", " 023209"), false);
    assert.equal(sasEquals("023209", "０２３２０９"), false);
    assert.equal(sasEquals("", ""), false);
  });
});

// ── Per-provider primitives and known answers ───────────────────────────────

for (const provider of PROVIDERS) {
  const { crypto } = provider;

  describe(`e2ee known answers: ${crypto.name}`, () => {
    it("ECDH with fixed keys, from both ends", async () => {
      const P = await provider.fixedKey("P");
      const D = await provider.fixedKey("D");
      const EC = await provider.fixedKey("EC");
      const ES = await provider.fixedKey("ES");
      for (const name of ["P", "D", "EC", "ES"] as const) {
        assert.equal(hex((await provider.fixedKey(name)).publicKey), KEYS[name].pub);
      }
      assert.equal(hex(await crypto.ecdh(EC.privateKey, pub("ES"))), ECDH.dh1);
      assert.equal(hex(await crypto.ecdh(ES.privateKey, pub("EC"))), ECDH.dh1);
      assert.equal(hex(await crypto.ecdh(P.privateKey, pub("ES"))), ECDH.dh2);
      assert.equal(hex(await crypto.ecdh(ES.privateKey, pub("P"))), ECDH.dh2);
      assert.equal(hex(await crypto.ecdh(EC.privateKey, pub("D"))), ECDH.dh3);
      assert.equal(hex(await crypto.ecdh(D.privateKey, pub("EC"))), ECDH.dh3);
    });

    it("HKDF-SHA-256", async () => {
      for (const v of HKDF) {
        const okm = await crypto.hkdf(unhex(v.ikm), unhex(v.salt), unhex(v.info), v.length);
        assert.equal(hex(okm), v.okm);
      }
    });

    it("HKDF-SHA-256, RFC 5869 test case 1", async () => {
      const okm = await crypto.hkdf(
        unhex("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b"),
        unhex("000102030405060708090a0b0c"),
        unhex("f0f1f2f3f4f5f6f7f8f9"),
        42,
      );
      assert.equal(
        hex(okm),
        "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
      );
    });

    it("HMAC-SHA-256 and SHA-256", async () => {
      assert.equal(hex(await crypto.hmac(unhex(HMAC.key), unhex(HMAC.data))), HMAC.mac);
      assert.equal(hex(await crypto.sha256(unhex(SHA256.data))), SHA256.digest);
      assert.equal(
        hex(await crypto.sha256(new Uint8Array(0))),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      );
    });

    it("AES-256-GCM seal and open", async () => {
      for (const v of GCM) {
        const args = [unhex(v.key), unhex(v.nonce)] as const;
        const sealed = await crypto.aesGcmSeal(...args, unhex(v.plaintext), unhex(v.aad));
        assert.equal(hex(sealed), v.sealed);
        const opened = await crypto.aesGcmOpen(...args, unhex(v.sealed), unhex(v.aad));
        assert.equal(hex(opened), v.plaintext);
      }
    });

    it("AES-256-GCM refuses a changed tag, body, nonce, key or AAD", async () => {
      const v = GCM[0];
      const key = unhex(v.key);
      const nonce = unhex(v.nonce);
      const aad = unhex(v.aad);
      const sealed = unhex(v.sealed);
      const flip = (bytes: Uint8Array, index: number) => {
        const copy = bytes.slice();
        copy[index] = (copy[index] ?? 0) ^ 0x01;
        return copy;
      };
      await rejectsWith(crypto.aesGcmOpen(key, nonce, flip(sealed, 0), aad), "decrypt_failed");
      await rejectsWith(
        crypto.aesGcmOpen(key, nonce, flip(sealed, sealed.length - 1), aad),
        "decrypt_failed",
      );
      await rejectsWith(crypto.aesGcmOpen(key, flip(nonce, 11), sealed, aad), "decrypt_failed");
      await rejectsWith(crypto.aesGcmOpen(flip(key, 0), nonce, sealed, aad), "decrypt_failed");
      await rejectsWith(crypto.aesGcmOpen(key, nonce, sealed, flip(aad, 5)), "decrypt_failed");
      await rejectsWith(
        crypto.aesGcmOpen(key, nonce, sealed.subarray(0, sealed.length - 1), aad),
        "decrypt_failed",
      );
      await rejectsWith(
        crypto.aesGcmOpen(key, nonce, sealed.subarray(0, 15), aad),
        "decrypt_failed",
      );
      await rejectsWith(crypto.aesGcmOpen(key, nonce, new Uint8Array(0), aad), "decrypt_failed");
    });

    it("AES-256-GCM insists on a 32-byte key and a 12-byte nonce", async () => {
      const aad = new Uint8Array(0);
      const data = new Uint8Array(20);
      await rejectsWith(
        crypto.aesGcmSeal(new Uint8Array(16), new Uint8Array(12), data, aad),
        "bad_length",
      );
      await rejectsWith(
        crypto.aesGcmSeal(new Uint8Array(32), new Uint8Array(16), data, aad),
        "bad_length",
      );
      await rejectsWith(
        crypto.aesGcmOpen(new Uint8Array(16), new Uint8Array(12), data, aad),
        "bad_length",
      );
      await rejectsWith(
        crypto.aesGcmOpen(new Uint8Array(32), new Uint8Array(8), data, aad),
        "bad_length",
      );
    });

    it("compresses and decompresses public keys", async () => {
      for (const name of ["P", "D", "EC", "ES"] as const) {
        const compressed = await crypto.compressPublicKey(pub(name));
        assert.equal(hex(compressed), KEYS[name].compressed);
        assert.equal(hex(await crypto.decompressPublicKey(compressed)), KEYS[name].pub);
      }
    });

    it("generates distinct, valid key pairs that agree", async () => {
      const a = await crypto.generateKeyPair();
      const b = await crypto.generateKeyPair();
      assert.equal(a.publicKey.length, 65);
      assert.equal(a.publicKey[0], 0x04);
      assert.notDeepEqual(a.publicKey, b.publicKey);
      assert.deepEqual(await crypto.validatePublicKey(a.publicKey), a.publicKey);
      const ab = await crypto.ecdh(a.privateKey, b.publicKey);
      assert.equal(ab.length, 32);
      assert.deepEqual(ab, await crypto.ecdh(b.privateKey, a.publicKey));
    });

    it("returns random bytes of the asked size", async () => {
      assert.equal((await crypto.randomBytes(0)).length, 0);
      const a = await crypto.randomBytes(32);
      const b = await crypto.randomBytes(32);
      assert.equal(a.length, 32);
      assert.notDeepEqual(a, b);
      assert.equal((await crypto.randomBytes(70_000)).length, 70_000);
    });

    it("rejects malformed, compressed and off-curve public keys", async () => {
      const good = pub("P");
      const offCurve = good.slice();
      offCurve[64] = (offCurve[64] ?? 0) ^ 0x01;
      const wrongPrefix = good.slice();
      wrongPrefix[0] = 0x05;
      const hybrid = good.slice();
      hybrid[0] = 0x06;
      const zeros = new Uint8Array(65);
      zeros[0] = 0x04;
      // x = p is not a field element, whatever y says.
      const xIsP = concatBytes(
        unhex("04ffffffff00000001000000000000000000000000ffffffffffffffffffffffff"),
        good.subarray(33),
      );
      const bad: Uint8Array[] = [
        offCurve,
        wrongPrefix,
        hybrid,
        zeros,
        xIsP,
        unhex(KEYS.P.compressed),
        good.subarray(0, 64),
        concatBytes(good, new Uint8Array(1)),
        new Uint8Array(0),
        new Uint8Array([0x00]),
      ];
      const own = await crypto.generateKeyPair();
      for (const key of bad) {
        await rejectsWith(crypto.validatePublicKey(key), "bad_public_key");
        await rejectsWith(crypto.ecdh(own.privateKey, key), "bad_public_key");
        await rejectsWith(crypto.compressPublicKey(key), "bad_public_key");
      }
    });

    it("rejects compressed keys that are not points", async () => {
      // About half of all x values have no point; take the first small one node refuses.
      let notOnCurve: Uint8Array | null = null;
      for (let x = 0; x < 64 && !notOnCurve; x++) {
        const candidate = new Uint8Array(33);
        candidate[0] = 0x02;
        candidate[32] = x;
        try {
          await nodeE2eeCrypto.decompressPublicKey(candidate);
        } catch {
          notOnCurve = candidate;
        }
      }
      assert.ok(notOnCurve, "no x without a point among 0..63");
      await rejectsWith(crypto.decompressPublicKey(notOnCurve), "bad_public_key");
      await rejectsWith(crypto.decompressPublicKey(pub("P")), "bad_public_key");
      await rejectsWith(crypto.decompressPublicKey(new Uint8Array(33)), "bad_public_key");
      await rejectsWith(
        crypto.decompressPublicKey(unhex(KEYS.P.compressed).subarray(0, 32)),
        "bad_public_key",
      );
    });

    it("does not accept another provider's private key", async () => {
      const other = PROVIDERS.find((p) => p.crypto !== crypto);
      assert.ok(other);
      const foreign = await other.crypto.generateKeyPair();
      await rejectsWith(crypto.ecdh(foreign.privateKey, pub("P")), "bad_state");
    });

    it("pairing derivations", async () => {
      const { pairId, authKey } = await derivePairingKeys(crypto, unhex(PAIRING.secret));
      assert.equal(hex(pairId), PAIRING.pairId);
      assert.equal(hex(authKey), PAIRING.authKey);
      const commit = await pairCommit(crypto, pub("P"), unhex(PAIRING.np));
      assert.equal(hex(commit), PAIRING.commit);
      const start = await pairStartTag(crypto, authKey, {
        pairId,
        commit,
        deviceName: PAIRING.deviceName,
        desktopPub: pub("D"),
      });
      assert.equal(hex(start), PAIRING.startTag);
      const poll = await pairPollTag(crypto, authKey, { pairId, devicePub: pub("P") });
      assert.equal(hex(poll), PAIRING.pollTag);
      const done = await pairDoneTag(crypto, authKey, {
        pairId,
        devicePub: pub("P"),
        desktopPub: pub("D"),
        deviceId: PAIRING.deviceId,
      });
      assert.equal(hex(done), PAIRING.doneTag);
      const sas = await pairSas(crypto, authKey, {
        devicePub: pub("P"),
        desktopPub: pub("D"),
        np: unhex(PAIRING.np),
        nd: unhex(PAIRING.nd),
      });
      assert.equal(sas, PAIRING.sas);
    });

    it("transcript hash and session keys", async () => {
      const transcript = await transcriptHash(crypto, {
        deviceId: DEVICE_ID,
        devicePub: pub("P"),
        desktopPub: pub("D"),
        ecPub: pub("EC"),
        esPub: pub("ES"),
      });
      assert.equal(hex(transcript), SESSION.transcript);
      const keys = await deriveSessionKeys(
        crypto,
        unhex(ECDH.dh1),
        unhex(ECDH.dh2),
        unhex(ECDH.dh3),
        transcript,
      );
      assert.equal(hex(keys.c2s), SESSION.c2s);
      assert.equal(hex(keys.s2c), SESSION.s2c);
    });

    it("a handshake with fixed keys yields the known keys and frames", async () => {
      const P = await provider.fixedKey("P");
      const D = await provider.fixedKey("D");
      const handshake = await startClientHandshake(withEphemerals(provider, ["EC"]), {
        deviceId: DEVICE_ID,
        deviceKey: P.privateKey,
        devicePub: P.publicKey,
        desktopPub: D.publicKey,
      });
      assert.deepEqual(JSON.parse(handshake.hs1), {
        t: "hs1",
        v: 2,
        deviceId: DEVICE_ID,
        ec: base64UrlEncode(pub("EC")),
      });
      const answer = await respondServerHandshake(withEphemerals(provider, ["ES"]), {
        hs1: parseE2eeHs1(handshake.hs1),
        devicePub: P.publicKey,
        desktopKey: D.privateKey,
        desktopPub: D.publicKey,
      });
      assert.deepEqual(JSON.parse(answer.hs2), { t: "hs2", es: base64UrlEncode(pub("ES")) });
      const client = await handshake.finish(answer.hs2);
      assert.equal(hex(client.transcript), SESSION.transcript);
      assert.equal(hex(answer.session.transcript), SESSION.transcript);

      assert.equal(hex(await client.sealer.sealText(SESSION.c2sFrame0Text)), SESSION.c2sFrame0);
      assert.equal(hex(await client.sealer.sealText(SESSION.c2sFrame1Text)), SESSION.c2sFrame1);
      assert.equal(
        hex(await answer.session.sealer.sealText(SESSION.s2cFrame0Text)),
        SESSION.s2cFrame0,
      );
      assert.equal(
        await answer.session.opener.openText(unhex(SESSION.c2sFrame0)),
        SESSION.c2sFrame0Text,
      );
      assert.equal(
        await answer.session.opener.openText(unhex(SESSION.c2sFrame1)),
        SESSION.c2sFrame1Text,
      );
      assert.equal(await client.opener.openText(unhex(SESSION.s2cFrame0)), SESSION.s2cFrame0Text);
    });
  });
}

// ── Private key handles ─────────────────────────────────────────────────────

describe("e2ee private key handles", () => {
  it("node and noble round-trip the raw scalar", async () => {
    const scalar = unhex(KEYS.P.d);
    assert.deepEqual(nodePrivateKeyToRaw(nodePrivateKeyFromRaw(scalar).privateKey), scalar);
    assert.deepEqual(noblePrivateKeyToRaw(noblePrivateKeyFromRaw(scalar).privateKey), scalar);
    const generated = await nodeE2eeCrypto.generateKeyPair();
    const reloaded = nodePrivateKeyFromRaw(nodePrivateKeyToRaw(generated.privateKey));
    assert.deepEqual(reloaded.publicKey, generated.publicKey);
    const nobleGenerated = await nobleE2eeCrypto.generateKeyPair();
    const nobleReloaded = noblePrivateKeyFromRaw(noblePrivateKeyToRaw(nobleGenerated.privateKey));
    assert.deepEqual(nobleReloaded.publicKey, nobleGenerated.publicKey);
  });

  it("node and noble refuse scalars that are not keys", () => {
    const order = unhex("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
    for (const bad of [new Uint8Array(32), order, new Uint8Array(31), new Uint8Array(33)]) {
      throwsWith(() => nodePrivateKeyFromRaw(bad), "bad_length");
      throwsWith(() => noblePrivateKeyFromRaw(bad), "bad_length");
    }
  });

  it("WebCrypto private keys are not extractable", async () => {
    const pair = await webCrypto.generateKeyPair();
    const key = webCryptoPrivateKeyOf(pair.privateKey);
    assert.equal(key.extractable, false);
    assert.equal(key.type, "private");
    assert.deepEqual(key.usages, ["deriveBits"]);
    await assert.rejects(globalThis.crypto.subtle.exportKey("jwk", key));
    await assert.rejects(globalThis.crypto.subtle.exportKey("pkcs8", key));
    // What the keystore does: take the CryptoKey out and wrap it again later.
    const again = webCryptoPrivateKeyHandle(key);
    const peer = await webCrypto.generateKeyPair();
    assert.deepEqual(
      await webCrypto.ecdh(again, peer.publicKey),
      await webCrypto.ecdh(peer.privateKey, pair.publicKey),
    );
  });

  it("WebCrypto refuses a key of the wrong kind as a handle", async () => {
    const signing = await globalThis.crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    throwsWith(() => webCryptoPrivateKeyHandle(signing.privateKey), "bad_state");
    const ecdh = await globalThis.crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
    throwsWith(() => webCryptoPrivateKeyHandle(ecdh.publicKey), "bad_state");
  });
});

// ── Every ordered pair of providers ─────────────────────────────────────────

for (const phone of PROVIDERS) {
  for (const desktop of PROVIDERS) {
    describe(`e2ee interop: phone=${phone.crypto.name} desktop=${desktop.crypto.name}`, () => {
      it("pairs: commit, reveal, code, poll, done", async () => {
        const identity = await desktop.crypto.generateKeyPair();
        // Desktop: the QR code carries S and the compressed desktop key.
        const secret = await desktop.crypto.randomBytes(32);
        const qrKey = await desktop.crypto.compressPublicKey(identity.publicKey);
        const desktopKeys = await derivePairingKeys(desktop.crypto, secret);

        // Phone: scan, generate P, commit.
        const desktopPub = await phone.crypto.decompressPublicKey(qrKey);
        assert.deepEqual(desktopPub, identity.publicKey);
        const phoneKeys = await derivePairingKeys(phone.crypto, secret);
        assert.deepEqual(phoneKeys.pairId, desktopKeys.pairId);
        const device = await phone.crypto.generateKeyPair();
        const np = await phone.crypto.randomBytes(32);
        const commit = await pairCommit(phone.crypto, device.publicKey, np);
        const startFields = {
          pairId: phoneKeys.pairId,
          commit,
          deviceName: "Test phone",
          desktopPub,
        };
        const startTag = await pairStartTag(phone.crypto, phoneKeys.authKey, startFields);

        // Desktop: verify start, answer N_d.
        assert.equal(
          await verifyPairStartTag(
            desktop.crypto,
            desktopKeys.authKey,
            { ...startFields, desktopPub: identity.publicKey },
            startTag,
          ),
          true,
        );
        const nd = await desktop.crypto.randomBytes(32);

        // Reveal.
        const revealed = await desktop.crypto.validatePublicKey(device.publicKey);
        assert.equal(await verifyPairCommit(desktop.crypto, commit, revealed, np), true);
        const sasFields = { devicePub: device.publicKey, desktopPub, np, nd };
        const phoneSas = await pairSas(phone.crypto, phoneKeys.authKey, sasFields);
        const desktopSas = await pairSas(desktop.crypto, desktopKeys.authKey, {
          ...sasFields,
          desktopPub: identity.publicKey,
        });
        assert.match(phoneSas, /^[0-9]{6}$/);
        assert.equal(sasEquals(desktopSas, phoneSas), true);

        // Poll and done.
        const pollFields = { pairId: phoneKeys.pairId, devicePub: device.publicKey };
        const pollTag = await pairPollTag(phone.crypto, phoneKeys.authKey, pollFields);
        assert.equal(
          await verifyPairPollTag(desktop.crypto, desktopKeys.authKey, pollFields, pollTag),
          true,
        );
        const doneFields = {
          pairId: desktopKeys.pairId,
          devicePub: revealed,
          desktopPub: identity.publicKey,
          deviceId: DEVICE_ID,
        };
        const tag2 = await pairDoneTag(desktop.crypto, desktopKeys.authKey, doneFields);
        assert.equal(
          await verifyPairDoneTag(
            phone.crypto,
            phoneKeys.authKey,
            { ...doneFields, desktopPub },
            tag2,
          ),
          true,
        );
      });

      it("completes a handshake and exchanges records both ways", async () => {
        const { client, server } = await establish(phone.crypto, desktop.crypto);
        assert.deepEqual(client.transcript, server.transcript);

        const hello = await client.sealer.sealText('{"t":"hello","v":2}');
        assert.equal(await server.opener.openText(hello), '{"t":"hello","v":2}');
        const welcome = await server.sealer.sealText('{"t":"welcome"}');
        assert.equal(await client.opener.openText(welcome), '{"t":"welcome"}');

        for (let i = 0; i < 20; i++) {
          const up = utf8Encode(`input ${String(i)} é📱`);
          assert.deepEqual(await server.opener.open(await client.sealer.seal(up)), up);
          const down = Uint8Array.from({ length: i * 97 }, (_, j) => (i + j) & 0xff);
          assert.deepEqual(await client.opener.open(await server.sealer.seal(down)), down);
        }
        assert.equal(client.sealer.count, 21);
        assert.equal(server.opener.count, 21);
        assert.equal(server.sealer.count, 21);
        assert.equal(client.opener.count, 21);
      });

      it("carries an empty frame and a large one", async () => {
        const { client, server } = await establish(phone.crypto, desktop.crypto);
        const empty = await client.sealer.seal(new Uint8Array(0));
        assert.equal(empty.length, 16);
        assert.equal((await server.opener.open(empty)).length, 0);
        const big = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 31) & 0xff);
        assert.deepEqual(await client.opener.open(await server.sealer.seal(big)), big);
      });

      it("the phone's wrong static key fails at the first frame", async () => {
        const device = await phone.crypto.generateKeyPair();
        const thief = await phone.crypto.generateKeyPair();
        const identity = await desktop.crypto.generateKeyPair();
        // A stolen cookie and device id, but not P.
        const handshake = await startClientHandshake(phone.crypto, {
          deviceId: DEVICE_ID,
          deviceKey: thief.privateKey,
          devicePub: device.publicKey,
          desktopPub: identity.publicKey,
        });
        const answer = await respondServerHandshake(desktop.crypto, {
          hs1: parseE2eeHs1(handshake.hs1),
          devicePub: device.publicKey,
          desktopKey: identity.privateKey,
          desktopPub: identity.publicKey,
        });
        const client = await handshake.finish(answer.hs2);
        assert.deepEqual(client.transcript, answer.session.transcript);
        const hello = await client.sealer.sealText("hello");
        await rejectsWith(answer.session.opener.open(hello), "decrypt_failed");
        assert.equal(answer.session.opener.failed, true);
        await rejectsWith(
          client.opener.open(await answer.session.sealer.sealText("welcome")),
          "decrypt_failed",
        );
      });

      it("the desktop's wrong static key fails at the first frame", async () => {
        const device = await phone.crypto.generateKeyPair();
        const identity = await desktop.crypto.generateKeyPair();
        const impostor = await desktop.crypto.generateKeyPair();
        const handshake = await startClientHandshake(phone.crypto, {
          deviceId: DEVICE_ID,
          deviceKey: device.privateKey,
          devicePub: device.publicKey,
          desktopPub: identity.publicKey,
        });
        // Someone on the path answers with the right public key but not D.
        const answer = await respondServerHandshake(desktop.crypto, {
          hs1: parseE2eeHs1(handshake.hs1),
          devicePub: device.publicKey,
          desktopKey: impostor.privateKey,
          desktopPub: identity.publicKey,
        });
        const client = await handshake.finish(answer.hs2);
        await rejectsWith(
          client.opener.open(await answer.session.sealer.sealText("welcome")),
          "decrypt_failed",
        );
        await rejectsWith(
          answer.session.opener.open(await client.sealer.sealText("hello")),
          "decrypt_failed",
        );
      });

      it("a different desktop identity fails at the first frame", async () => {
        const device = await phone.crypto.generateKeyPair();
        const identity = await desktop.crypto.generateKeyPair();
        const other = await desktop.crypto.generateKeyPair();
        const handshake = await startClientHandshake(phone.crypto, {
          deviceId: DEVICE_ID,
          deviceKey: device.privateKey,
          devicePub: device.publicKey,
          desktopPub: identity.publicKey,
        });
        const answer = await respondServerHandshake(desktop.crypto, {
          hs1: parseE2eeHs1(handshake.hs1),
          devicePub: device.publicKey,
          desktopKey: other.privateKey,
          desktopPub: other.publicKey,
        });
        const client = await handshake.finish(answer.hs2);
        assert.notDeepEqual(client.transcript, answer.session.transcript);
        await rejectsWith(
          client.opener.open(await answer.session.sealer.sealText("welcome")),
          "decrypt_failed",
        );
      });

      it("the wrong stored device key on the desktop fails at the first frame", async () => {
        const device = await phone.crypto.generateKeyPair();
        const otherDevice = await phone.crypto.generateKeyPair();
        const identity = await desktop.crypto.generateKeyPair();
        const handshake = await startClientHandshake(phone.crypto, {
          deviceId: DEVICE_ID,
          deviceKey: device.privateKey,
          devicePub: device.publicKey,
          desktopPub: identity.publicKey,
        });
        const answer = await respondServerHandshake(desktop.crypto, {
          hs1: parseE2eeHs1(handshake.hs1),
          devicePub: otherDevice.publicKey,
          desktopKey: identity.privateKey,
          desktopPub: identity.publicKey,
        });
        const client = await handshake.finish(answer.hs2);
        await rejectsWith(
          answer.session.opener.open(await client.sealer.sealText("hello")),
          "decrypt_failed",
        );
      });

      it("a different device id fails at the first frame", async () => {
        const device = await phone.crypto.generateKeyPair();
        const identity = await desktop.crypto.generateKeyPair();
        const handshake = await startClientHandshake(phone.crypto, {
          deviceId: DEVICE_ID,
          deviceKey: device.privateKey,
          devicePub: device.publicKey,
          desktopPub: identity.publicKey,
        });
        const hs1 = parseE2eeHs1(handshake.hs1);
        const answer = await respondServerHandshake(desktop.crypto, {
          hs1: { ...hs1, deviceId: "someone-else" },
          devicePub: device.publicKey,
          desktopKey: identity.privateKey,
          desktopPub: identity.publicKey,
        });
        const client = await handshake.finish(answer.hs2);
        await rejectsWith(
          answer.session.opener.open(await client.sealer.sealText("hello")),
          "decrypt_failed",
        );
      });

      it("a swapped ephemeral key in hs2 fails at the first frame", async () => {
        const device = await phone.crypto.generateKeyPair();
        const identity = await desktop.crypto.generateKeyPair();
        const handshake = await startClientHandshake(phone.crypto, {
          deviceId: DEVICE_ID,
          deviceKey: device.privateKey,
          devicePub: device.publicKey,
          desktopPub: identity.publicKey,
        });
        const answer = await respondServerHandshake(desktop.crypto, {
          hs1: parseE2eeHs1(handshake.hs1),
          devicePub: device.publicKey,
          desktopKey: identity.privateKey,
          desktopPub: identity.publicKey,
        });
        const attacker = await desktop.crypto.generateKeyPair();
        const client = await handshake.finish(serializeE2eeHs2(attacker.publicKey));
        await rejectsWith(
          client.opener.open(await answer.session.sealer.sealText("welcome")),
          "decrypt_failed",
        );
      });

      it("frames from one direction do not open in the other", async () => {
        const { client, server } = await establish(phone.crypto, desktop.crypto);
        const up = await client.sealer.sealText("reflected");
        await rejectsWith(client.opener.open(up), "decrypt_failed");
        assert.equal(await server.opener.openText(up), "reflected");
      });

      it("frames from another session do not open", async () => {
        const first = await establish(phone.crypto, desktop.crypto);
        const second = await establish(phone.crypto, desktop.crypto);
        const frame = await first.client.sealer.sealText("old session");
        await rejectsWith(second.server.opener.open(frame), "decrypt_failed");
      });
    });
  }
}

// ── Record layer ────────────────────────────────────────────────────────────

for (const provider of PROVIDERS) {
  const { crypto } = provider;

  describe(`e2ee record layer: ${crypto.name}`, () => {
    const key = unhex(SESSION.c2s);
    const aad = unhex(SESSION.transcript);
    const pairOf = () => ({
      sealer: new E2eeRecordSealer(crypto, key, aad),
      opener: new E2eeRecordOpener(crypto, key, aad),
    });

    it("refuses tampered ciphertext and stays dead", async () => {
      const { sealer, opener } = pairOf();
      const first = await sealer.sealText("one");
      const second = await sealer.sealText("two");
      for (const index of [0, first.length - 1]) {
        const fresh = new E2eeRecordOpener(crypto, key, aad);
        const tampered = first.slice();
        tampered[index] = (tampered[index] ?? 0) ^ 0x80;
        await rejectsWith(fresh.open(tampered), "decrypt_failed");
        assert.equal(fresh.failed, true);
        assert.equal(fresh.count, 0);
        // Terminal: even the untouched frames are refused now.
        await rejectsWith(fresh.open(first), "decrypt_failed");
        await rejectsWith(fresh.open(second), "decrypt_failed");
      }
      assert.equal(await opener.openText(first), "one");
      assert.equal(await opener.openText(second), "two");
    });

    it("refuses a replayed frame", async () => {
      const { sealer, opener } = pairOf();
      const frame = await sealer.sealText("once");
      assert.equal(await opener.openText(frame), "once");
      await rejectsWith(opener.open(frame), "decrypt_failed");
      await rejectsWith(opener.open(await sealer.sealText("next")), "decrypt_failed");
    });

    it("refuses reordered frames", async () => {
      const { sealer, opener } = pairOf();
      const first = await sealer.sealText("first");
      const second = await sealer.sealText("second");
      await rejectsWith(opener.open(second), "decrypt_failed");
      await rejectsWith(opener.open(first), "decrypt_failed");
    });

    it("refuses a frame after a dropped one", async () => {
      const { sealer, opener } = pairOf();
      await sealer.sealText("dropped on the way");
      await rejectsWith(opener.open(await sealer.sealText("arrives")), "decrypt_failed");
    });

    it("refuses truncated frames", async () => {
      const { sealer } = pairOf();
      const frame = await sealer.sealText("a frame that gets cut");
      for (const length of [0, 1, 15, 16, frame.length - 17, frame.length - 1]) {
        const opener = new E2eeRecordOpener(crypto, key, aad);
        await rejectsWith(opener.open(frame.subarray(0, length)), "decrypt_failed");
        await rejectsWith(opener.open(frame), "decrypt_failed");
      }
      const extended = new E2eeRecordOpener(crypto, key, aad);
      await rejectsWith(extended.open(concatBytes(frame, new Uint8Array(1))), "decrypt_failed");
    });

    it("refuses a frame under another transcript", async () => {
      const { sealer } = pairOf();
      const otherAad = aad.slice();
      otherAad[0] = (otherAad[0] ?? 0) ^ 1;
      const opener = new E2eeRecordOpener(crypto, key, otherAad);
      await rejectsWith(opener.open(await sealer.sealText("x")), "decrypt_failed");
    });

    it("concurrent seal calls keep call order", async () => {
      const { sealer, opener } = pairOf();
      const reference = new E2eeRecordSealer(crypto, key, aad);
      const texts = Array.from({ length: 50 }, (_, i) => `frame ${String(i)}`);
      const settled: number[] = [];
      // All fifty are started in the same tick, before anything resolves.
      const pending = texts.map((text, i) =>
        sealer.sealText(text).then((frame) => {
          settled.push(i);
          return frame;
        }),
      );
      assert.equal(sealer.count, 50);
      const frames = await Promise.all(pending);
      assert.deepEqual(
        settled,
        texts.map((_, i) => i),
      );
      for (const [i, text] of texts.entries()) {
        // Frame i carries counter i: it matches a sealer driven one at a time.
        assert.deepEqual(frames[i], await reference.sealText(text));
      }
      const opened = await Promise.all(frames.map((frame) => opener.openText(frame)));
      assert.deepEqual(opened, texts);
      assert.equal(opener.count, 50);
    });

    it("keeps order when a slow frame is followed by a fast one", async () => {
      const delays = [30, 0, 10, 0];
      let call = 0;
      const slow: E2eeCrypto = {
        ...crypto,
        async aesGcmSeal(k, nonce, plaintext, a) {
          const delay = delays[call++] ?? 0;
          await new Promise((resolve) => setTimeout(resolve, delay));
          return crypto.aesGcmSeal(k, nonce, plaintext, a);
        },
        async aesGcmOpen(k, nonce, sealed, a) {
          const delay = delays[call++ % delays.length] ?? 0;
          await new Promise((resolve) => setTimeout(resolve, delay));
          return crypto.aesGcmOpen(k, nonce, sealed, a);
        },
      };
      const sealer = new E2eeRecordSealer(slow, key, aad);
      const opener = new E2eeRecordOpener(slow, key, aad);
      const order: string[] = [];
      const frames = await Promise.all(
        ["a", "b", "c", "d"].map((text) =>
          sealer.sealText(text).then((frame) => {
            order.push(text);
            return frame;
          }),
        ),
      );
      assert.deepEqual(order, ["a", "b", "c", "d"]);
      const openedOrder: string[] = [];
      await Promise.all(
        frames.map((frame) =>
          opener.openText(frame).then((text) => {
            openedOrder.push(text);
          }),
        ),
      );
      assert.deepEqual(openedOrder, ["a", "b", "c", "d"]);
    });

    it("a bad frame in a burst rejects it and everything queued behind it", async () => {
      const { sealer, opener } = pairOf();
      const frames = await Promise.all(["a", "b", "c", "d"].map((t) => sealer.sealText(t)));
      const bad = (frames[1] ?? new Uint8Array(0)).slice();
      bad[2] = (bad[2] ?? 0) ^ 0xff;
      const results = await Promise.allSettled([
        opener.openText(frames[0] ?? bad),
        opener.openText(bad),
        opener.openText(frames[2] ?? bad),
        opener.openText(frames[3] ?? bad),
      ]);
      assert.deepEqual(
        results.map((r) => r.status),
        ["fulfilled", "rejected", "rejected", "rejected"],
      );
      assert.equal(opener.count, 1);
      assert.equal(opener.failed, true);
    });

    it("a frame that is not UTF-8 kills openText", async () => {
      const { sealer, opener } = pairOf();
      const frame = await sealer.seal(unhex("c328"));
      await rejectsWith(opener.openText(frame), "decrypt_failed");
      await rejectsWith(opener.open(await sealer.sealText("after")), "decrypt_failed");
    });

    it("a seal failure is terminal", async () => {
      let fail = true;
      const flaky: E2eeCrypto = {
        ...crypto,
        aesGcmSeal(k, nonce, plaintext, a) {
          if (fail) return Promise.reject(new Error("backend went away"));
          return crypto.aesGcmSeal(k, nonce, plaintext, a);
        },
      };
      const sealer = new E2eeRecordSealer(flaky, key, aad);
      await rejectsWith(sealer.sealText("lost"), "seal_failed");
      fail = false;
      await rejectsWith(sealer.sealText("never sent"), "seal_failed");
      assert.equal(sealer.failed, true);
    });

    it("insists on a 32-byte key and a 32-byte transcript", () => {
      throwsWith(() => new E2eeRecordSealer(crypto, key.subarray(1), aad), "bad_length");
      throwsWith(() => new E2eeRecordOpener(crypto, key, aad.subarray(1)), "bad_length");
    });
  });
}

// ── Handshake messages ──────────────────────────────────────────────────────

describe("e2ee handshake messages", () => {
  const ec = base64UrlEncode(pub("EC"));
  const hs1 = (fields: Record<string, unknown>) =>
    JSON.stringify({ t: "hs1", v: 2, deviceId: DEVICE_ID, ec, ...fields });

  it("round-trips hs1 and hs2", () => {
    const parsed = parseE2eeHs1(serializeE2eeHs1(DEVICE_ID, pub("EC")));
    assert.equal(parsed.deviceId, DEVICE_ID);
    assert.deepEqual(parsed.ecPub, pub("EC"));
    assert.deepEqual(parseE2eeHs2(serializeE2eeHs2(pub("ES"))).esPub, pub("ES"));
    assert.ok(serializeE2eeHs1("x".repeat(64), pub("EC")).length <= E2EE_MAX_HANDSHAKE_CHARS);
  });

  it("rejects an oversized message before parsing it", () => {
    const padded = `${hs1({})}${" ".repeat(E2EE_MAX_HANDSHAKE_CHARS)}`;
    assert.doesNotThrow(() => JSON.parse(padded) as unknown);
    throwsWith(() => parseE2eeHs1(padded), "bad_handshake");
    throwsWith(() => parseE2eeHs2(`{"t":"hs2","es":"${"A".repeat(600)}"}`), "bad_handshake");
    throwsWith(() => parseE2eeHs1("x".repeat(1_000_000)), "bad_handshake");
  });

  it("rejects everything that is not exactly an hs1", () => {
    const compressed = base64UrlEncode(unhex(KEYS.EC.compressed));
    const wrongPrefix = pub("EC");
    wrongPrefix[0] = 0x02;
    const bad: unknown[] = [
      "",
      "not json",
      "null",
      "[]",
      '"hs1"',
      "42",
      hs1({ t: "hs2" }),
      hs1({ t: "hello" }),
      hs1({ v: 1 }),
      hs1({ v: 3 }),
      hs1({ v: "2" }),
      hs1({ deviceId: "" }),
      hs1({ deviceId: 7 }),
      hs1({ deviceId: "x".repeat(65) }),
      hs1({ deviceId: "has space" }),
      hs1({ deviceId: "é" }),
      hs1({ ec: compressed }),
      hs1({ ec: base64UrlEncode(wrongPrefix) }),
      hs1({ ec: `${ec}A` }),
      hs1({ ec: ec.slice(0, -2) }),
      hs1({ ec: `${ec.slice(0, -1)}=` }),
      hs1({ ec: Buffer.from(pub("EC")).toString("base64") }),
      hs1({ ec: 5 }),
      hs1({ ec: null }),
      hs1({ extra: 1 }),
      JSON.stringify({ t: "hs1", v: 2, deviceId: DEVICE_ID }),
      JSON.stringify({ t: "hs1", v: 2, ec }),
      new Uint8Array(Buffer.from(hs1({}))),
      undefined,
      { t: "hs1", v: 2, deviceId: DEVICE_ID, ec },
    ];
    for (const raw of bad) throwsWith(() => parseE2eeHs1(raw), "bad_handshake");
    assert.doesNotThrow(() => parseE2eeHs1(hs1({})));
  });

  it("rejects everything that is not exactly an hs2", () => {
    const es = base64UrlEncode(pub("ES"));
    const bad: unknown[] = [
      JSON.stringify({ t: "hs1", es }),
      JSON.stringify({ t: "hs2" }),
      JSON.stringify({ t: "hs2", es, v: 2 }),
      JSON.stringify({ t: "hs2", es: base64UrlEncode(unhex(KEYS.ES.compressed)) }),
      JSON.stringify({ t: "hs2", es: es.slice(4) }),
      JSON.stringify({ t: "hs2", es: [es] }),
      serializeE2eeHs1(DEVICE_ID, pub("EC")),
      "{}",
    ];
    for (const raw of bad) throwsWith(() => parseE2eeHs2(raw), "bad_handshake");
  });

  it("will not serialize a malformed key or device id", () => {
    throwsWith(() => serializeE2eeHs1(DEVICE_ID, unhex(KEYS.EC.compressed)), "bad_public_key");
    throwsWith(() => serializeE2eeHs2(new Uint8Array(65)), "bad_public_key");
    throwsWith(() => serializeE2eeHs1("", pub("EC")), "bad_length");
  });
});

for (const provider of PROVIDERS) {
  const { crypto } = provider;

  describe(`e2ee handshake checks: ${crypto.name}`, () => {
    const offCurve = () => {
      const key = pub("EC");
      key[40] = (key[40] ?? 0) ^ 0x01;
      return key;
    };

    it("the desktop rejects an off-curve ephemeral key", async () => {
      const D = await provider.fixedKey("D");
      await rejectsWith(
        respondServerHandshake(crypto, {
          hs1: parseE2eeHs1(serializeE2eeHs1(DEVICE_ID, offCurve())),
          devicePub: pub("P"),
          desktopKey: D.privateKey,
          desktopPub: D.publicKey,
        }),
        "bad_public_key",
      );
    });

    it("the desktop rejects a malformed stored device key", async () => {
      const D = await provider.fixedKey("D");
      const hs1 = parseE2eeHs1(serializeE2eeHs1(DEVICE_ID, pub("EC")));
      for (const devicePub of [offCurve(), unhex(KEYS.P.compressed), new Uint8Array(0)]) {
        await rejectsWith(
          respondServerHandshake(crypto, {
            hs1,
            devicePub,
            desktopKey: D.privateKey,
            desktopPub: D.publicKey,
          }),
          "bad_public_key",
        );
      }
    });

    it("the desktop rejects an hs1 that skipped the parser", async () => {
      const D = await provider.fixedKey("D");
      const base = { devicePub: pub("P"), desktopKey: D.privateKey, desktopPub: D.publicKey };
      await rejectsWith(
        respondServerHandshake(crypto, {
          ...base,
          hs1: { deviceId: DEVICE_ID, ecPub: unhex(KEYS.EC.compressed) },
        }),
        "bad_handshake",
      );
      await rejectsWith(
        respondServerHandshake(crypto, { ...base, hs1: { deviceId: "", ecPub: pub("EC") } }),
        "bad_handshake",
      );
    });

    it("the phone rejects an off-curve or malformed hs2, and a second finish", async () => {
      const P = await provider.fixedKey("P");
      const start = () =>
        startClientHandshake(crypto, {
          deviceId: DEVICE_ID,
          deviceKey: P.privateKey,
          devicePub: P.publicKey,
          desktopPub: pub("D"),
        });
      await rejectsWith((await start()).finish(serializeE2eeHs2(offCurve())), "bad_public_key");
      await rejectsWith((await start()).finish('{"t":"hs2"}'), "bad_handshake");
      await rejectsWith((await start()).finish("x".repeat(513)), "bad_handshake");
      const handshake = await start();
      await handshake.finish(serializeE2eeHs2(pub("ES")));
      await rejectsWith(handshake.finish(serializeE2eeHs2(pub("ES"))), "bad_state");
      // A failed attempt is spent too: the ephemeral key is not reused.
      const failed = await start();
      await rejectsWith(failed.finish("nope"), "bad_handshake");
      await rejectsWith(failed.finish(serializeE2eeHs2(pub("ES"))), "bad_state");
    });

    it("the phone rejects malformed stored keys before sending anything", async () => {
      const P = await provider.fixedKey("P");
      await rejectsWith(
        startClientHandshake(crypto, {
          deviceId: DEVICE_ID,
          deviceKey: P.privateKey,
          devicePub: P.publicKey,
          desktopPub: offCurve(),
        }),
        "bad_public_key",
      );
      await rejectsWith(
        startClientHandshake(crypto, {
          deviceId: DEVICE_ID,
          deviceKey: P.privateKey,
          devicePub: unhex(KEYS.P.compressed),
          desktopPub: pub("D"),
        }),
        "bad_public_key",
      );
      await rejectsWith(
        startClientHandshake(crypto, {
          deviceId: "bad id",
          deviceKey: P.privateKey,
          devicePub: P.publicKey,
          desktopPub: pub("D"),
        }),
        "bad_length",
      );
    });

    it("each handshake uses a fresh ephemeral key", async () => {
      const P = await provider.fixedKey("P");
      const options = {
        deviceId: DEVICE_ID,
        deviceKey: P.privateKey,
        devicePub: P.publicKey,
        desktopPub: pub("D"),
      };
      const a = await startClientHandshake(crypto, options);
      const b = await startClientHandshake(crypto, options);
      assert.notEqual(a.hs1, b.hs1);
    });

    it("wrong pairing tags, commits and fields do not verify", async () => {
      const authKey = unhex(PAIRING.authKey);
      const pairId = unhex(PAIRING.pairId);
      const commit = unhex(PAIRING.commit);
      const flip = (bytes: Uint8Array, index = 0) => {
        const copy = bytes.slice();
        copy[index] = (copy[index] ?? 0) ^ 0x01;
        return copy;
      };
      const start: E2eePairStartFields = {
        pairId,
        commit,
        deviceName: PAIRING.deviceName,
        desktopPub: pub("D"),
      };
      const startTag = unhex(PAIRING.startTag);
      assert.equal(await verifyPairStartTag(crypto, authKey, start, startTag), true);
      const badStarts: [E2eePairStartFields, Uint8Array, Uint8Array][] = [
        [start, flip(startTag), authKey],
        [start, flip(startTag, 31), authKey],
        [start, startTag.subarray(0, 31), authKey],
        [start, new Uint8Array(0), authKey],
        [start, concatBytes(startTag, new Uint8Array(1)), authKey],
        [start, startTag, flip(authKey)],
        [{ ...start, pairId: flip(pairId) }, startTag, authKey],
        [{ ...start, commit: flip(commit) }, startTag, authKey],
        [{ ...start, deviceName: "Pixel 8" }, startTag, authKey],
        [{ ...start, desktopPub: pub("P") }, startTag, authKey],
        [{ ...start, desktopPub: unhex(KEYS.D.compressed) }, startTag, authKey],
        [{ ...start, pairId: pairId.subarray(1) }, startTag, authKey],
        // Another message's tag is not a start tag.
        [start, unhex(PAIRING.pollTag), authKey],
        [start, unhex(PAIRING.doneTag), authKey],
      ];
      for (const [fields, tag, key] of badStarts) {
        assert.equal(await verifyPairStartTag(crypto, key, fields, tag), false);
      }

      const poll = { pairId, devicePub: pub("P") };
      const pollTag = unhex(PAIRING.pollTag);
      assert.equal(await verifyPairPollTag(crypto, authKey, poll, pollTag), true);
      assert.equal(await verifyPairPollTag(crypto, authKey, poll, flip(pollTag)), false);
      assert.equal(await verifyPairPollTag(crypto, authKey, poll, startTag), false);
      assert.equal(
        await verifyPairPollTag(crypto, authKey, { ...poll, devicePub: pub("D") }, pollTag),
        false,
      );
      assert.equal(
        await verifyPairPollTag(crypto, authKey, { ...poll, pairId: flip(pairId) }, pollTag),
        false,
      );

      const done = { pairId, devicePub: pub("P"), desktopPub: pub("D"), deviceId: DEVICE_ID };
      const doneTag = unhex(PAIRING.doneTag);
      assert.equal(await verifyPairDoneTag(crypto, authKey, done, doneTag), true);
      assert.equal(await verifyPairDoneTag(crypto, authKey, done, flip(doneTag, 7)), false);
      assert.equal(await verifyPairDoneTag(crypto, authKey, done, pollTag), false);
      for (const fields of [
        { ...done, deviceId: "dev_Abc-124" },
        { ...done, desktopPub: pub("ES") },
        { ...done, devicePub: pub("EC") },
        { ...done, devicePub: pub("D"), desktopPub: pub("P") },
        { ...done, deviceId: "" },
      ]) {
        assert.equal(await verifyPairDoneTag(crypto, authKey, fields, doneTag), false);
      }

      const np = unhex(PAIRING.np);
      assert.equal(await verifyPairCommit(crypto, commit, pub("P"), np), true);
      assert.equal(await verifyPairCommit(crypto, commit, pub("D"), np), false);
      assert.equal(await verifyPairCommit(crypto, commit, pub("P"), flip(np)), false);
      assert.equal(await verifyPairCommit(crypto, flip(commit), pub("P"), np), false);
      assert.equal(await verifyPairCommit(crypto, commit, pub("P"), np.subarray(1)), false);
      assert.equal(await verifyPairCommit(crypto, commit.subarray(1), pub("P"), np), false);
      assert.equal(await verifyPairCommit(crypto, commit, unhex(KEYS.P.compressed), np), false);
    });

    it("the code depends on both keys and both nonces", async () => {
      const authKey = unhex(PAIRING.authKey);
      const base = {
        devicePub: pub("P"),
        desktopPub: pub("D"),
        np: unhex(PAIRING.np),
        nd: unhex(PAIRING.nd),
      };
      const variants = [
        { ...base, devicePub: pub("EC") },
        { ...base, desktopPub: pub("ES") },
        { ...base, np: unhex(PAIRING.nd) },
        { ...base, nd: unhex(PAIRING.np) },
        { ...base, np: base.nd, nd: base.np },
      ];
      const codes = new Set<string>([PAIRING.sas]);
      for (const fields of variants) codes.add(await pairSas(crypto, authKey, fields));
      // Six codes over a million values: a clash here would be a 1-in-70 000 accident.
      assert.equal(codes.size, variants.length + 1);
      const otherKey = authKey.slice();
      otherKey[0] = (otherKey[0] ?? 0) ^ 1;
      assert.notEqual(await pairSas(crypto, otherKey, base), PAIRING.sas);
      await rejectsWith(
        pairSas(crypto, authKey, { ...base, np: base.np.subarray(1) }),
        "bad_length",
      );
      await rejectsWith(
        pairSas(crypto, authKey, { ...base, devicePub: unhex(KEYS.P.compressed) }),
        "bad_public_key",
      );
    });

    it("pairing inputs are size-checked", async () => {
      await rejectsWith(derivePairingKeys(crypto, new Uint8Array(31)), "bad_length");
      await rejectsWith(derivePairingKeys(crypto, new Uint8Array(33)), "bad_length");
      throwsWith(() => pairCommit(crypto, pub("P"), new Uint8Array(16)), "bad_length");
      throwsWith(
        () => pairCommit(crypto, unhex(KEYS.P.compressed), new Uint8Array(32)),
        "bad_public_key",
      );
      throwsWith(
        () =>
          pairPollTag(crypto, new Uint8Array(16), {
            pairId: unhex(PAIRING.pairId),
            devicePub: pub("P"),
          }),
        "bad_length",
      );
    });
  });
}

// ── Freshness ───────────────────────────────────────────────────────────────

describe("E2eeFreshness", () => {
  function harness(staleMs?: number) {
    const state = { now: 1_000_000 };
    const freshness = new E2eeFreshness({ now: () => state.now, staleMs });
    const send = (count = 1) => {
      for (let i = 0; i < count; i++) freshness.noteSent(freshness.sent);
    };
    return { state, freshness, send };
  }

  it("is fresh when the phone has seen every frame", () => {
    const { state, freshness, send } = harness();
    assert.equal(freshness.check(0), "fresh");
    send(3);
    state.now += 60_000;
    assert.equal(freshness.check(3), "fresh");
  });

  it("is fresh while the oldest unseen frame is recent, stale after", () => {
    const { state, freshness, send } = harness();
    send(); // frame 0
    state.now += 1_000;
    send(); // frame 1
    assert.equal(freshness.check(1), "fresh");
    state.now += E2EE_STALE_ACK_MS;
    // Frame 1 was sent exactly 5 s ago: still inside the limit.
    assert.equal(freshness.check(1), "fresh");
    state.now += 1;
    assert.equal(freshness.check(1), "stale");
    // Frame 0 is older still.
    assert.equal(freshness.check(0), "stale");
    assert.equal(freshness.check(2), "fresh");
  });

  it("a held-back keystroke is refused once beats have gone unanswered", () => {
    const { state, freshness, send } = harness();
    send(); // welcome, frame 0
    const ackWhenTyped = 1; // the phone had seen frame 0
    const verdicts: string[] = [];
    for (let second = 2; second <= 12; second += 2) {
      state.now += 2_000;
      send(); // a beat every 2 s
      verdicts.push(freshness.check(ackWhenTyped));
    }
    // Frame 1 went out at +2 s, so the message is refused from +7 s on.
    assert.deepEqual(verdicts, ["fresh", "fresh", "fresh", "stale", "stale", "stale"]);
  });

  it("rejects counts that make no sense", () => {
    const { freshness, send } = harness();
    send(2);
    for (const ack of [3, 100, -1, 1.5, Number.NaN, Infinity, "1", null, undefined, {}, 2 ** 60]) {
      assert.equal(freshness.check(ack), "invalid");
    }
    assert.equal(freshness.check(2), "fresh");
  });

  it("frames sent in one burst share a send time", () => {
    const { state, freshness, send } = harness();
    send(1_000);
    assert.equal(freshness.tracked, 1);
    state.now += 5_000;
    assert.equal(freshness.check(0), "fresh");
    assert.equal(freshness.check(999), "fresh");
    state.now += 1;
    assert.equal(freshness.check(0), "stale");
    assert.equal(freshness.check(999), "stale");
    assert.equal(freshness.check(1_000), "fresh");
  });

  it("forgets old frames and still calls them stale", () => {
    const { state, freshness, send } = harness();
    for (let i = 0; i < 10_000; i++) {
      send();
      state.now += 100;
    }
    // 5 s of history at one frame per 100 ms, plus the run that straddles the limit.
    assert.ok(freshness.tracked <= 52, `tracked ${String(freshness.tracked)}`);
    assert.equal(freshness.sent, 10_000);
    assert.equal(freshness.check(0), "stale");
    assert.equal(freshness.check(9_000), "stale");
    // Frame i went out 100 ms × (10 000 − i) ago: 9 950 sits exactly on the limit.
    assert.equal(freshness.check(9_950), "fresh");
    assert.equal(freshness.check(9_949), "stale");
    assert.equal(freshness.check(9_999), "fresh");
    assert.equal(freshness.check(10_000), "fresh");
  });

  it("stays bounded under a fast stream", () => {
    const { state, freshness, send } = harness();
    for (let ms = 0; ms < 20_000; ms++) {
      send(5);
      state.now += 1;
    }
    assert.ok(freshness.tracked <= 5_002, `tracked ${String(freshness.tracked)}`);
    assert.equal(freshness.check(freshness.sent - 1), "fresh");
    assert.equal(freshness.check(0), "stale");
  });

  it("a clock that steps back does not make old frames fresh", () => {
    const { state, freshness, send } = harness();
    send(); // frame 0
    state.now += 6_000;
    assert.equal(freshness.check(0), "stale");
    state.now -= 6_000;
    assert.equal(freshness.check(0), "stale");
    send(); // frame 1, stamped with the latest time ever seen
    assert.equal(freshness.check(1), "fresh");
    assert.equal(freshness.check(0), "stale");
  });

  it("honours a custom limit", () => {
    const { state, freshness, send } = harness(100);
    send();
    state.now += 100;
    assert.equal(freshness.check(0), "fresh");
    state.now += 1;
    assert.equal(freshness.check(0), "stale");
  });

  it("insists on frames being noted in counter order", () => {
    const { freshness } = harness();
    freshness.noteSent(0);
    throwsWith(() => {
      freshness.noteSent(2);
    }, "bad_state");
    throwsWith(() => {
      freshness.noteSent(0);
    }, "bad_state");
    freshness.noteSent(1);
    assert.equal(freshness.sent, 2);
  });

  it("follows a sealer's counter", async () => {
    const { freshness } = harness();
    const sealer = new E2eeRecordSealer(
      nodeE2eeCrypto,
      unhex(SESSION.s2c),
      unhex(SESSION.transcript),
    );
    const pending: Promise<Uint8Array>[] = [];
    for (const text of ["welcome", "beat", "data"]) {
      freshness.noteSent(sealer.count);
      pending.push(sealer.sealText(text));
    }
    await Promise.all(pending);
    assert.equal(freshness.sent, sealer.count);
  });
});
