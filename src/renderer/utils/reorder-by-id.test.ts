import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { moveBesideId } from "./reorder-by-id.js";

const move = (drag: string, drop: string, zone: "above" | "below") =>
  moveBesideId(["a", "b", "c", "d"], drag, drop, zone, (id) => id)?.join("") ?? null;

describe("moveBesideId", () => {
  it("lands on the chosen side whichever way the item moves", () => {
    assert.equal(move("a", "c", "above"), "bacd");
    assert.equal(move("a", "c", "below"), "bcad");
    assert.equal(move("d", "b", "above"), "adbc");
    assert.equal(move("d", "b", "below"), "abdc");
  });

  it("returns null when nothing would change", () => {
    assert.equal(move("a", "b", "above"), null);
    assert.equal(move("b", "a", "below"), null);
    assert.equal(move("a", "a", "below"), null);
  });

  it("returns null for unknown ids", () => {
    assert.equal(move("x", "a", "above"), null);
    assert.equal(move("a", "x", "above"), null);
  });
});
