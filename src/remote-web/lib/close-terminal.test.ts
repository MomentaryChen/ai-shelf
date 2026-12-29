import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import {
  CLOSE_ANSWER_TIMEOUT_MS,
  CLOSE_TERMINAL_IDLE,
  CLOSE_VANISH_TIMEOUT_MS,
  closeErrorText,
  closeTerminalTimeoutMs,
  closeWarning,
  closeWarningText,
  reduceCloseTerminal,
  type CloseTerminalEvent,
  type CloseTerminalState,
} from "./close-terminal.js";
import { getMessages } from "./i18n.js";

function run(events: CloseTerminalEvent[], from: CloseTerminalState = CLOSE_TERMINAL_IDLE) {
  return events.reduce(reduceCloseTerminal, from);
}

function listed(...ids: string[]): CloseTerminalEvent {
  return {
    type: "terminals",
    terminals: ids.map((sessionId) => ({ sessionId }) as RemoteTerminalState),
  };
}

const ASK: CloseTerminalEvent = { type: "ask", sessionId: "s1" };
const YES: CloseTerminalEvent = { type: "confirm", sent: true };

describe("reduceCloseTerminal", () => {
  it("asks first: nothing is in flight until the user confirms", () => {
    assert.deepEqual(run([ASK]), { step: "confirm", sessionId: "s1" });
    assert.deepEqual(run([ASK, { type: "cancel" }]), CLOSE_TERMINAL_IDLE);
    assert.deepEqual(run([YES]), CLOSE_TERMINAL_IDLE, "a confirm without a question does nothing");
  });

  it("goes from the question to sending, then waits for the row to leave the list", () => {
    const sent = run([ASK, YES]);
    assert.deepEqual(sent, { step: "sending", sessionId: "s1" });
    const closed = run([{ type: "message", message: { t: "closed", sessionId: "s1" } }], sent);
    assert.deepEqual(closed, { step: "closed", sessionId: "s1" });
    assert.deepEqual(run([listed("s1", "s2")], closed), closed, "still listed");
    assert.deepEqual(run([listed("s2")], closed), CLOSE_TERMINAL_IDLE);
  });

  it("is done as soon as the list no longer has the terminal, whoever closed it", () => {
    assert.deepEqual(run([ASK, listed("s2")]), CLOSE_TERMINAL_IDLE);
    assert.deepEqual(run([ASK, YES, listed()]), CLOSE_TERMINAL_IDLE);
  });

  it("shows the desktop's error, and ignores answers about another session", () => {
    const sent = run([ASK, YES]);
    assert.deepEqual(
      run([{ type: "message", message: { t: "closed", sessionId: "other" } }], sent),
      sent,
    );
    assert.deepEqual(
      run(
        [{ type: "message", message: { t: "close_error", sessionId: "s1", code: "desktop_busy" } }],
        sent,
      ),
      { step: "error", sessionId: "s1", code: "desktop_busy" },
    );
  });

  it("reports offline when the request could not be sent or the connection dropped", () => {
    assert.deepEqual(run([ASK, { type: "confirm", sent: false }]), {
      step: "error",
      sessionId: "s1",
      code: "offline",
    });
    assert.deepEqual(run([ASK, YES, { type: "disconnected" }]), {
      step: "error",
      sessionId: "s1",
      code: "offline",
    });
    assert.deepEqual(run([ASK, { type: "disconnected" }]), { step: "confirm", sessionId: "s1" });
  });

  it("times out an answer that never comes, and stops waiting for a row that never leaves", () => {
    assert.deepEqual(run([ASK, YES, { type: "timeout" }]), {
      step: "error",
      sessionId: "s1",
      code: "timeout",
    });
    const closed: CloseTerminalState = { step: "closed", sessionId: "s1" };
    assert.deepEqual(run([{ type: "timeout" }], closed), CLOSE_TERMINAL_IDLE);
    assert.equal(
      closeTerminalTimeoutMs({ step: "sending", sessionId: "s1" }),
      CLOSE_ANSWER_TIMEOUT_MS,
    );
    assert.equal(closeTerminalTimeoutMs(closed), CLOSE_VANISH_TIMEOUT_MS);
    assert.equal(closeTerminalTimeoutMs({ step: "confirm", sessionId: "s1" }), null);
  });

  it("cannot be dismissed or replaced while a request is in flight", () => {
    const sent = run([ASK, YES]);
    assert.deepEqual(run([{ type: "cancel" }], sent), sent);
    assert.deepEqual(run([{ type: "ask", sessionId: "s2" }], sent), sent);
    // After an error another terminal can be asked about.
    assert.deepEqual(run([{ type: "timeout" }, { type: "ask", sessionId: "s2" }], sent), {
      step: "confirm",
      sessionId: "s2",
    });
  });
});

describe("what the question warns about", () => {
  it("says a program is running for a busy or stalled terminal", () => {
    assert.equal(closeWarning("running"), "running");
    assert.equal(closeWarning("stalled"), "running");
  });

  it("tells waiting, quiet and exited terminals apart", () => {
    assert.equal(closeWarning("waiting"), "waiting");
    assert.equal(closeWarning("idle"), "quiet");
    assert.equal(closeWarning("exited"), "exited");
  });

  it("has a distinct sentence for each, in both languages", () => {
    for (const locale of ["en", "zh"] as const) {
      const messages = getMessages(locale);
      const texts = (["running", "waiting", "quiet", "exited"] as const).map((w) =>
        closeWarningText(w, messages),
      );
      assert.equal(new Set(texts).size, 4);
    }
    assert.match(closeWarningText("running", getMessages("en")), /still running/);
  });

  it("has a text for every error code, and for one it does not know", () => {
    const messages = getMessages("en");
    const codes = [
      "unknown_session",
      "stale",
      "busy",
      "rate_limited",
      "desktop_unavailable",
      "desktop_busy",
      "failed",
      "timeout",
      "offline",
    ] as const;
    assert.equal(new Set(codes.map((code) => closeErrorText(code, messages))).size, codes.length);
    assert.equal(closeErrorText("from_the_future" as never, messages), messages.closeErrFailed);
  });
});
