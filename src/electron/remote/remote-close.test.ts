import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { RemoteCloseDispatcher, remoteCloseTargets } from "./remote-close.js";
import { RemoteTerminalRegistry } from "./remote-terminal-registry.js";

function fakeWindow(id: number, url: string, state: { destroyed?: boolean } = {}) {
  const sent: Array<[string, unknown]> = [];
  return {
    sent,
    isDestroyed: () => state.destroyed === true,
    webContents: {
      id,
      isDestroyed: () => state.destroyed === true,
      getURL: () => {
        if (state.destroyed) throw new Error("Object has been destroyed");
        return url;
      },
      send: (channel: string, ...args: unknown[]) => {
        sent.push([channel, args[0]]);
      },
    },
  };
}

const CHANNEL = "remote-close-terminal";
const isAppPage = (url: string) => url.startsWith("file:///app/index.html");

function term(sessionId: string) {
  return {
    sessionId,
    label: sessionId,
    tool: "shell",
    cwd: "C:/work",
    profileKey: "w:p",
    profileName: "Demo",
    workspaceId: "g1",
    workspaceName: "Main",
    accentColor: null,
  };
}

describe("RemoteCloseDispatcher", () => {
  it("forwards a close only to the app window that declared the session", async () => {
    const first = fakeWindow(1, "file:///app/index.html#/");
    const second = fakeWindow(2, "file:///app/index.html#/");
    const windows = [first, second];
    const registry = new RemoteTerminalRegistry();
    registry.set(1, [term("a")]);
    registry.set(2, [term("b")]);
    const dispatcher = new RemoteCloseDispatcher({
      targets: () => remoteCloseTargets(windows, isAppPage, CHANNEL),
    });

    const asked = dispatcher.request("b", registry.originOf("b"));
    assert.deepEqual(first.sent, [], "the other app window is not asked");
    assert.deepEqual(second.sent, [[CHANNEL, { requestId: 1, sessionId: "b" }]]);
    dispatcher.settle(2, { requestId: 1, ok: true });
    assert.deepEqual(await asked, { ok: true });
  });

  it("asks nobody for a session no window declared", async () => {
    const main = fakeWindow(1, "file:///app/index.html");
    const registry = new RemoteTerminalRegistry();
    registry.set(1, [term("a")]);
    const dispatcher = new RemoteCloseDispatcher({
      targets: () => remoteCloseTargets([main], isAppPage, CHANNEL),
    });
    assert.deepEqual(await dispatcher.request("zzz", registry.originOf("zzz")), {
      ok: false,
      code: "unknown_session",
    });
    assert.deepEqual(main.sent, []);
  });

  it("does not forward to a declaring window that is not showing an app page", async () => {
    let url = "file:///app/index.html";
    const win = fakeWindow(1, url);
    win.webContents.getURL = () => url;
    const popup = fakeWindow(2, "https://accounts.example.com/signin");
    const gone = fakeWindow(3, "file:///app/index.html", { destroyed: true });
    const dispatcher = new RemoteCloseDispatcher({
      targets: () => remoteCloseTargets([win, popup, gone], isAppPage, CHANNEL),
    });
    for (const originId of [2, 3, 99]) {
      assert.deepEqual(await dispatcher.request("a", originId), {
        ok: false,
        code: "desktop_unavailable",
      });
    }
    // The declaring window navigated away after it declared.
    url = "https://evil.example/?file:///app/index.html";
    assert.deepEqual(await dispatcher.request("a", 1), { ok: false, code: "desktop_unavailable" });
    assert.deepEqual([win.sent, popup.sent, gone.sent], [[], [], []]);
  });

  it("maps the window's refusals and ignores answers from anyone else", async () => {
    const main = fakeWindow(1, "file:///app/index.html");
    const dispatcher = new RemoteCloseDispatcher({
      targets: () => remoteCloseTargets([main], isAppPage, CHANNEL),
    });
    const refusals = [
      ["busy", "desktop_busy"],
      ["unknown", "unknown_session"],
      ["failed", "failed"],
      ["made-up", "failed"],
    ] as const;
    for (const [index, [reason, code]] of refusals.entries()) {
      const asked = dispatcher.request("a", 1);
      const requestId = index + 1;
      dispatcher.settle(2, { requestId, ok: true });
      dispatcher.settle(1, "ok");
      dispatcher.settle(1, { requestId: 999, ok: true });
      dispatcher.settle(1, { requestId, ok: false, reason });
      // A repeat changes nothing.
      dispatcher.settle(1, { requestId, ok: true });
      assert.deepEqual(await asked, { ok: false, code });
    }
  });

  it("confirms only to the window asked, while pending and while the asker is still connected", async () => {
    const main = fakeWindow(1, "file:///app/index.html");
    const dispatcher = new RemoteCloseDispatcher({
      targets: () => remoteCloseTargets([main], isAppPage, CHANNEL),
    });
    let connected = true;
    const asked = dispatcher.request("a", 1, () => connected);
    assert.equal(dispatcher.confirm(1, 1), true);
    assert.equal(dispatcher.confirm(2, 1), false, "another window");
    assert.equal(dispatcher.confirm(1, 2), false, "no such request");
    assert.equal(dispatcher.confirm(1, "1"), false);
    // The connection that asked is closed (revoked, held or dropped): do not act.
    connected = false;
    assert.equal(dispatcher.confirm(1, 1), false);
    dispatcher.settle(1, { requestId: 1, ok: false, reason: "failed" });
    await asked;
    assert.equal(dispatcher.confirm(1, 1), false, "already answered");

    const throwing = dispatcher.request("a", 1, () => {
      throw new Error("gone");
    });
    assert.equal(dispatcher.confirm(1, 2), false);
    dispatcher.dropOrigin(1);
    assert.deepEqual(await throwing, { ok: false, code: "desktop_unavailable" });
  });

  it("times out a window that never answers, after which it may not act", async () => {
    const main = fakeWindow(1, "file:///app/index.html");
    const dispatcher = new RemoteCloseDispatcher({
      targets: () => remoteCloseTargets([main], isAppPage, CHANNEL),
      timeoutMs: 20,
    });
    const asked = dispatcher.request("a", 1);
    await sleep(40);
    assert.deepEqual(await asked, { ok: false, code: "timeout" });
    assert.equal(dispatcher.confirm(1, 1), false);
  });

  it("answers at once when the window dies between the lookup and the send", async () => {
    const dispatcher = new RemoteCloseDispatcher({
      targets: () => [
        {
          id: 1,
          send: () => {
            throw new Error("Object has been destroyed");
          },
        },
      ],
    });
    assert.deepEqual(await dispatcher.request("a", 1), {
      ok: false,
      code: "desktop_unavailable",
    });
  });
});
