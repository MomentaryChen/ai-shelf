import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPrivateIpv4, lanAddresses } from "./lan-addresses.js";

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
