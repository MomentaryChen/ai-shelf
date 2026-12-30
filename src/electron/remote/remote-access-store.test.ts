import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { base64UrlDecode, base64UrlEncode } from "../../shared/remote-e2ee.js";
import { nodeE2eeCrypto, nodeGenerateKeyPair, nodePrivateKeyToRaw } from "./e2ee-node.js";
import {
  loadRemoteIdentity,
  normalizeRemoteBaseUrl,
  readRemoteAccessPrefs,
  resetRemoteIdentity,
  writeRemoteAccessPrefs,
  type RemoteAccessPrefs,
  type RemoteKeyProtector,
  type RemoteStoredIdentity,
} from "./remote-access-store.js";
import type { RemoteDeviceRecord } from "./remote-pairing.js";

const dir = mkdtempSync(join(tmpdir(), "aishelf-remote-store-"));
after(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
const freshPath = () => join(dir, `prefs-${counter++}`, "remote-access.json");
function fileWith(content: string): string {
  const path = join(dir, `raw-${counter++}.json`);
  writeFileSync(path, content, "utf8");
  return path;
}

const device: RemoteDeviceRecord = {
  id: "dev-1",
  name: "Chrome on Android",
  userAgent: "Mozilla/5.0",
  tokenHash: "ab".repeat(32),
  createdAt: 1000,
  lastSeenAt: 2000,
  devicePub: base64UrlEncode(nodeGenerateKeyPair().publicKey),
  insecureContext: false,
};
/** A stored desktop key, unwrapped. */
const identity: RemoteStoredIdentity = {
  key: base64UrlEncode(nodePrivateKeyToRaw(nodeGenerateKeyPair().privateKey)),
  wrapped: false,
};
const DEFAULTS = {
  enabled: false,
  baseUrl: null,
  lan: false,
  identity: null,
  devices: [],
  held: [],
};

/** A keystore that XORs, so a wrapped key is recognisably not the plain one. */
class FakeProtector implements RemoteKeyProtector {
  on = true;
  broken = false;
  wraps = 0;
  available(): boolean {
    return this.on;
  }
  wrap(plain: Uint8Array): Uint8Array {
    this.wraps += 1;
    return Uint8Array.from([0x76, 0x31, 0x30, ...plain].map((b, i) => (i < 3 ? b : b ^ 0x5a)));
  }
  unwrap(wrapped: Uint8Array): Uint8Array {
    if (this.broken) throw new Error("keystore lost its secret");
    return wrapped.slice(3).map((b) => b ^ 0x5a);
  }
}

function prefsWith(overrides: Partial<RemoteAccessPrefs> = {}): RemoteAccessPrefs {
  return {
    enabled: true,
    baseUrl: null,
    lan: false,
    identity: null,
    devices: [],
    held: [],
    ...overrides,
  };
}

describe("readRemoteAccessPrefs", () => {
  it("returns defaults for a missing file", () => {
    assert.deepEqual(readRemoteAccessPrefs(join(dir, "nope", "remote-access.json")), DEFAULTS);
  });

  it("returns defaults for corrupt or non-object content", () => {
    for (const content of ["", "{not json", "null", "[]", '"text"', "42"]) {
      assert.deepEqual(readRemoteAccessPrefs(fileWith(content)), DEFAULTS, content);
    }
  });

  it("only a literal true enables remote access", () => {
    for (const enabled of ["true", 1, {}, null]) {
      assert.equal(readRemoteAccessPrefs(fileWith(JSON.stringify({ enabled }))).enabled, false);
    }
    assert.equal(readRemoteAccessPrefs(fileWith('{"enabled":true}')).enabled, true);
  });

  it("validates baseUrl and devices independently", () => {
    const prefs = readRemoteAccessPrefs(
      fileWith(JSON.stringify({ enabled: true, baseUrl: "ftp://x", devices: "nope" })),
    );
    assert.deepEqual(prefs, {
      enabled: true,
      baseUrl: null,
      lan: false,
      identity: null,
      devices: [],
      held: [],
    });
    assert.equal(
      readRemoteAccessPrefs(fileWith('{"baseUrl":"https://PC.tail1.ts.net/"}')).baseUrl,
      "https://pc.tail1.ts.net",
    );
  });

  it("drops malformed and duplicate device rows, keeping the good ones", () => {
    const rows: unknown[] = [
      device,
      null,
      "row",
      [device],
      { ...device, id: "" },
      { ...device, id: 7 },
      { ...device, id: "no-name", name: "" },
      { ...device, id: "bad-hash", tokenHash: "xyz" },
      { ...device, id: "upper-hash", tokenHash: "AB".repeat(32) },
      { ...device, id: "bad-time", tokenHash: "cd".repeat(32), lastSeenAt: "2000" },
      { ...device, id: "neg-time", tokenHash: "cd".repeat(32), createdAt: -1 },
      { ...device, id: "no-ua", tokenHash: "cd".repeat(32), userAgent: undefined },
      { ...device, name: "same id", tokenHash: "ef".repeat(32) },
      { ...device, id: "same-hash" },
      { ...device, id: "no-secure-flag", tokenHash: "34".repeat(32), insecureContext: undefined },
      { ...device, id: "odd-secure-flag", tokenHash: "34".repeat(32), insecureContext: "no" },
      { ...device, id: "dev-2", tokenHash: "12".repeat(32), extra: "ignored" },
      { ...device, id: "dev-3", tokenHash: "56".repeat(32), insecureContext: true },
    ];
    const prefs = readRemoteAccessPrefs(fileWith(JSON.stringify({ identity, devices: rows })));
    assert.deepEqual(prefs.devices, [
      device,
      { ...device, id: "dev-2", tokenHash: "12".repeat(32) },
      { ...device, id: "dev-3", tokenHash: "56".repeat(32), insecureContext: true },
    ]);
  });

  it("drops devices that have no usable device key", () => {
    const { devicePub: _unused, ...v1 } = device;
    const key = base64UrlDecode(device.devicePub);
    const rows: unknown[] = [
      // Paired before protocol v2.
      v1,
      { ...device, id: "empty", devicePub: "" },
      { ...device, id: "number", devicePub: 4 },
      { ...device, id: "short", devicePub: base64UrlEncode(key.subarray(0, 64)) },
      { ...device, id: "compressed", devicePub: base64UrlEncode(key.subarray(0, 33)) },
      {
        ...device,
        id: "bad-prefix",
        devicePub: base64UrlEncode(Uint8Array.from(key).fill(2, 0, 1)),
      },
      { ...device, id: "padded", devicePub: `${device.devicePub}=` },
      { ...device, id: "kept", tokenHash: "78".repeat(32) },
    ];
    const prefs = readRemoteAccessPrefs(fileWith(JSON.stringify({ identity, devices: rows })));
    assert.deepEqual(
      prefs.devices.map((d) => d.id),
      ["kept"],
    );
  });

  it("keeps no device without a stored desktop key", () => {
    for (const stored of [undefined, null, "key", {}, { key: "", wrapped: false }, { key: "AA" }]) {
      const prefs = readRemoteAccessPrefs(
        fileWith(JSON.stringify({ identity: stored, devices: [device] })),
      );
      assert.equal(prefs.identity, null, JSON.stringify(stored));
      assert.deepEqual(prefs.devices, []);
    }
    const prefs = readRemoteAccessPrefs(fileWith(JSON.stringify({ identity, devices: [device] })));
    assert.deepEqual(prefs.identity, identity);
    assert.deepEqual(prefs.devices, [device]);
  });
});

describe("writeRemoteAccessPrefs", () => {
  it("round-trips, creating the folder and leaving no temp file", () => {
    const path = freshPath();
    const prefs = {
      enabled: true,
      baseUrl: "https://pc.tail1.ts.net",
      lan: true,
      identity,
      devices: [device],
      held: [device.id],
    };
    writeRemoteAccessPrefs(path, prefs);
    assert.deepEqual(readRemoteAccessPrefs(path), prefs);
    assert.deepEqual(readdirSync(join(path, "..")), ["remote-access.json"]);
  });

  it("replaces an existing file", () => {
    const path = freshPath();
    writeRemoteAccessPrefs(path, prefsWith({ identity, devices: [device] }));
    writeRemoteAccessPrefs(path, prefsWith({ enabled: false }));
    assert.deepEqual(readRemoteAccessPrefs(path), DEFAULTS);
    assert.deepEqual(readdirSync(join(path, "..")), ["remote-access.json"]);
  });

  it("writes only the known fields and a normalised baseUrl", () => {
    const path = freshPath();
    writeRemoteAccessPrefs(path, {
      enabled: true,
      baseUrl: "https://pc.tail1.ts.net/path?q=1",
      lan: false,
      identity: { ...identity, extra: "dropped" } as RemoteStoredIdentity,
      devices: [{ ...device, token: "secret" } as RemoteDeviceRecord],
      held: [],
    });
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(raw, {
      enabled: true,
      baseUrl: "https://pc.tail1.ts.net",
      lan: false,
      identity,
      devices: [device],
      held: [],
    });
  });

  it("keeps the old file and cleans up when the write fails", () => {
    const path = freshPath();
    writeRemoteAccessPrefs(path, prefsWith({ identity, devices: [device] }));
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assert.throws(() =>
      writeRemoteAccessPrefs(
        path,
        prefsWith({ identity, devices: [{ ...device, name: cyclic as unknown as string }] }),
      ),
    );
    assert.equal(readRemoteAccessPrefs(path).devices.length, 1);
    assert.deepEqual(readdirSync(join(path, "..")), ["remote-access.json"]);
  });
});

describe("normalizeRemoteBaseUrl", () => {
  it("reduces accepted URLs to their origin", () => {
    const cases: Array<[string, string]> = [
      ["https://pc.tail1234.ts.net", "https://pc.tail1234.ts.net"],
      ["https://pc.tail1234.ts.net/", "https://pc.tail1234.ts.net"],
      ["  https://PC.Tail1234.ts.net/app/?x=1#pair=abc  ", "https://pc.tail1234.ts.net"],
      ["HTTPS://pc.tail1234.ts.net:8443/", "https://pc.tail1234.ts.net:8443"],
      ["https://pc.tail1234.ts.net:443", "https://pc.tail1234.ts.net"],
      ["https://100.64.0.1:8443", "https://100.64.0.1:8443"],
      ["http://localhost:5173/", "http://localhost:5173"],
      ["http://127.0.0.1", "http://127.0.0.1"],
      ["http://LOCALHOST:80", "http://localhost"],
    ];
    for (const [input, expected] of cases) {
      assert.equal(normalizeRemoteBaseUrl(input), expected, input);
    }
  });

  it("rejects everything else", () => {
    const rejected: unknown[] = [
      null,
      undefined,
      42,
      {},
      "",
      "   ",
      "pc.tail1234.ts.net",
      "//pc.tail1234.ts.net",
      "https:pc.tail1234.ts.net",
      "https:/pc.tail1234.ts.net",
      "https://",
      "https:///path",
      "http://pc.tail1234.ts.net",
      "http://192.168.1.5:3000",
      "http://localhost.evil.com",
      "http://127.0.0.1.evil.com",
      "http://[::1]:3000",
      "https://user:pw@pc.tail1234.ts.net",
      "https://localhost@evil.com",
      "https://pc.tail1234.ts.net:99999",
      "https://bad host.ts.net",
      "ws://pc.tail1234.ts.net",
      "ftp://pc.tail1234.ts.net",
      "javascript:alert(1)",
      "file:///C:/x",
      `https://${"a".repeat(3000)}.net`,
    ];
    for (const input of rejected) {
      assert.equal(normalizeRemoteBaseUrl(input), null, String(input));
    }
  });
});

describe("readRemoteAccessPrefs held devices", () => {
  it("keeps only the ids of paired devices, once each", () => {
    const path = freshPath();
    mkdirSync(join(path, ".."), { recursive: true });
    const file = { enabled: true, identity, devices: [device] };
    writeFileSync(path, JSON.stringify({ ...file, held: [device.id, "gone", 7, device.id] }));
    assert.deepEqual(readRemoteAccessPrefs(path).held, [device.id]);
    writeFileSync(path, JSON.stringify({ ...file, held: "all" }));
    assert.deepEqual(readRemoteAccessPrefs(path).held, []);
  });
});

describe("readRemoteAccessPrefs lan flag", () => {
  it("is on only for a literal true", () => {
    const path = freshPath();
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify({ enabled: true, lan: "yes" }));
    assert.equal(readRemoteAccessPrefs(path).lan, false);
    writeFileSync(path, JSON.stringify({ enabled: true, lan: true }));
    assert.equal(readRemoteAccessPrefs(path).lan, true);
  });
});

describe("desktop identity key", () => {
  it("is made on first use and comes back the same from then on", async () => {
    const prefs = prefsWith();
    const first = loadRemoteIdentity(prefs, null);
    assert.equal(first.changed, true);
    assert.equal(first.regenerated, true);
    assert.equal(first.identity.publicKey.length, 65);
    assert.equal(prefs.identity?.wrapped, false);
    assert.deepEqual(
      base64UrlDecode(prefs.identity?.key ?? ""),
      nodePrivateKeyToRaw(first.identity.privateKey),
    );

    // Through the file, as the app does on the next start.
    const path = freshPath();
    writeRemoteAccessPrefs(path, prefs);
    const reread = readRemoteAccessPrefs(path);
    const second = loadRemoteIdentity(reread, null);
    assert.equal(second.changed, false);
    assert.equal(second.regenerated, false);
    assert.deepEqual(second.identity.publicKey, first.identity.publicKey);

    // And it is the same key, not just the same public half.
    const peer = nodeGenerateKeyPair();
    assert.deepEqual(
      await nodeE2eeCrypto.ecdh(second.identity.privateKey, peer.publicKey),
      await nodeE2eeCrypto.ecdh(peer.privateKey, first.identity.publicKey),
    );
  });

  it("is wrapped by the keystore when there is one", () => {
    const protector = new FakeProtector();
    const prefs = prefsWith();
    const made = loadRemoteIdentity(prefs, protector);
    assert.equal(prefs.identity?.wrapped, true);
    const scalar = nodePrivateKeyToRaw(made.identity.privateKey);
    assert.notEqual(prefs.identity?.key, base64UrlEncode(scalar));
    assert.equal(JSON.stringify(prefs).includes(base64UrlEncode(scalar)), false);

    const again = loadRemoteIdentity(prefs, protector);
    assert.equal(again.changed, false);
    assert.deepEqual(again.identity.publicKey, made.identity.publicKey);
  });

  it("is stored as it is when the keystore is not a real one", () => {
    const protector = new FakeProtector();
    protector.on = false;
    const prefs = prefsWith();
    const made = loadRemoteIdentity(prefs, protector);
    assert.equal(prefs.identity?.wrapped, false);
    assert.equal(protector.wraps, 0);
    assert.deepEqual(
      loadRemoteIdentity(prefs, protector).identity.publicKey,
      made.identity.publicKey,
    );
  });

  it("starts using a keystore that appeared later, keeping the key and the devices", () => {
    const prefs = prefsWith();
    const made = loadRemoteIdentity(prefs, null);
    prefs.devices = [device];
    const upgraded = loadRemoteIdentity(prefs, new FakeProtector());
    assert.equal(upgraded.changed, true);
    assert.equal(upgraded.regenerated, false);
    assert.equal(prefs.identity?.wrapped, true);
    assert.deepEqual(upgraded.identity.publicKey, made.identity.publicKey);
    assert.deepEqual(prefs.devices, [device]);
  });

  it("makes a new key and drops every device when unwrapping fails", () => {
    const protector = new FakeProtector();
    const cases: Array<(prefs: RemoteAccessPrefs) => RemoteKeyProtector | null> = [
      // The keystore lost its secret.
      () => Object.assign(new FakeProtector(), { broken: true }),
      // The keystore is gone.
      () => Object.assign(new FakeProtector(), { on: false }),
      () => null,
      // The blob was damaged.
      (prefs) => {
        if (prefs.identity) prefs.identity.key = prefs.identity.key.slice(0, 20);
        return protector;
      },
      (prefs) => {
        if (prefs.identity) prefs.identity.key = "not base64url!";
        return protector;
      },
    ];
    for (const [index, damage] of cases.entries()) {
      const prefs = prefsWith();
      const before = loadRemoteIdentity(prefs, protector).identity.publicKey;
      prefs.devices = [device];
      const loaded = loadRemoteIdentity(prefs, damage(prefs));
      assert.equal(loaded.regenerated, true, `case ${index}`);
      assert.equal(loaded.changed, true);
      assert.notDeepEqual(loaded.identity.publicKey, before);
      assert.deepEqual(prefs.devices, []);
    }
  });

  it("replaces an unwrapped key that is not a valid one", () => {
    for (const key of ["", "AAAA", base64UrlEncode(new Uint8Array(32)), "*".repeat(43)]) {
      const prefs = prefsWith({ identity: { key, wrapped: false }, devices: [device] });
      const loaded = loadRemoteIdentity(prefs, null);
      assert.equal(loaded.regenerated, true, key);
      assert.deepEqual(prefs.devices, []);
      assert.notEqual(prefs.identity?.key, key);
    }
  });

  it("reset makes a different key and drops every device", () => {
    const protector = new FakeProtector();
    const prefs = prefsWith();
    const before = loadRemoteIdentity(prefs, protector).identity.publicKey;
    prefs.devices = [device, { ...device, id: "dev-2", tokenHash: "12".repeat(32) }];

    const after = resetRemoteIdentity(prefs, protector);
    assert.notDeepEqual(after.publicKey, before);
    assert.deepEqual(prefs.devices, []);
    assert.equal(prefs.identity?.wrapped, true);
    // What was stored is the new key.
    assert.deepEqual(loadRemoteIdentity(prefs, protector).identity.publicKey, after.publicKey);
  });
});
