import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProfileForest } from "../types";
import { preferredVisibleGroupId } from "./visible-group.js";

describe("preferredVisibleGroupId", () => {
  it("skips a group id that is no longer in the forest", () => {
    const forest: ProfileForest = {
      groups: [{ id: "work", name: "Work", profileCount: 0, updatedAt: null, profiles: [] }],
      lastActiveGroupId: "work",
      lastActiveProfileId: null,
      lastActiveByGroup: {},
    };
    assert.equal(preferredVisibleGroupId(forest, ["profiles", "work"]), "work");
    assert.equal(preferredVisibleGroupId(forest, ["missing"]), "work");
    assert.equal(preferredVisibleGroupId(null, ["work"]), null);
  });
});
