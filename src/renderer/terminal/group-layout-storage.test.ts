import assert from "node:assert/strict";
import { it } from "node:test";
import { MAX_LAYOUT_PANES } from "ai-shelf";
import { MAX_SYNC_PANES_PER_LAYOUT } from "../../shared/sync-limits.js";
import { MAX_GROUP_PANES } from "./group-layout-storage.js";

it("can save and sync as many panes as a profile can open", () => {
  assert.equal(MAX_LAYOUT_PANES, MAX_GROUP_PANES);
  assert.equal(MAX_SYNC_PANES_PER_LAYOUT, MAX_GROUP_PANES);
});
