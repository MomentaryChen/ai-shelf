import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planBoot } from "./boot-plan.js";
import { nobleE2eeCrypto } from "./e2ee-noble.js";
import { parsePairFragment, type PairFragment } from "./hash.js";
import { DeviceKeyStore, createMemoryStore } from "./keystore.js";

const NONE: PairFragment = { present: false, offer: null, rest: "" };
const OFFER: PairFragment = {
  present: true,
  offer: { secret: new Uint8Array(32).fill(7), desktopKey: new Uint8Array(33).fill(2) },
  rest: "",
};

async function pairedStore() {
  const store = createMemoryStore();
  const keys = new DeviceKeyStore(store, { webcrypto: null });
  const device = await nobleE2eeCrypto.generateKeyPair();
  const desktop = await nobleE2eeCrypto.generateKeyPair();
  await keys.save({
    kind: "noble",
    deviceId: "dev-AbC_123",
    deviceKey: device.privateKey,
    devicePub: device.publicKey,
    desktopPub: desktop.publicKey,
  });
  return { store, keys, desktopPub: desktop.publicKey };
}

describe("planBoot", () => {
  it("asks before a pairing link replaces a stored identity", async () => {
    const { store, keys, desktopPub } = await pairedStore();
    const plan = await planBoot(OFFER, keys);
    assert.deepEqual(plan, { kind: "confirm_replace", offer: OFFER.offer });

    // Deciding changed nothing: the pairing this phone has is still the one stored.
    assert.equal(store.size, 1);
    const stored = await keys.load();
    assert.ok(stored.status === "ok");
    assert.deepEqual(stored.identity.desktopPub, desktopPub);
  });

  it("pairs straight away when nothing usable is stored", async () => {
    const empty = new DeviceKeyStore(createMemoryStore(), { webcrypto: null });
    assert.deepEqual(await planBoot(OFFER, empty), { kind: "pair", offer: OFFER.offer });

    const unusable = { load: () => Promise.resolve({ status: "unusable" as const }) };
    assert.deepEqual(await planBoot(OFFER, unusable), { kind: "pair", offer: OFFER.offer });
  });

  it("resumes without a link, and reports a broken one, without reading the keys", async () => {
    const untouched = {
      load: () => Promise.reject(new Error("the key store was not to be read")),
    };
    assert.deepEqual(await planBoot(NONE, untouched), { kind: "resume", notice: null });
    const broken = parsePairFragment("#pair=nonsense");
    assert.equal(broken.present, true);
    assert.equal(broken.offer, null);
    assert.deepEqual(await planBoot(broken, untouched), { kind: "resume", notice: "invalid_link" });
  });
});
