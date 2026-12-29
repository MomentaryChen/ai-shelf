import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RemoteTerminalRegistry, sanitizeRemoteTerminals } from "./remote-terminal-registry.js";

function term(sessionId: string, label = sessionId) {
  return {
    sessionId,
    label,
    tool: "claude",
    cwd: "C:/work",
    profileKey: "w:p",
    profileName: "Demo",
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

describe("RemoteTerminalRegistry", () => {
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
});
