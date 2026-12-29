import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RemotePreviewRun } from "../../shared/remote-protocol.js";
import {
  PREVIEW_FONT_PX,
  PREVIEW_LINE_PX,
  previewLayout,
  safeHexColor,
  segmentCells,
  trimPreviewRows,
  usedCols,
} from "./preview.js";

const line = (text: string): RemotePreviewRun[] => [[text, null, null]];
const texts = (lines: RemotePreviewRun[][]) => lines.map((l) => l.map(([t]) => t).join(""));

describe("trimPreviewRows", () => {
  it("keeps the bottom rows and drops the empty ones under the last output", () => {
    const lines = [line("a"), line("b"), line("c"), line(""), line("   ")];
    assert.deepEqual(texts(trimPreviewRows(lines, 2)), ["b", "c"]);
  });

  it("drops empty rows on top of what is left", () => {
    const lines = [line("a"), line(""), line(""), line("b")];
    assert.deepEqual(texts(trimPreviewRows(lines, 3)), ["b"]);
    assert.deepEqual(texts(trimPreviewRows(lines, 4)), ["a", "", "", "b"]);
  });

  it("keeps one row of an empty screen", () => {
    assert.equal(trimPreviewRows([line(""), line("")], 5).length, 1);
    assert.equal(trimPreviewRows([], 5).length, 0);
  });
});

describe("previewLayout", () => {
  it("scales the full width of the terminal to the card", () => {
    const layout = previewLayout({ cols: 120, rowCount: 10, width: 161, advance: 0.6 });
    assert.equal(layout.innerWidth, 120 * 0.6 * PREVIEW_FONT_PX);
    assert.ok(Math.abs(layout.scale * layout.innerWidth - 161) < 1e-6);
    assert.ok(Math.abs(layout.height - 10 * PREVIEW_LINE_PX * layout.scale) < 1e-6);
    assert.equal(layout.clipped, false);
  });

  it("does not blow a narrow terminal up past 14px text", () => {
    const layout = previewLayout({ cols: 20, rowCount: 3, width: 334, advance: 0.6 });
    assert.ok(Math.abs(layout.scale * PREVIEW_FONT_PX - 14) < 1e-6);
    assert.equal(layout.clipped, false);
  });

  it("keeps a readable card at 11px and cuts the right side off", () => {
    const layout = previewLayout({
      cols: 120,
      rowCount: 12,
      width: 334,
      advance: 0.6,
      readable: true,
    });
    assert.ok(Math.abs(layout.scale * PREVIEW_FONT_PX - 11) < 1e-6);
    assert.equal(layout.clipped, true);
  });

  it("fits a phone-sized terminal on a readable card without cutting", () => {
    const layout = previewLayout({
      cols: 41,
      rowCount: 12,
      width: 334,
      advance: 0.6,
      readable: true,
    });
    assert.equal(layout.clipped, false);
    assert.ok(layout.scale * PREVIEW_FONT_PX >= 11);
  });

  it("survives a card that has not been measured yet", () => {
    const layout = previewLayout({ cols: 80, rowCount: 5, width: 0 });
    assert.equal(layout.scale, 0);
    assert.equal(layout.height, 0);
  });
});

describe("segmentCells", () => {
  it("leaves plain text alone", () => {
    assert.deepEqual(segmentCells("pnpm test"), [{ kind: "text", text: "pnpm test" }]);
    assert.deepEqual(segmentCells(""), []);
  });

  it("merges a run of box-drawing dashes into one rule", () => {
    assert.deepEqual(segmentCells("╭───╮"), [
      { kind: "cell", text: "╭", cells: 1 },
      { kind: "rule", cells: 3 },
      { kind: "cell", text: "╮", cells: 1 },
    ]);
  });

  it("boxes symbols and gives wide characters two cells", () => {
    assert.deepEqual(segmentCells("● 架a"), [
      { kind: "cell", text: "●", cells: 1 },
      { kind: "text", text: " " },
      { kind: "cell", text: "架", cells: 2 },
      { kind: "text", text: "a" },
    ]);
  });
});

describe("safeHexColor", () => {
  it("only lets #rrggbb through", () => {
    assert.equal(safeHexColor("#8fbf7f"), "#8fbf7f");
    assert.equal(safeHexColor("red"), undefined);
    assert.equal(safeHexColor("#fff;background:url(x)"), undefined);
    assert.equal(safeHexColor(null), undefined);
  });
});

describe("usedCols", () => {
  it("stops after the last cell that is drawn", () => {
    const lines = [line("x".repeat(50) + "   "), line("short")];
    assert.equal(usedCols(lines, 120), 51);
  });

  it("counts wide characters as two cells and adds runs up", () => {
    const lines: RemotePreviewRun[][] = [
      [
        ["架".repeat(20), null, null],
        ["ab", "#ffffff", null],
      ],
    ];
    assert.equal(usedCols(lines, 120), 43);
  });

  it("never goes past the terminal or below the minimum", () => {
    assert.equal(usedCols([line("x".repeat(200))], 120), 120);
    assert.equal(usedCols([line("$")], 120), 32);
    assert.equal(usedCols([line("$")], 20), 20);
  });
});
