import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPrivateIpv4, lanAddresses, pairingBaseFor } from "./lan-addresses.js";

describe("isPrivateIpv4", () => {
  it("accepts the three private ranges", () => {
    for (const ip of ["10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.20"]) {
      assert.equal(isPrivateIpv4(ip), true, ip);
    }
  });

  it("rejects everything else", () => {
    for (const ip of [
      "8.8.8.8",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.1.1",
      "192.168.1",
      "192.168.1.256",
      "192.168.1.x",
      "fe80::1",
      "",
    ]) {
      assert.equal(isPrivateIpv4(ip), false, ip);
    }
  });
});

describe("lanAddresses", () => {
  it("keeps private IPv4 addresses of real interfaces, once each", () => {
    const out = lanAddresses({
      "Wi-Fi": [
        { address: "192.168.1.20", family: "IPv4", internal: false },
        { address: "fe80::1", family: "IPv6", internal: false },
      ],
      Ethernet: [
        { address: "10.0.0.5", family: 4, internal: false },
        { address: "192.168.1.20", family: "IPv4", internal: false },
      ],
      Tailscale: [{ address: "100.101.102.103", family: "IPv4", internal: false }],
      Loopback: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      Empty: undefined,
    });
    assert.deepEqual(out, ["192.168.1.20", "10.0.0.5"]);
  });
});

describe("pairingBaseFor", () => {
  const lan = ["http://192.168.1.20:47834"];
  const https = "https://pc.example.ts.net";

  it("uses the default address when nothing is asked for", () => {
    assert.equal(pairingBaseFor(undefined, lan, https), https);
  });

  it("uses a local network address that is on offer", () => {
    assert.equal(pairingBaseFor(lan[0], lan, https), lan[0]);
  });

  it("ignores an address that is not on offer", () => {
    assert.equal(pairingBaseFor("http://evil.example:47834", lan, https), https);
    assert.equal(pairingBaseFor(lan[0], [], https), https);
    assert.equal(pairingBaseFor({ url: lan[0] }, lan, null), null);
  });
});
