import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import type { IpcMain } from "electron";
import { installIpcGuard } from "./ipc-guard.js";

type Handler = (event: unknown, ...args: unknown[]) => unknown;

/** Stands in for ipcMain: an emitter plus a handler table. */
class FakeIpc extends EventEmitter {
  readonly handlers = new Map<string, Handler>();
  handle(channel: string, listener: Handler) {
    this.handlers.set(channel, listener);
  }
  handleOnce(channel: string, listener: Handler) {
    this.handlers.set(channel, listener);
  }
}

const event = (url: string | null, parent: unknown = null) => ({
  sender: {},
  senderFrame: url === null ? null : { url, parent },
});
const APP = event("app://page");
const REMOTE = event("https://accounts.google.com/signin?token=secret");

function setup() {
  const ipc = new FakeIpc();
  const warnings: string[] = [];
  installIpcGuard(
    ipc as unknown as IpcMain,
    (url) => url === "app://page",
    (message) => warnings.push(message),
  );
  return { ipc, warnings };
}

describe("installIpcGuard", () => {
  it("runs invoke handlers for app pages with their arguments and result", () => {
    const { ipc, warnings } = setup();
    ipc.handle("sum", (_e, a, b) => Number(a) + Number(b));
    assert.equal(ipc.handlers.get("sum")!(APP, 2, 3), 5);
    assert.deepEqual(warnings, []);
  });

  it("refuses invoke calls from other pages, subframes and dead frames", () => {
    const { ipc } = setup();
    let calls = 0;
    ipc.handle("a", () => ++calls);
    ipc.handleOnce("b", () => ++calls);
    for (const channel of ["a", "b"]) {
      for (const sender of [REMOTE, event("app://page", {}), event(null)]) {
        assert.throws(() => ipc.handlers.get(channel)!(sender), /forbidden: /);
      }
    }
    assert.equal(calls, 0);
  });

  it("delivers sent messages from app pages only, and listeners can still be removed", () => {
    const { ipc } = setup();
    const seen: unknown[] = [];
    const listener = (_e: unknown, value: unknown) => seen.push(value);
    ipc.on("write", listener);
    ipc.emit("write", APP, "ok");
    ipc.emit("write", REMOTE, "bad");
    ipc.emit("write", event(null), "gone");
    assert.deepEqual(seen, ["ok"]);
    ipc.removeListener("write", listener);
    ipc.emit("write", APP, "late");
    assert.deepEqual(seen, ["ok"]);
  });

  it("does not use up a once listener on a refused message", () => {
    const { ipc } = setup();
    let calls = 0;
    ipc.once("ready", () => ++calls);
    ipc.emit("ready", REMOTE);
    ipc.emit("ready", APP);
    assert.equal(calls, 1);
  });

  it("logs once per origin and channel, without the URL", () => {
    const { ipc, warnings } = setup();
    ipc.handle("a", () => 1);
    for (let i = 0; i < 3; i++) {
      assert.throws(() => ipc.handlers.get("a")!(REMOTE));
      ipc.emit("b", REMOTE);
    }
    assert.equal(warnings.length, 2);
    assert.match(warnings[0]!, /"a" from https:\/\/accounts\.google\.com$/);
  });

  it("stops logging when a page makes up channel names", () => {
    const { ipc, warnings } = setup();
    for (let i = 0; i < 1000; i++) ipc.emit(`made-up-${i}`, REMOTE);
    assert.equal(warnings.length, 200);
  });
});
