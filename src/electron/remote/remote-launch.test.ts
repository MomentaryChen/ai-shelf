import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  REMOTE_LAUNCH_MAX_LAUNCHERS,
  REMOTE_LAUNCH_MAX_PROFILES,
  isRemoteLaunchId,
  type RemoteCreateTerminalRequest,
  type RemoteLaunchProfileInfo,
} from "../../shared/remote-protocol.js";
import {
  RemoteLaunchCatalog,
  RemoteLaunchDispatcher,
  remoteLaunchTargets,
  sanitizeRemoteLaunchOptions,
  type RemoteLaunchTarget,
} from "./remote-launch.js";

function offer(profileKey: string, tools = ["shell", "claude"]): RemoteLaunchProfileInfo {
  return {
    profileKey,
    profileName: profileKey.toUpperCase(),
    groupId: "g1",
    groupName: "Work",
    accentColor: null,
    launchers: tools.map((tool, i) => ({ tool, label: tool, isDefault: i === 0 })),
  };
}

/** Ids that say what they were made for, in the order they were asked for. */
function countingIds() {
  let n = 0;
  return () => `id${String((n += 1))}`;
}

describe("sanitizeRemoteLaunchOptions", () => {
  it("keeps well-formed profiles and launchers", () => {
    assert.deepEqual(sanitizeRemoteLaunchOptions([offer("w:a")]), [offer("w:a")]);
  });

  it("drops what is malformed and caps what is long", () => {
    const out = sanitizeRemoteLaunchOptions([
      null,
      "x",
      { profileKey: "", launchers: [{ tool: "shell" }] },
      { profileKey: "w:none", launchers: [] },
      { profileKey: "w:bad", launchers: "shell" },
      {
        profileKey: "w:a",
        profileName: "n".repeat(500),
        groupId: 9,
        groupName: 7,
        accentColor: 3,
        launchers: [
          { tool: "shell", label: "Shell", isDefault: "yes" },
          { tool: "shell", label: "again" },
          { tool: "", label: "empty" },
          { tool: "t".repeat(200) },
          7,
          { tool: "claude" },
        ],
      },
      { profileKey: "w:a", launchers: [{ tool: "shell" }] },
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0]?.profileName.length, 120);
    assert.equal(out[0]?.groupName, "");
    assert.equal(out[0]?.groupId, "");
    assert.equal(out[0]?.accentColor, null);
    assert.deepEqual(out[0]?.launchers, [
      { tool: "shell", label: "Shell", isDefault: false },
      { tool: "claude", label: "claude", isDefault: false },
    ]);
    assert.deepEqual(sanitizeRemoteLaunchOptions({ profileKey: "w:a" }), []);
  });

  it("bounds how much one window can offer", () => {
    const many = Array.from({ length: REMOTE_LAUNCH_MAX_PROFILES + 5 }, (_, i) =>
      offer(
        `w:${String(i)}`,
        Array.from({ length: REMOTE_LAUNCH_MAX_LAUNCHERS + 5 }, (_, j) => `tool${String(j)}`),
      ),
    );
    const out = sanitizeRemoteLaunchOptions(many);
    assert.equal(out.length, REMOTE_LAUNCH_MAX_PROFILES);
    assert.equal(out[0]?.launchers.length, REMOTE_LAUNCH_MAX_LAUNCHERS);
  });
});

describe("RemoteLaunchCatalog", () => {
  it("offers ids of its own and resolves them to the window's values", () => {
    const catalog = new RemoteLaunchCatalog(countingIds());
    assert.equal(catalog.set(1, [offer("w:a")]), true);
    const [profile] = catalog.list();
    assert.ok(profile);
    assert.equal(profile.profileKey, "w:a");
    assert.equal(profile.group, "Work");
    const claude = profile.launchers.find((l) => l.tool === "claude");
    assert.ok(claude);
    assert.deepEqual(catalog.resolve(profile.id, claude.id), {
      originId: 1,
      profileKey: "w:a",
      tool: "claude",
    });
  });

  it("makes random ids by default, valid on the wire and different every time", () => {
    const seen = new Set<string>(["w1:p1", "shell", "claude"]);
    const catalog = new RemoteLaunchCatalog();
    catalog.set(1, [offer("w1:p1")]);
    const [profile] = catalog.list();
    assert.ok(profile);
    for (const id of [profile.id, ...profile.launchers.map((l) => l.id)]) {
      assert.equal(isRemoteLaunchId(id), true);
      assert.equal(seen.has(id), false);
      seen.add(id);
      assert.ok(id.length >= 16);
    }
  });

  it("refuses ids it never offered, and the desktop's own names used as ids", () => {
    const catalog = new RemoteLaunchCatalog(countingIds());
    catalog.set(1, [offer("w:a")]);
    const [profile] = catalog.list();
    assert.ok(profile);
    const launcherId = profile.launchers[0]?.id ?? "";
    assert.equal(catalog.resolve("nope", launcherId), null);
    assert.equal(catalog.resolve(profile.id, "nope"), null);
    assert.equal(catalog.resolve("w:a", "claude"), null);
    assert.equal(catalog.resolve(profile.id, "shell"), null);
    // The two kinds of id are not interchangeable.
    assert.equal(catalog.resolve(launcherId, profile.id), null);
  });

  it("refuses a launcher the chosen profile does not offer", () => {
    const catalog = new RemoteLaunchCatalog(countingIds());
    catalog.set(1, [offer("w:a", ["shell"]), offer("w:b", ["shell", "claude"])]);
    const [a, b] = catalog.list();
    assert.ok(a && b);
    const claude = b.launchers.find((l) => l.tool === "claude");
    assert.ok(claude);
    assert.notEqual(catalog.resolve(b.id, claude.id), null);
    assert.equal(catalog.resolve(a.id, claude.id), null);
  });

  it("keeps an id while the choice is offered and never honours it afterwards", () => {
    const catalog = new RemoteLaunchCatalog(countingIds());
    catalog.set(1, [offer("w:a")]);
    const before = catalog.list()[0];
    assert.ok(before);
    const launcherId = before.launchers[1]?.id ?? "";
    // An unrelated change leaves the ids a phone is looking at alone.
    assert.equal(catalog.set(1, [offer("w:a"), offer("w:b")]), true);
    assert.equal(catalog.list()[0]?.id, before.id);
    assert.equal(catalog.set(1, [offer("w:a"), offer("w:b")]), false);

    assert.equal(catalog.set(1, [offer("w:b")]), true);
    assert.equal(catalog.resolve(before.id, launcherId), null);
    // Offered again later, it comes back under a new id: the old one stays dead.
    catalog.set(1, [offer("w:a"), offer("w:b")]);
    const again = catalog.list().find((p) => p.profileKey === "w:a");
    assert.ok(again);
    assert.notEqual(again.id, before.id);
    assert.equal(catalog.resolve(before.id, launcherId), null);
  });

  it("uses another window that offers the profile when the first cannot act", () => {
    const catalog = new RemoteLaunchCatalog(countingIds());
    catalog.set(1, [offer("w:a")]);
    catalog.set(2, [offer("w:a")]);
    const a = catalog.list()[0];
    assert.ok(a);
    const launcherId = a.launchers[0]?.id ?? "";
    assert.equal(catalog.resolve(a.id, launcherId, (id) => id !== 1)?.originId, 2);
    assert.equal(catalog.resolve(a.id, launcherId, () => true)?.originId, 1);
    assert.equal(
      catalog.resolve(a.id, launcherId, () => false),
      null,
    );
  });

  it("gives a profile to the first window that declared it, then to the next", () => {
    const catalog = new RemoteLaunchCatalog(countingIds());
    catalog.set(1, [offer("w:a")]);
    catalog.set(2, [offer("w:a"), offer("w:b")]);
    const list = catalog.list();
    assert.deepEqual(
      list.map((p) => p.profileKey),
      ["w:a", "w:b"],
    );
    const a = list[0];
    assert.ok(a);
    const launcherId = a.launchers[0]?.id ?? "";
    assert.equal(catalog.resolve(a.id, launcherId)?.originId, 1);
    // The list a phone sees did not change, but who acts on it did.
    assert.equal(catalog.dropOrigin(1), false);
    assert.equal(catalog.resolve(a.id, launcherId)?.originId, 2);
    assert.equal(catalog.dropOrigin(2), true);
    assert.deepEqual(catalog.list(), []);
    assert.equal(catalog.resolve(a.id, launcherId), null);
  });
});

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

const CHOICE = { originId: 1, profileKey: "w:a", tool: "claude" };
const isAppPage = (url: string) => url.startsWith("file:///app/index.html");

describe("remoteLaunchTargets", () => {
  it("forwards only to windows showing the app's own pages", async () => {
    const main = fakeWindow(1, "file:///app/index.html#/");
    const popup = fakeWindow(2, "https://accounts.example.com/signin");
    const lookalike = fakeWindow(3, "https://evil.example/?file:///app/index.html");
    const gone = fakeWindow(4, "file:///app/index.html", { destroyed: true });
    const windows = [main, popup, lookalike, gone];
    const dispatcher = new RemoteLaunchDispatcher({
      targets: () => remoteLaunchTargets(windows, isAppPage, "remote-create-terminal"),
      timeoutMs: 1000,
    });
    assert.deepEqual(
      remoteLaunchTargets(windows, isAppPage, "remote-create-terminal").map((t) => t.id),
      [1],
    );

    // Even a choice that names one of the other windows goes nowhere.
    for (const originId of [2, 3, 4, 99]) {
      assert.deepEqual(await dispatcher.request({ ...CHOICE, originId }), {
        ok: false,
        code: "desktop_unavailable",
      });
    }
    assert.deepEqual([popup.sent, lookalike.sent, gone.sent], [[], [], []]);

    const asked = dispatcher.request(CHOICE);
    assert.deepEqual(main.sent, [
      ["remote-create-terminal", { requestId: 1, profileKey: "w:a", tool: "claude" }],
    ]);
    dispatcher.settle(1, { requestId: 1, ok: true, sessionId: "s9" });
    assert.deepEqual(await asked, { ok: true, sessionId: "s9" });
  });

  it("stops forwarding to a window that navigated away from the app", async () => {
    let url = "file:///app/index.html";
    const win = fakeWindow(1, url);
    win.webContents.getURL = () => url;
    const dispatcher = new RemoteLaunchDispatcher({
      targets: () => remoteLaunchTargets([win], isAppPage, "c"),
    });
    url = "https://elsewhere.example/";
    assert.deepEqual(await dispatcher.request(CHOICE), { ok: false, code: "desktop_unavailable" });
    assert.deepEqual(win.sent, []);
  });
});

describe("RemoteLaunchDispatcher", () => {
  function rig(timeoutMs = 1000) {
    const requests: RemoteCreateTerminalRequest[] = [];
    let targets: RemoteLaunchTarget[] = [{ id: 1, send: (r) => requests.push(r) }];
    const dispatcher = new RemoteLaunchDispatcher({ targets: () => targets, timeoutMs });
    return {
      dispatcher,
      requests,
      setTargets: (next: RemoteLaunchTarget[]) => {
        targets = next;
      },
    };
  }

  it("says the desktop is unavailable when no app window exists", async () => {
    const { dispatcher, setTargets, requests } = rig();
    setTargets([]);
    assert.deepEqual(await dispatcher.request(CHOICE), { ok: false, code: "desktop_unavailable" });
    assert.deepEqual(requests, []);
  });

  it("sends the window only the catalog's values and maps its refusals", async () => {
    const { dispatcher, requests } = rig();
    const cases = [
      ["busy", "desktop_busy"],
      ["full", "profile_full"],
      ["unknown", "unknown_choice"],
      ["failed", "failed"],
      ["constructor", "failed"],
      [7, "failed"],
    ] as const;
    for (const [reason, code] of cases) {
      const asked = dispatcher.request(CHOICE);
      const request = requests.at(-1);
      assert.ok(request);
      assert.deepEqual(Object.keys(request).sort(), ["profileKey", "requestId", "tool"]);
      dispatcher.settle(1, { requestId: request.requestId, ok: false, reason });
      assert.deepEqual(await asked, { ok: false, code });
    }
  });

  it("ignores an answer from another window, a repeat, and a malformed one", async () => {
    const { dispatcher, requests } = rig();
    const asked = dispatcher.request(CHOICE);
    const requestId = requests[0]?.requestId ?? -1;
    dispatcher.settle(2, { requestId, ok: true, sessionId: "forged" });
    dispatcher.settle(1, null);
    dispatcher.settle(1, { requestId: "1", ok: true, sessionId: "x" });
    dispatcher.settle(1, { requestId: requestId + 1, ok: true, sessionId: "other" });
    dispatcher.settle(1, { requestId, ok: true, sessionId: "s1" });
    dispatcher.settle(1, { requestId, ok: true, sessionId: "s2" });
    assert.deepEqual(await asked, { ok: true, sessionId: "s1" });

    const bad = dispatcher.request(CHOICE);
    dispatcher.settle(1, { requestId: requests[1]?.requestId, ok: true, sessionId: "" });
    assert.deepEqual(await bad, { ok: false, code: "failed" });
  });

  it("times out a window that never answers, and fails what a closed window was asked", async () => {
    const { dispatcher, requests } = rig(20);
    const slow = dispatcher.request(CHOICE);
    await sleep(60);
    assert.deepEqual(await slow, { ok: false, code: "timeout" });
    // A late answer to it changes nothing.
    dispatcher.settle(1, { requestId: requests[0]?.requestId, ok: true, sessionId: "late" });

    const closing = dispatcher.request(CHOICE);
    dispatcher.dropOrigin(2);
    dispatcher.dropOrigin(1);
    assert.deepEqual(await closing, { ok: false, code: "desktop_unavailable" });
  });

  it("confirms a request only to the window asked, while it is pending and still wanted", async () => {
    const { dispatcher, requests } = rig(20);
    let wanted = true;
    const asked = dispatcher.request(CHOICE, () => wanted);
    const requestId = requests[0]?.requestId;
    assert.equal(dispatcher.confirm(1, requestId), true);
    assert.equal(dispatcher.confirm(2, requestId), false, "another window");
    assert.equal(dispatcher.confirm(1, "1"), false, "not a number");
    assert.equal(dispatcher.confirm(1, 999), false, "never asked");

    // The device that asked was revoked or disconnected.
    wanted = false;
    assert.equal(dispatcher.confirm(1, requestId), false);
    wanted = true;

    // Timed out: the window must not start the terminal late.
    await sleep(60);
    assert.deepEqual(await asked, { ok: false, code: "timeout" });
    assert.equal(dispatcher.confirm(1, requestId), false);
  });

  it("lists the windows a request could go to", () => {
    const { dispatcher, setTargets } = rig();
    assert.deepEqual([...dispatcher.targetIds()], [1]);
    setTargets([]);
    assert.deepEqual([...dispatcher.targetIds()], []);
  });

  it("answers at once when the window dies between the lookup and the send", async () => {
    const dispatcher = new RemoteLaunchDispatcher({
      targets: () => [
        {
          id: 1,
          send: () => {
            throw new Error("Object has been destroyed");
          },
        },
      ],
    });
    assert.deepEqual(await dispatcher.request(CHOICE), { ok: false, code: "desktop_unavailable" });
  });
});
