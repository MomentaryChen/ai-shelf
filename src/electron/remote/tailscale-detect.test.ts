import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectTailscaleBaseUrl, parseTailscaleBaseUrl } from "./tailscale-detect.js";

const status = (dnsName: unknown, backendState: unknown = "Running") =>
  JSON.stringify({
    Version: "1.68.1",
    BackendState: backendState,
    Self: { HostName: "PC", DNSName: dnsName, Online: true },
    Peer: {},
  });

const RUNNING = status("pc.tail1234.ts.net.");
const enoent = () => Object.assign(new Error("spawn tailscale ENOENT"), { code: "ENOENT" });

describe("parseTailscaleBaseUrl", () => {
  it("builds the origin from Self.DNSName", () => {
    assert.equal(parseTailscaleBaseUrl(RUNNING), "https://pc.tail1234.ts.net");
    assert.equal(
      parseTailscaleBaseUrl(status("My-PC.Tail1234.ts.net")),
      "https://my-pc.tail1234.ts.net",
    );
  });

  it("is null unless the backend is running", () => {
    for (const state of ["Stopped", "NeedsLogin", "Starting", "running", 1, null]) {
      assert.equal(
        parseTailscaleBaseUrl(status("pc.tail1234.ts.net.", state)),
        null,
        String(state),
      );
    }
  });

  it("is null for missing or malformed input", () => {
    for (const text of ["", "not json", "null", "[]", "{}", '{"BackendState":"Running"}']) {
      assert.equal(parseTailscaleBaseUrl(text), null, text);
    }
    assert.equal(parseTailscaleBaseUrl('{"BackendState":"Running","Self":null}'), null);
    assert.equal(parseTailscaleBaseUrl('{"BackendState":"Running","Self":"pc.ts.net"}'), null);
  });

  it("rejects DNS names that are not plain hostnames", () => {
    const bad: unknown[] = [
      "",
      ".",
      "pc",
      "pc.",
      "pc..ts.net",
      "-pc.ts.net",
      "pc-.ts.net",
      "pc.ts.net/evil",
      "pc.ts.net:8443",
      "user@pc.ts.net",
      "pc.ts.net#x",
      "pc .ts.net",
      "pc_1.ts.net",
      "pć.ts.net",
      `${"a".repeat(64)}.ts.net`,
      `${"a.".repeat(130)}net`,
      42,
      null,
      ["pc.ts.net"],
    ];
    for (const name of bad) {
      assert.equal(parseTailscaleBaseUrl(status(name)), null, String(name));
    }
  });
});

describe("detectTailscaleBaseUrl", () => {
  it("runs `tailscale status --json` and parses the output", async () => {
    const calls: Array<[string, string[]]> = [];
    const url = await detectTailscaleBaseUrl(async (file, args) => {
      calls.push([file, args]);
      return RUNNING;
    }, "linux");
    assert.equal(url, "https://pc.tail1234.ts.net");
    assert.deepEqual(calls, [["tailscale", ["status", "--json"]]]);
  });

  it("is null when tailscale is not installed", async () => {
    const files: string[] = [];
    const run = async (file: string) => {
      files.push(file);
      throw enoent();
    };
    assert.equal(await detectTailscaleBaseUrl(run, "linux"), null);
    assert.deepEqual(files, ["tailscale"]);
    assert.equal(await detectTailscaleBaseUrl(run, "win32"), null);
  });

  it("falls back to the install folder on Windows when PATH has no tailscale", async () => {
    const files: string[] = [];
    const url = await detectTailscaleBaseUrl(async (file) => {
      files.push(file);
      if (file === "tailscale") throw enoent();
      return RUNNING;
    }, "win32");
    assert.equal(url, "https://pc.tail1234.ts.net");
    assert.equal(files.length, 2);
    assert.match(files[1], /[\\/]Tailscale[\\/]tailscale\.exe$/);
  });

  it("does not retry when the CLI ran and failed", async () => {
    let calls = 0;
    const url = await detectTailscaleBaseUrl(async () => {
      calls++;
      throw Object.assign(new Error("timed out"), { killed: true, code: null });
    }, "win32");
    assert.equal(url, null);
    assert.equal(calls, 1);
  });

  it("is null when tailscale answers but is not running", async () => {
    let calls = 0;
    const url = await detectTailscaleBaseUrl(async () => {
      calls++;
      return status("pc.tail1234.ts.net.", "Stopped");
    }, "win32");
    assert.equal(url, null);
    assert.equal(calls, 1);
  });

  it("the default runner resolves without throwing", async () => {
    const url = await detectTailscaleBaseUrl();
    assert.ok(url === null || /^https:\/\/[a-z0-9.-]+$/.test(url));
  });
});
