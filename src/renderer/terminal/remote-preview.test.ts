import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { REMOTE_PREVIEW_MAX_COLS, REMOTE_PREVIEW_MAX_ROWS } from "../../shared/remote-protocol";
import {
  buildTerminalPreview,
  normalizeHexColor,
  previewPalette,
  type PreviewBuffer,
  type PreviewBufferCell,
  type PreviewBufferLine,
} from "./remote-preview";

type Color = null | { palette: number } | { rgb: number };

interface CellSpec {
  chars?: string;
  width?: number;
  fg?: Color;
  bg?: Color;
  inverse?: boolean;
  invisible?: boolean;
}

function cell(spec: CellSpec): PreviewBufferCell {
  const fg = spec.fg ?? null;
  const bg = spec.bg ?? null;
  const value = (c: Color) => (c === null ? -1 : "rgb" in c ? c.rgb : c.palette);
  return {
    getChars: () => spec.chars ?? "",
    getWidth: () => spec.width ?? 1,
    isFgDefault: () => fg === null,
    isFgPalette: () => fg !== null && "palette" in fg,
    isFgRGB: () => fg !== null && "rgb" in fg,
    getFgColor: () => value(fg),
    isBgDefault: () => bg === null,
    isBgPalette: () => bg !== null && "palette" in bg,
    isBgRGB: () => bg !== null && "rgb" in bg,
    getBgColor: () => value(bg),
    // xterm answers these two with a number.
    isInverse: () => (spec.inverse ? 0x4000000 : 0),
    isInvisible: () => (spec.invisible ? 0x40000000 : 0),
  };
}

function line(cells: CellSpec[], cols: number): PreviewBufferLine {
  return {
    length: cols,
    getCell: (x) => (x < cols ? cell(cells[x] ?? {}) : undefined),
  };
}

/** One spec per character, all with the same colours. */
function text(value: string, style: Omit<CellSpec, "chars"> = {}): CellSpec[] {
  return [...value].map((chars) => ({ ...style, chars }));
}

function buffer(rows: CellSpec[][], cols: number, baseY = 0): PreviewBuffer {
  return { baseY, getLine: (y) => (rows[y] ? line(rows[y], cols) : undefined) };
}

const palette = previewPalette({
  foreground: "#EEEEEE",
  background: "#111",
  red: "#ff0000",
  brightBlue: "#0000ffcc",
});

describe("normalizeHexColor", () => {
  it("reads the hex forms a theme uses and nothing else", () => {
    assert.equal(normalizeHexColor("#ABCDEF"), "#abcdef");
    assert.equal(normalizeHexColor("#abc"), "#aabbcc");
    assert.equal(normalizeHexColor("#0f172a30"), "#0f172a");
    assert.equal(normalizeHexColor("rgb(1, 2, 3)"), null);
    assert.equal(normalizeHexColor(undefined), null);
  });
});

describe("previewPalette", () => {
  it("takes the 16 colours from the theme and falls back to xterm's", () => {
    assert.equal(palette.colors.length, 256);
    assert.equal(palette.colors[1], "#ff0000");
    assert.equal(palette.colors[12], "#0000ff");
    assert.equal(palette.colors[2], "#4e9a06");
    assert.equal(palette.foreground, "#eeeeee");
    assert.equal(palette.background, "#111111");
  });

  it("builds the colour cube and the grey ramp", () => {
    assert.equal(palette.colors[16], "#000000");
    assert.equal(palette.colors[196], "#ff0000");
    assert.equal(palette.colors[110], "#87afd7");
    assert.equal(palette.colors[231], "#ffffff");
    assert.equal(palette.colors[232], "#080808");
    assert.equal(palette.colors[255], "#eeeeee");
  });

  it("lets the theme override extended colours", () => {
    assert.equal(previewPalette({ extendedAnsi: ["#123456"] }).colors[16], "#123456");
  });

  it("works without a theme", () => {
    assert.equal(previewPalette(undefined).colors[0], "#2e3436");
  });
});

describe("buildTerminalPreview", () => {
  it("merges neighbouring cells of one colour into a run", () => {
    const rows = [
      [
        ...text("ab"),
        ...text("cd", { fg: { palette: 1 } }),
        ...text("e", { fg: { palette: 1 }, bg: { rgb: 0x102030 } }),
      ],
    ];
    assert.deepEqual(buildTerminalPreview(buffer(rows, 10), 1, 10, palette), {
      cols: 10,
      lines: [
        [
          ["ab", null, null],
          ["cd", "#ff0000", null],
          ["e", "#ff0000", "#102030"],
        ],
      ],
    });
  });

  it("resolves 256-colour indexes and truecolour", () => {
    const rows = [
      [
        ...text("a", { fg: { palette: 196 }, bg: { palette: 232 } }),
        ...text("b", { fg: { rgb: 0x00000a } }),
      ],
    ];
    assert.deepEqual(buildTerminalPreview(buffer(rows, 4), 1, 4, palette).lines, [
      [
        ["a", "#ff0000", "#080808"],
        ["b", "#00000a", null],
      ],
    ]);
  });

  it("swaps the colours of an inverse cell, the defaults included", () => {
    const rows = [
      [
        ...text("a", { inverse: true }),
        ...text("b", { inverse: true, fg: { palette: 1 }, bg: { rgb: 0x00ff00 } }),
      ],
    ];
    assert.deepEqual(buildTerminalPreview(buffer(rows, 4), 1, 4, palette).lines, [
      [
        ["a", "#111111", "#eeeeee"],
        ["b", "#00ff00", "#ff0000"],
      ],
    ]);
  });

  it("keeps a blank in the run before it when the background matches", () => {
    const rows = [[...text("a", { fg: { palette: 1 } }), ...text(" b"), ...text(" c")]];
    assert.deepEqual(buildTerminalPreview(buffer(rows, 8), 1, 8, palette).lines, [
      [
        ["a ", "#ff0000", null],
        ["b c", null, null],
      ],
    ]);
  });

  it("draws empty and invisible cells as blanks and keeps a coloured background", () => {
    const rows = [[{}, ...text("x", { invisible: true, bg: { palette: 1 } }), ...text("y"), {}, {}]];
    assert.deepEqual(buildTerminalPreview(buffer(rows, 8), 1, 8, palette).lines, [
      [
        [" ", null, null],
        [" ", null, "#ff0000"],
        ["y", null, null],
      ],
    ]);
  });

  it("counts a wide character as two columns", () => {
    const wide = (chars: string): CellSpec[] => [{ chars, width: 2 }, { width: 0 }];
    const rows = [[...wide("字"), ...text("a"), ...wide("幕")]];
    assert.deepEqual(buildTerminalPreview(buffer(rows, 5), 1, 5, palette).lines, [
      [["字a幕", null, null]],
    ]);
    // Four columns leave no room for the second half of 幕.
    assert.deepEqual(buildTerminalPreview(buffer(rows, 5), 1, 4, palette).lines, [
      [["字a", null, null]],
    ]);
  });

  it("drops blank rows at the bottom and keeps the ones in between", () => {
    const rows = [text("top"), [], text("mid"), [], []];
    assert.deepEqual(buildTerminalPreview(buffer(rows, 10), 5, 10, palette).lines, [
      [["top", null, null]],
      [],
      [["mid", null, null]],
    ]);
  });

  it("is empty for a blank screen", () => {
    assert.deepEqual(buildTerminalPreview(buffer([[], []], 10), 2, 10, palette), {
      cols: 10,
      lines: [],
    });
  });

  it("reads what is on screen, not the scrollback", () => {
    const rows = [text("old"), text("one"), text("two"), text("below")];
    assert.deepEqual(buildTerminalPreview(buffer(rows, 10, 1), 2, 10, palette).lines, [
      [["one", null, null]],
      [["two", null, null]],
    ]);
  });

  it("keeps the last rows of a tall screen", () => {
    const rows = Array.from({ length: 40 }, (_, i) => text(`r${i}`));
    const out = buildTerminalPreview(buffer(rows, 10), 40, 10, palette);
    assert.equal(out.lines.length, REMOTE_PREVIEW_MAX_ROWS);
    assert.deepEqual(out.lines[0], [["r16", null, null]]);
    assert.deepEqual(out.lines.at(-1), [["r39", null, null]]);
  });

  it("cuts a wide screen at the column limit", () => {
    const rows = [text("x".repeat(200))];
    const out = buildTerminalPreview(buffer(rows, 200), 1, 200, palette);
    assert.equal(out.cols, REMOTE_PREVIEW_MAX_COLS);
    assert.equal(out.lines[0]?.[0]?.[0].length, REMOTE_PREVIEW_MAX_COLS);
  });
});
