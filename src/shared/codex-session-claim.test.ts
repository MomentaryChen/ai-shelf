import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  claimCodexRollouts,
  type CodexRolloutCandidate,
  type CodexWaiterRef,
} from "./codex-session-claim.js";

const file = (
  id: string,
  cwd: string | null,
  mtimeMs: number,
  eligibleSessionIds: string[],
): CodexRolloutCandidate => ({ id, cwd, mtimeMs, eligibleSessionIds });

const waiter = (sessionId: string, cwd: string, startedAt: number): CodexWaiterRef => ({
  sessionId,
  cwd,
  startedAt,
});

describe("claimCodexRollouts", () => {
  it("claims the one new file in that folder", () => {
    const claims = claimCodexRollouts(
      [file("aaaaaaaa-0000-4000-8000-000000000001", "/work/acme", 10, ["pane-a"])],
      [waiter("pane-a", "/work/acme/", 1)],
      false,
    );
    assert.deepEqual(claims, [{ sessionId: "pane-a", id: "aaaaaaaa-0000-4000-8000-000000000001" }]);
  });

  it("does not guess when one pane has two new files", () => {
    const claims = claimCodexRollouts(
      [
        file("aaaaaaaa-0000-4000-8000-000000000001", "/work/acme", 10, ["pane-a"]),
        file("bbbbbbbb-0000-4000-8000-000000000002", "/work/acme", 11, ["pane-a"]),
      ],
      [waiter("pane-a", "/work/acme", 1)],
      false,
    );
    assert.deepEqual(claims, []);
  });

  it("does not give one file to two panes", () => {
    const claims = claimCodexRollouts(
      [file("aaaaaaaa-0000-4000-8000-000000000001", "/work/acme", 10, ["pane-a", "pane-b"])],
      [waiter("pane-a", "/work/acme", 1), waiter("pane-b", "/work/acme", 2)],
      false,
    );
    assert.deepEqual(claims, []);
  });

  it("pairs two panes with two files by start order when timestamps are unique", () => {
    const claims = claimCodexRollouts(
      [
        file("bbbbbbbb-0000-4000-8000-000000000002", "/work/acme", 20, ["pane-a", "pane-b"]),
        file("aaaaaaaa-0000-4000-8000-000000000001", "/work/acme", 10, ["pane-a", "pane-b"]),
      ],
      [waiter("pane-b", "/work/acme", 2), waiter("pane-a", "/work/acme", 1)],
      false,
    );
    assert.deepEqual(claims, [
      { sessionId: "pane-a", id: "aaaaaaaa-0000-4000-8000-000000000001" },
      { sessionId: "pane-b", id: "bbbbbbbb-0000-4000-8000-000000000002" },
    ]);
  });

  it("drops the pair when file times or start times tie", () => {
    const tiedFiles = claimCodexRollouts(
      [
        file("aaaaaaaa-0000-4000-8000-000000000001", "/work/acme", 10, ["pane-a", "pane-b"]),
        file("bbbbbbbb-0000-4000-8000-000000000002", "/work/acme", 10, ["pane-a", "pane-b"]),
      ],
      [waiter("pane-a", "/work/acme", 1), waiter("pane-b", "/work/acme", 2)],
      false,
    );
    const tiedStarts = claimCodexRollouts(
      [
        file("aaaaaaaa-0000-4000-8000-000000000001", "/work/acme", 10, ["pane-a", "pane-b"]),
        file("bbbbbbbb-0000-4000-8000-000000000002", "/work/acme", 11, ["pane-a", "pane-b"]),
      ],
      [waiter("pane-a", "/work/acme", 1), waiter("pane-b", "/work/acme", 1)],
      false,
    );
    assert.deepEqual(tiedFiles, []);
    assert.deepEqual(tiedStarts, []);
  });

  it("gives a file only to the pane that did not already have it", () => {
    const claims = claimCodexRollouts(
      [
        file("aaaaaaaa-0000-4000-8000-000000000001", "/work/acme", 10, ["pane-a"]),
        file("bbbbbbbb-0000-4000-8000-000000000002", "/work/acme", 20, ["pane-a", "pane-b"]),
      ],
      [waiter("pane-a", "/work/acme", 1), waiter("pane-b", "/work/acme", 2)],
      false,
    );
    assert.deepEqual(claims, [
      { sessionId: "pane-a", id: "aaaaaaaa-0000-4000-8000-000000000001" },
      { sessionId: "pane-b", id: "bbbbbbbb-0000-4000-8000-000000000002" },
    ]);
  });

  it("ignores a file from another folder, a missing cwd, and a case difference on a case-sensitive filesystem", () => {
    const claims = claimCodexRollouts(
      [
        file("aaaaaaaa-0000-4000-8000-000000000001", "/work/other", 10, ["pane-a"]),
        file("bbbbbbbb-0000-4000-8000-000000000002", null, 11, ["pane-a"]),
        file("cccccccc-0000-4000-8000-000000000003", "/Work/Acme", 12, ["pane-a"]),
      ],
      [waiter("pane-a", "/work/acme", 1)],
      false,
    );
    assert.deepEqual(claims, []);
  });

  it("matches a folder ignoring case when the filesystem does", () => {
    const claims = claimCodexRollouts(
      [file("aaaaaaaa-0000-4000-8000-000000000001", "D:\\Work\\Acme", 10, ["pane-a"])],
      [waiter("pane-a", "D:/work/acme", 1)],
      true,
    );
    assert.deepEqual(claims, [{ sessionId: "pane-a", id: "aaaaaaaa-0000-4000-8000-000000000001" }]);
  });
});
