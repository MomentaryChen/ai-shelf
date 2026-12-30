import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deleteThenDiscard } from "./profile-delete.js";

function run(remove: () => Promise<{ success: boolean; error?: string }>) {
  const discarded: string[] = [];
  const result = deleteThenDiscard({
    remove,
    // One profile can be both in the sidebar list and open.
    profileIds: () => ["a", "b", "a"],
    discard: (id) => discarded.push(id),
  });
  return { result, discarded };
}

describe("deleteThenDiscard", () => {
  it("discards every profile of the group once after a successful delete", async () => {
    const { result, discarded } = run(async () => ({ success: true }));
    assert.deepEqual(discarded, []);
    assert.deepEqual(await result, { ok: true });
    assert.deepEqual(discarded, ["a", "b"]);
  });

  it("keeps every terminal and returns the reason when the delete fails", async () => {
    const { result, discarded } = run(async () => ({ success: false, error: "last group" }));
    assert.deepEqual(await result, { ok: false, error: "last group" });
    assert.deepEqual(discarded, []);
  });

  it("treats a rejected call as a failure", async () => {
    const { result, discarded } = run(() => Promise.reject(new Error("ipc")));
    assert.deepEqual(await result, { ok: false, error: "ipc" });
    assert.deepEqual(discarded, []);
  });
});
