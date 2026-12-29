import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { E2eeKeyPair } from "../../shared/remote-e2ee.js";
import { nobleE2eeCrypto, noblePrivateKeyToRaw } from "./e2ee-noble.js";
import { createWebCryptoE2ee, webCryptoPrivateKeyOf } from "./e2ee-webcrypto.js";
import { DeviceKeyStore, createMemoryStore, type KeyValueStore } from "./keystore.js";

const webcrypto = createWebCryptoE2ee();

async function identityOf(kind: "noble" | "webcrypto", deviceId = "dev_1-A") {
  const crypto = kind === "noble" ? nobleE2eeCrypto : webcrypto;
  const key: E2eeKeyPair = await crypto.generateKeyPair();
  const desktop = await nobleE2eeCrypto.generateKeyPair();
  return {
    kind,
    deviceId,
    deviceKey: key.privateKey,
    devicePub: key.publicKey,
    desktopPub: desktop.publicKey,
  } as const;
}

describe("DeviceKeyStore", () => {
  it("has nothing before a pairing", async () => {
    const keys = new DeviceKeyStore(createMemoryStore(), { webcrypto });
    assert.deepEqual(await keys.load(), { status: "missing" });
  });

  it("stores a WebCrypto identity with its key still non-extractable", async () => {
    const store = createMemoryStore();
    const keys = new DeviceKeyStore(store, { webcrypto });
    const identity = await identityOf("webcrypto");
    await keys.save(identity);

    const raw = (await store.get("identity")) as { privateKey: unknown; kind: string };
    assert.equal(raw.kind, "webcrypto");
    assert.ok(raw.privateKey instanceof CryptoKey);
    assert.equal(raw.privateKey.extractable, false);
    assert.equal(raw.privateKey.type, "private");
    await assert.rejects(globalThis.crypto.subtle.exportKey("pkcs8", raw.privateKey));
    await assert.rejects(globalThis.crypto.subtle.exportKey("jwk", raw.privateKey));

    const loaded = await keys.load();
    assert.equal(loaded.status, "ok");
    assert.ok(loaded.status === "ok");
    assert.equal(loaded.identity.kind, "webcrypto");
    assert.equal(loaded.identity.crypto, webcrypto);
    assert.equal(loaded.identity.deviceId, identity.deviceId);
    assert.deepEqual(loaded.identity.devicePub, identity.devicePub);
    assert.deepEqual(loaded.identity.desktopPub, identity.desktopPub);
    assert.equal(webCryptoPrivateKeyOf(loaded.identity.deviceKey), raw.privateKey);
    // The loaded key still does what the paired key did.
    const peer = await nobleE2eeCrypto.generateKeyPair();
    assert.deepEqual(
      await webcrypto.ecdh(loaded.identity.deviceKey, peer.publicKey),
      await nobleE2eeCrypto.ecdh(peer.privateKey, identity.devicePub),
    );
  });

  it("refuses to store an extractable WebCrypto key", async () => {
    const store = createMemoryStore();
    const keys = new DeviceKeyStore(store, { webcrypto });
    const pair = await globalThis.crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    const { webCryptoPrivateKeyHandle } = await import("./e2ee-webcrypto.js");
    const identity = await identityOf("webcrypto");
    await assert.rejects(
      keys.save({ ...identity, deviceKey: webCryptoPrivateKeyHandle(pair.privateKey) }),
      /extractable/,
    );
    assert.equal(store.size, 0);
  });

  it("stores a noble identity as raw bytes and reads it back", async () => {
    const store = createMemoryStore();
    // Plain HTTP: there is no WebCrypto provider at all.
    const keys = new DeviceKeyStore(store, { webcrypto: null });
    const identity = await identityOf("noble");
    await keys.save(identity);

    const raw = (await store.get("identity")) as { privateKey: unknown };
    assert.ok(raw.privateKey instanceof Uint8Array);
    assert.equal(raw.privateKey.length, 32);

    const loaded = await keys.load();
    assert.ok(loaded.status === "ok");
    assert.equal(loaded.identity.kind, "noble");
    assert.equal(loaded.identity.crypto, nobleE2eeCrypto);
    assert.deepEqual(
      noblePrivateKeyToRaw(loaded.identity.deviceKey),
      noblePrivateKeyToRaw(identity.deviceKey),
    );
    assert.deepEqual(loaded.identity.devicePub, identity.devicePub);
  });

  it("replaces an earlier identity on a new pairing", async () => {
    const keys = new DeviceKeyStore(createMemoryStore(), { webcrypto });
    await keys.save(await identityOf("noble", "first"));
    await keys.save(await identityOf("webcrypto", "second"));
    const loaded = await keys.load();
    assert.ok(loaded.status === "ok");
    assert.equal(loaded.identity.deviceId, "second");
    assert.equal(loaded.identity.kind, "webcrypto");
  });

  it("asks the browser to keep the data, after storing, and survives a refusal", async () => {
    const order: string[] = [];
    const inner = createMemoryStore();
    const store: KeyValueStore = {
      get: (key) => inner.get(key),
      set: async (key, value) => {
        await inner.set(key, value);
        order.push("set");
      },
      delete: (key) => inner.delete(key),
    };
    const keys = new DeviceKeyStore(store, {
      webcrypto,
      persist: () => {
        order.push("persist");
        return Promise.reject(new Error("not allowed"));
      },
    });
    await keys.save(await identityOf("noble"));
    assert.deepEqual(order, ["set", "persist"]);
    assert.equal((await keys.load()).status, "ok");
  });

  it("deletes only on clear()", async () => {
    const store = createMemoryStore();
    const keys = new DeviceKeyStore(store, { webcrypto });
    await keys.save(await identityOf("noble"));
    assert.equal((await keys.load()).status, "ok");
    assert.equal((await keys.load()).status, "ok");
    assert.equal(store.size, 1);
    await keys.clear();
    assert.deepEqual(await keys.load(), { status: "missing" });
    // Clearing nothing is not an error.
    await keys.clear();
  });

  it("calls a stored identity it cannot use unusable, and leaves it there", async () => {
    const identity = await identityOf("noble");
    const good = {
      v: 1,
      kind: "noble",
      deviceId: identity.deviceId,
      devicePub: identity.devicePub,
      desktopPub: identity.desktopPub,
      privateKey: noblePrivateKeyToRaw(identity.deviceKey),
    };
    const other = await nobleE2eeCrypto.generateKeyPair();
    const cases: Record<string, unknown> = {
      "another version": { ...good, v: 2 },
      "unknown provider": { ...good, kind: "sodium" },
      "bad device id": { ...good, deviceId: "no spaces allowed" },
      "short public key": { ...good, devicePub: identity.devicePub.slice(1) },
      "compressed desktop key": { ...good, desktopPub: identity.desktopPub.slice(0, 33) },
      "scalar of another key": { ...good, privateKey: noblePrivateKeyToRaw(other.privateKey) },
      "zero scalar": { ...good, privateKey: new Uint8Array(32) },
      "bytes where a CryptoKey belongs": { ...good, kind: "webcrypto" },
      "not an object": "identity",
    };
    for (const [name, value] of Object.entries(cases)) {
      const store = createMemoryStore();
      await store.set("identity", value);
      const keys = new DeviceKeyStore(store, { webcrypto });
      assert.deepEqual(await keys.load(), { status: "unusable" }, name);
      assert.equal(store.size, 1, name);
    }
  });

  it("cannot use a WebCrypto key where WebCrypto is gone", async () => {
    const store = createMemoryStore();
    await new DeviceKeyStore(store, { webcrypto }).save(await identityOf("webcrypto"));
    const overHttp = new DeviceKeyStore(store, { webcrypto: null });
    assert.deepEqual(await overHttp.load(), { status: "unusable" });
    assert.equal(store.size, 1);
  });

  it("validates what it is asked to store", async () => {
    const keys = new DeviceKeyStore(createMemoryStore(), { webcrypto });
    const identity = await identityOf("noble");
    await assert.rejects(keys.save({ ...identity, deviceId: "" }));
    await assert.rejects(keys.save({ ...identity, desktopPub: identity.desktopPub.slice(0, 33) }));
    // A key of the other provider than `kind` says.
    await assert.rejects(keys.save({ ...identity, kind: "webcrypto" }));
    assert.deepEqual(await keys.load(), { status: "missing" });
  });

  it("reports storage that does not work", async () => {
    const broken: KeyValueStore = {
      get: () => Promise.reject(new Error("no IndexedDB")),
      set: () => Promise.reject(new Error("no IndexedDB")),
      delete: () => Promise.reject(new Error("no IndexedDB")),
    };
    const keys = new DeviceKeyStore(broken, { webcrypto });
    assert.equal(await keys.probe(), false);
    assert.deepEqual(await keys.load(), { status: "missing" });
    await assert.rejects(keys.save(await identityOf("noble")));

    // Private modes that accept writes and drop them.
    const forgetful: KeyValueStore = {
      get: () => Promise.resolve(undefined),
      set: () => Promise.resolve(),
      delete: () => Promise.resolve(),
    };
    assert.equal(await new DeviceKeyStore(forgetful, { webcrypto }).probe(), false);

    const working = createMemoryStore();
    assert.equal(await new DeviceKeyStore(working, { webcrypto }).probe(), true);
    assert.equal(working.size, 0);
  });
});
