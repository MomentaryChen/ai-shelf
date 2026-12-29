import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { RemoteAccessState, RemoteDeviceInfo } from "../shared/remote-protocol";
import { remoteIndicatorView } from "./remote-connected-indicator";

function device(id: string, overrides: Partial<RemoteDeviceInfo> = {}): RemoteDeviceInfo {
  return {
    id,
    name: `Phone ${id}`,
    userAgent: "",
    createdAt: 1,
    lastSeenAt: 2,
    connected: true,
    held: false,
    insecureContext: false,
    ...overrides,
  };
}

function stateWith(devices: RemoteDeviceInfo[], overrides: Partial<RemoteAccessState> = {}) {
  const state: RemoteAccessState = {
    enabled: true,
    listening: true,
    port: 1,
    baseUrl: null,
    detectedBaseUrl: null,
    lanEnabled: false,
    lanUrls: [],
    devices,
    connectedCount: devices.filter((d) => d.connected).length,
    pairingRequest: null,
    error: null,
    ...overrides,
  };
  return state;
}

describe("remoteIndicatorView", () => {
  it("shows nothing when no device is connected", () => {
    assert.equal(remoteIndicatorView(stateWith([])), null);
    assert.equal(remoteIndicatorView(stateWith([device("a", { connected: false })])), null);
    assert.equal(
      remoteIndicatorView(stateWith([device("a", { connected: false })], { enabled: false })),
      null,
    );
  });

  it("shows nothing for a state that never arrived or is not one", () => {
    for (const value of [null, undefined, "state", 3, [], {}, { devices: "x" }]) {
      assert.equal(remoteIndicatorView(value), null);
    }
  });

  it("lists the connected devices only, in order", () => {
    const view = remoteIndicatorView(
      stateWith([device("a"), device("b", { connected: false }), device("c", { name: " Tablet " })]),
    );
    assert.deepEqual(view, {
      count: 2,
      devices: [
        { id: "a", name: "Phone a" },
        { id: "c", name: "Tablet" },
      ],
    });
  });

  it("still shows a connection the device list does not explain", () => {
    assert.deepEqual(remoteIndicatorView(stateWith([], { connectedCount: 1 })), {
      count: 1,
      devices: [],
    });
    assert.equal(remoteIndicatorView(stateWith([device("a")], { connectedCount: 3 }))?.count, 3);
  });

  it("shows a connected device even when the feature reads as off", () => {
    assert.equal(remoteIndicatorView(stateWith([device("a")], { enabled: false }))?.count, 1);
  });

  it("does not trust a bad count or bad rows", () => {
    const rows = [device("a"), device("a"), null, { id: 5, connected: true }];
    const view = remoteIndicatorView({ devices: rows, connectedCount: Number.NaN });
    assert.deepEqual(view, { count: 1, devices: [{ id: "a", name: "Phone a" }] });
    assert.equal(remoteIndicatorView({ devices: [], connectedCount: -2 }), null);
  });
});
