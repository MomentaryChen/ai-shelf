import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  REMOTE_MAX_COLS,
  REMOTE_MAX_ROWS,
  REMOTE_MIN_COLS,
  REMOTE_MIN_ROWS,
} from "../../shared/remote-protocol.js";
import {
  MAX_MIRROR_FONT_PX,
  MIN_FONT_PX,
  clampGrid,
  cursorScrollTop,
  fitFontSize,
  fitGrid,
} from "./font-fit.js";

describe("fitFontSize", () => {
  it("picks the largest half-pixel size whose columns fit", () => {
    // 360 / (50 * 0.6) = 12 exactly
    assert.equal(fitFontSize({ availWidth: 360, cols: 50, charWidthRatio: 0.6 }), 12);
    // 360 / (80 * 0.6) = 7.5
    assert.equal(fitFontSize({ availWidth: 360, cols: 80, charWidthRatio: 0.6 }), 7.5);
    // 400 / (64 * 0.6) = 10.41… → 10
    assert.equal(fitFontSize({ availWidth: 400, cols: 64, charWidthRatio: 0.6 }), 10);
  });

  it("never returns a size whose grid is wider than the viewport, above the minimum", () => {
    for (const cols of [40, 57, 80, 93]) {
      const size = fitFontSize({ availWidth: 412, cols, charWidthRatio: 0.602 });
      if (size > MIN_FONT_PX) assert.ok(size * 0.602 * cols <= 412, `cols=${cols}`);
    }
  });

  it("clamps to the readable minimum for a wide desktop terminal", () => {
    assert.equal(fitFontSize({ availWidth: 360, cols: 200, charWidthRatio: 0.6 }), MIN_FONT_PX);
  });

  it("clamps to the maximum for a narrow terminal", () => {
    assert.equal(
      fitFontSize({ availWidth: 900, cols: 20, charWidthRatio: 0.6 }),
      MAX_MIRROR_FONT_PX,
    );
  });

  it("honours custom bounds", () => {
    assert.equal(
      fitFontSize({ availWidth: 360, cols: 200, charWidthRatio: 0.6, min: 6, max: 10 }),
      6,
    );
    assert.equal(
      fitFontSize({ availWidth: 900, cols: 20, charWidthRatio: 0.6, min: 6, max: 10 }),
      10,
    );
  });

  it("falls back to the minimum before the layout is known", () => {
    assert.equal(fitFontSize({ availWidth: 0, cols: 80, charWidthRatio: 0.6 }), MIN_FONT_PX);
    assert.equal(fitFontSize({ availWidth: 360, cols: 0, charWidthRatio: 0.6 }), MIN_FONT_PX);
    assert.equal(fitFontSize({ availWidth: 360, cols: 80, charWidthRatio: 0 }), MIN_FONT_PX);
  });
});

describe("fitGrid", () => {
  it("fills the viewport with whole cells", () => {
    assert.deepEqual(
      fitGrid({ availWidth: 360, availHeight: 300, cellWidth: 7.8, cellHeight: 17.94 }),
      { cols: 46, rows: 16 },
    );
  });

  it("clamps a tiny viewport to the server minimum", () => {
    assert.deepEqual(fitGrid({ availWidth: 50, availHeight: 20, cellWidth: 8, cellHeight: 18 }), {
      cols: REMOTE_MIN_COLS,
      rows: REMOTE_MIN_ROWS,
    });
  });

  it("clamps a huge viewport to the server maximum", () => {
    assert.deepEqual(
      fitGrid({ availWidth: 100_000, availHeight: 100_000, cellWidth: 8, cellHeight: 18 }),
      { cols: REMOTE_MAX_COLS, rows: REMOTE_MAX_ROWS },
    );
  });

  it("survives an unmeasured cell", () => {
    assert.deepEqual(fitGrid({ availWidth: 360, availHeight: 300, cellWidth: 0, cellHeight: 0 }), {
      cols: REMOTE_MIN_COLS,
      rows: REMOTE_MIN_ROWS,
    });
  });
});

describe("clampGrid", () => {
  it("floors fractions and handles NaN", () => {
    assert.deepEqual(clampGrid(80.9, 24.2), { cols: 80, rows: 24 });
    assert.deepEqual(clampGrid(Number.NaN, Number.NaN), {
      cols: REMOTE_MIN_COLS,
      rows: REMOTE_MIN_ROWS,
    });
  });
});

describe("cursorScrollTop", () => {
  const base = { cellHeight: 10, viewportHeight: 100, contentHeight: 400 };

  it("stays at the top while the cursor is in the first screenful", () => {
    assert.equal(cursorScrollTop({ ...base, cursorRow: 3 }), 0);
  });

  it("scrolls so the cursor row and its margin sit above the bottom edge", () => {
    // rows 0..19, two margin rows → bottom edge at (19 + 1 + 2) * 10 = 220
    assert.equal(cursorScrollTop({ ...base, cursorRow: 19 }), 120);
  });

  it("does not scroll past the end", () => {
    assert.equal(cursorScrollTop({ ...base, cursorRow: 39 }), 300);
  });

  it("does nothing when the grid already fits", () => {
    assert.equal(cursorScrollTop({ ...base, contentHeight: 80, cursorRow: 7 }), 0);
  });
});
