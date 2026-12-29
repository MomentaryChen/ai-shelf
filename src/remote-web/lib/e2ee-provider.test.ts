import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nobleE2eeCrypto } from "./e2ee-noble.js";
import { pickE2eeProvider } from "./e2ee-provider.js";

describe("pickE2eeProvider", () => {
  it("uses WebCrypto where crypto.subtle exists", async () => {
    const picked = pickE2eeProvider();
    assert.equal(picked.kind, "webcrypto");
    assert.equal(picked.crypto.name, "webcrypto");
    const pair = await picked.crypto.generateKeyPair();
    assert.equal(pair.publicKey.length, 65);
  });

  it("falls back to noble in an insecure context", () => {
    for (const scope of [{}, { crypto: {} }, { crypto: { subtle: undefined } }]) {
      const picked = pickE2eeProvider(scope);
      assert.equal(picked.kind, "noble");
      assert.equal(picked.crypto, nobleE2eeCrypto);
    }
  });
});
