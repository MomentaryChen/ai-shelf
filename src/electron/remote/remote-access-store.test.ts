import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  normalizeRemoteBaseUrl,
  readRemoteAccessPrefs,
  writeRemoteAccessPrefs,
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
};
const DEFAULTS = { enabled: false, baseUrl: null, lan: false, devices: [] };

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
    assert.deepEqual(prefs, { enabled: true, baseUrl: null, lan: false, devices: [] });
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
      { ...device, id: "dev-2", tokenHash: "12".repeat(32), extra: "ignored" },
    ];
    const prefs = readRemoteAccessPrefs(fileWith(JSON.stringify({ devices: rows })));
    assert.deepEqual(prefs.devices, [
      device,
      { ...device, id: "dev-2", tokenHash: "12".repeat(32) },
    ]);
  });
});

describe("writeRemoteAccessPrefs", () => {
  it("round-trips, creating the folder and leaving no temp file", () => {
    const path = freshPath();
    const prefs = {
      enabled: true,
      baseUrl: "https://pc.tail1.ts.net",
      lan: true,
      devices: [device],
    };
    writeRemoteAccessPrefs(path, prefs);
    assert.deepEqual(readRemoteAccessPrefs(path), prefs);
    assert.deepEqual(readdirSync(join(path, "..")), ["remote-access.json"]);
  });

  it("replaces an existing file", () => {
    const path = freshPath();
    writeRemoteAccessPrefs(path, { enabled: true, baseUrl: null, lan: false, devices: [device] });
    writeRemoteAccessPrefs(path, { enabled: false, baseUrl: null, lan: false, devices: [] });
    assert.deepEqual(readRemoteAccessPrefs(path), DEFAULTS);
    assert.deepEqual(readdirSync(join(path, "..")), ["remote-access.json"]);
  });

  it("writes only the known fields and a normalised baseUrl", () => {
    const path = freshPath();
    writeRemoteAccessPrefs(path, {
      enabled: true,
      baseUrl: "https://pc.tail1.ts.net/path?q=1",
      lan: false,
      devices: [{ ...device, token: "secret" } as RemoteDeviceRecord],
    });
    const raw = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(raw, {
      enabled: true,
      baseUrl: "https://pc.tail1.ts.net",
      lan: false,
      devices: [device],
    });
  });

  it("keeps the old file and cleans up when the write fails", () => {
    const path = freshPath();
    writeRemoteAccessPrefs(path, { enabled: true, baseUrl: null, lan: false, devices: [device] });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assert.throws(() =>
      writeRemoteAccessPrefs(path, {
        enabled: true,
        baseUrl: null,
        lan: false,
        devices: [{ ...device, name: cyclic as unknown as string }],
      }),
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
