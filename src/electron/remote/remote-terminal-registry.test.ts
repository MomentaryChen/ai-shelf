import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { REMOTE_PREVIEW_MAX_COLS, REMOTE_PREVIEW_MAX_ROWS } from "../../shared/remote-protocol.js";
import {
  RemoteTerminalRegistry,
  sanitizeRemotePreview,
  sanitizeRemoteTerminals,
} from "./remote-terminal-registry.js";

function term(sessionId: string, label = sessionId) {
  return {
    sessionId,
    label,
    tool: "claude",
    cwd: "C:/work",
    profileKey: "w:p",
    profileName: "Demo",
    workspaceId: "g1",
    workspaceName: "Main",
    accentColor: null,
  };
}

describe("sanitizeRemoteTerminals", () => {
  it("drops rows that are not terminals", () => {
    const out = sanitizeRemoteTerminals([null, 3, {}, { sessionId: 7 }, term("a")]);
    assert.deepEqual(
      out.map((t) => t.sessionId),
      ["a"],
    );
  });

  it("returns nothing for a non-array", () => {
    assert.deepEqual(sanitizeRemoteTerminals({ sessionId: "a" }), []);
  });

  it("keeps the first of two rows with one session id", () => {
    const out = sanitizeRemoteTerminals([term("a", "first"), term("a", "second")]);
    assert.equal(out.length, 1);
    assert.equal(out[0]?.label, "first");
  });

  it("falls back to the session id when the label is empty", () => {
    const out = sanitizeRemoteTerminals([{ ...term("a"), label: "" }]);
    assert.equal(out[0]?.label, "a");
  });

  it("keeps a known agent status and drops an unknown one", () => {
    const out = sanitizeRemoteTerminals([
      { ...term("a"), agentStatus: "waiting_input" },
      { ...term("b"), agentStatus: "exploding" },
    ]);
    assert.equal(out[0]?.agentStatus, "waiting_input");
    assert.equal(out[1]?.agentStatus, undefined);
  });

  it("truncates oversized text", () => {
    const out = sanitizeRemoteTerminals([{ ...term("a"), label: "x".repeat(5000) }]);
    assert.equal(out[0]?.label.length, 300);
  });
});

describe("sanitizeRemotePreview", () => {
  it("keeps a well-formed preview as it is", () => {
    const preview = {
      cols: 80,
      lines: [[["$ ls", null, null]], [], [["ok", "#00ff00", "#102030"]]],
    };
    assert.deepEqual(sanitizeRemotePreview(preview), preview);
  });

  it("drops anything of the wrong shape", () => {
    const bad: unknown[] = [
      null,
      "preview",
      [],
      { lines: [] },
      { cols: 0, lines: [] },
      { cols: 80.5, lines: [] },
      { cols: "80", lines: [] },
      { cols: 80 },
      { cols: 80, lines: "x" },
      { cols: 80, lines: ["x"] },
      { cols: 80, lines: [["x"]] },
      { cols: 80, lines: [[["x", null]]] },
      { cols: 80, lines: [[["x", null, null, null]]] },
      { cols: 80, lines: [[[7, null, null]]] },
    ];
    for (const value of bad) {
      assert.equal(sanitizeRemotePreview(value), undefined, JSON.stringify(value));
    }
  });

  it("drops a preview with a colour that is not lower-case #rrggbb", () => {
    for (const color of ["red", "#FFF", "#ABCDEF", "#12345", "#1234567", "url(x)", 3, undefined]) {
      assert.equal(sanitizeRemotePreview({ cols: 80, lines: [[["x", color, null]]] }), undefined);
      assert.equal(sanitizeRemotePreview({ cols: 80, lines: [[["x", null, color]]] }), undefined);
    }
  });

  it("keeps the bottom rows of a preview that is too tall", () => {
    const lines = Array.from({ length: 100 }, (_, i) => [[`r${i}`, null, null]]);
    const out = sanitizeRemotePreview({ cols: 80, lines });
    assert.equal(out?.lines.length, REMOTE_PREVIEW_MAX_ROWS);
    assert.deepEqual(out?.lines.at(-1), [["r99", null, null]]);
  });

  it("clamps the column count", () => {
    assert.equal(sanitizeRemotePreview({ cols: 5000, lines: [] })?.cols, REMOTE_PREVIEW_MAX_COLS);
  });

  it("cuts a row's text to what its columns can hold", () => {
    const out = sanitizeRemotePreview({
      cols: 10,
      lines: [
        [
          ["a".repeat(30), null, null],
          ["b".repeat(30), "#ff0000", null],
          ["c", null, null],
          ["", null, null],
        ],
      ],
    });
    assert.deepEqual(out?.lines, [
      [
        ["a".repeat(30), null, null],
        ["b".repeat(10), "#ff0000", null],
      ],
    ]);
  });

  it("bounds the runs of a row", () => {
    const runs = Array.from({ length: 100_000 }, () => ["x", null, null]);
    const out = sanitizeRemotePreview({ cols: REMOTE_PREVIEW_MAX_COLS, lines: [runs] });
    assert.equal(out?.lines[0]?.length, REMOTE_PREVIEW_MAX_COLS * 4);
  });
});

describe("sanitizeRemoteTerminals with previews", () => {
  it("keeps a terminal's preview", () => {
    const preview = { cols: 80, lines: [[["hi", null, null]]] };
    const out = sanitizeRemoteTerminals([{ ...term("a"), preview }]);
    assert.deepEqual(out[0]?.preview, preview);
  });

  it("drops a malformed preview and keeps the terminal", () => {
    const out = sanitizeRemoteTerminals([
      { ...term("a"), preview: { cols: 80, lines: [[["hi", "javascript:1", null]]] } },
      { ...term("b"), preview: null },
    ]);
    assert.deepEqual(
      out.map((t) => t.sessionId),
      ["a", "b"],
    );
    assert.equal("preview" in out[0]!, false);
    assert.equal("preview" in out[1]!, false);
  });
});

describe("RemoteTerminalRegistry", () => {
  it("reports a preview change and keeps the preview", () => {
    const reg = new RemoteTerminalRegistry();
    const preview = { cols: 80, lines: [[["one", null, null] as [string, null, null]]] };
    reg.set(1, [term("a")]);
    assert.equal(reg.set(1, [{ ...term("a"), preview }]), true);
    assert.equal(reg.set(1, [{ ...term("a"), preview }]), false);
    assert.deepEqual(reg.list()[0]?.preview, preview);
    assert.equal(reg.set(1, [term("a")]), true);
  });

  it("merges windows and reports whether the list changed", () => {
    const reg = new RemoteTerminalRegistry();
    assert.equal(reg.set(1, [term("a")]), true);
    assert.equal(reg.set(1, [term("a")]), false);
    assert.equal(reg.set(2, [term("b")]), true);
    assert.deepEqual(
      reg.list().map((t) => t.sessionId),
      ["a", "b"],
    );
  });

  it("reports a label change", () => {
    const reg = new RemoteTerminalRegistry();
    reg.set(1, [term("a", "old")]);
    assert.equal(reg.set(1, [term("a", "new")]), true);
    assert.equal(reg.get("a")?.label, "new");
  });

  it("lists a session declared by two windows once", () => {
    const reg = new RemoteTerminalRegistry();
    reg.set(1, [term("a", "from 1")]);
    reg.set(2, [term("a", "from 2")]);
    assert.equal(reg.list().length, 1);
    assert.equal(reg.list()[0]?.label, "from 1");
  });

  it("forgets a window's terminals when it closes", () => {
    const reg = new RemoteTerminalRegistry();
    reg.set(1, [term("a")]);
    assert.equal(reg.dropOrigin(1), true);
    assert.equal(reg.dropOrigin(1), false);
    assert.equal(reg.get("a"), null);
  });

  it("treats an empty declaration as nothing open", () => {
    const reg = new RemoteTerminalRegistry();
    reg.set(1, [term("a")]);
    assert.equal(reg.set(1, []), true);
    assert.deepEqual(reg.list(), []);
  });

  it("names the window whose declaration is listed for a session", () => {
    const reg = new RemoteTerminalRegistry();
    reg.set(4, [term("a")]);
    reg.set(7, [term("a"), term("b")]);
    assert.equal(reg.originOf("a"), 4, "the first window to declare it, as in list()");
    assert.equal(reg.originOf("b"), 7);
    assert.equal(reg.originOf("nope"), null);
    reg.dropOrigin(4);
    assert.equal(reg.originOf("a"), 7);
  });
});

describe("workspace of a declared terminal (Revision 5)", () => {
  it("keeps the workspace id and name a window declared", () => {
    const out = sanitizeRemoteTerminals([term("a")]);
    assert.equal(out[0]?.workspaceId, "g1");
    assert.equal(out[0]?.workspaceName, "Main");
  });

  it("caps both and turns anything that is not text into an empty string", () => {
    const out = sanitizeRemoteTerminals([
      { ...term("a"), workspaceId: "i".repeat(999), workspaceName: "n".repeat(999) },
      { ...term("b"), workspaceId: 7, workspaceName: { name: "x" } },
      { sessionId: "c" },
    ]);
    assert.equal(out[0]?.workspaceId.length, 300);
    assert.equal(out[0]?.workspaceName.length, 120);
    assert.deepEqual([out[1]?.workspaceId, out[1]?.workspaceName], ["", ""]);
    assert.deepEqual([out[2]?.workspaceId, out[2]?.workspaceName], ["", ""]);
  });
});
