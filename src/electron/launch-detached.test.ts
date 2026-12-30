import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { launchDetached, launchFirst } from "./launch-detached.js";

const MISSING = "ai-shelf-no-such-program";

describe("launchDetached", () => {
  it("tells a started program from a missing one", async () => {
    assert.equal(await launchDetached(process.execPath, ["-e", ""]), true);
    assert.equal(await launchDetached(MISSING, []), false);
  });
});

describe("launchFirst", () => {
  it("goes on to the next program when one is missing", async () => {
    const started = await launchFirst([[MISSING], [process.execPath, "-e", ""], [MISSING]]);
    assert.equal(started, process.execPath);
  });

  it("returns null when none can be started", async () => {
    assert.equal(await launchFirst([[MISSING], [`${MISSING}-2`]]), null);
  });
});
