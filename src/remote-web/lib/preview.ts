import type { RemotePreviewRun } from "../../shared/remote-protocol.js";

/** The preview is laid out at this size, then scaled as a whole to the card. */
export const PREVIEW_FONT_PX = 12;
export const PREVIEW_LINE_PX = 16;
/** Width of one cell as a share of the font size, until the real font is measured. */
export const DEFAULT_MONO_ADVANCE = 0.6;

/** Largest text a preview is drawn at, in CSS pixels. */
const MAX_FONT_PX = 14;
/** Smallest text that still reads; a card that must be readable never goes below it. */
const READABLE_FONT_PX = 11;

export type PreviewVariant = "half" | "wide" | "waiting";

/** How many rows of the screen each kind of card shows, counted from the bottom. */
export const PREVIEW_MAX_ROWS: Record<PreviewVariant, number> = {
  half: 14,
  wide: 8,
  waiting: 12,
};

function isBlank(line: readonly RemotePreviewRun[]): boolean {
  return line.every(([text]) => text.trim().length === 0);
}

/**
 * The rows a card shows: the bottom `maxRows` of the screen once the empty
 * rows under the last output are dropped, without empty rows on top.
 * An all-empty screen keeps one row so the card still has a picture.
 */
export function trimPreviewRows<T extends readonly RemotePreviewRun[]>(
  lines: readonly T[],
  maxRows: number,
): T[] {
  let end = lines.length;
  while (end > 0 && isBlank(lines[end - 1] ?? [])) end -= 1;
  if (end === 0) return lines.slice(0, 1);
  let start = Math.max(0, end - Math.max(1, Math.floor(maxRows)));
  while (start < end - 1 && isBlank(lines[start] ?? [])) start += 1;
  return lines.slice(start, end);
}

/** Narrowest slice of a screen a card shows, so a near-empty screen is not blown up. */
export const PREVIEW_MIN_COLS = 32;

/**
 * Columns a card has to show: up to the last cell any of its rows uses, plus
 * one of margin. A desktop terminal is often far wider than what is on it,
 * and scaling the unused right side into the card only makes the text smaller.
 */
export function usedCols(lines: readonly (readonly RemotePreviewRun[])[], cols: number): number {
  let widest = 0;
  for (const line of lines) {
    let cells = 0;
    let end = 0;
    for (const [text] of line) {
      for (const char of text) {
        cells += isWideCodePoint(char.codePointAt(0) ?? 0) ? 2 : 1;
        if (char.trim().length > 0) end = cells;
      }
    }
    if (end > widest) widest = end;
  }
  const total = Math.max(1, Math.floor(cols));
  return Math.min(total, Math.max(PREVIEW_MIN_COLS, widest + 1));
}

export interface PreviewLayoutInput {
  /** Columns to fit into the card: see `usedCols`. */
  cols: number;
  /** Rows that will be drawn. */
  rowCount: number;
  /** Width of the card's picture area in CSS pixels. */
  width: number;
  /** Cell width as a share of the font size. */
  advance?: number;
  /** Keep the text large enough to read, cutting the right side off if it must. */
  readable?: boolean;
}

export interface PreviewLayout {
  /** Factor for `transform: scale()` on the unscaled block. */
  scale: number;
  /** Unscaled width of the block: `cols` cells. */
  innerWidth: number;
  /** Height of the scaled rows in CSS pixels. */
  height: number;
  /** The right side of the screen does not fit and is cut off. */
  clipped: boolean;
}

/**
 * Scale a `cols`-wide block of monospace text to a card. The whole width fits
 * when it can; text is never drawn larger than 14px, and a `readable` card
 * never smaller than 11px.
 */
export function previewLayout(input: PreviewLayoutInput): PreviewLayout {
  const advance = input.advance && input.advance > 0 ? input.advance : DEFAULT_MONO_ADVANCE;
  const cols = Math.max(1, Math.floor(input.cols));
  const rowCount = Math.max(1, Math.floor(input.rowCount));
  const innerWidth = cols * advance * PREVIEW_FONT_PX;
  const fit = input.width > 0 ? input.width / innerWidth : 0;
  const max = MAX_FONT_PX / PREVIEW_FONT_PX;
  const min = input.readable ? READABLE_FONT_PX / PREVIEW_FONT_PX : 0;
  const scale = Math.min(max, Math.max(min, fit));
  return {
    scale,
    innerWidth,
    height: rowCount * PREVIEW_LINE_PX * scale,
    clipped: scale > fit + 1e-9,
  };
}

/** A piece of one run, as the preview draws it. */
export type PreviewSegment =
  /** Ordinary text, left to the font. */
  | { kind: "text"; text: string }
  /** A horizontal rule `cells` wide (a run of box-drawing dashes). */
  | { kind: "rule"; cells: number }
  /** One symbol in a box exactly `cells` wide, so fallback fonts cannot shift the row. */
  | { kind: "cell"; text: string; cells: 1 | 2 };

const RULE_CHARS: ReadonlySet<string> = new Set(["─", "━", "═", "╌", "┄"]);

/** East Asian wide and fullwidth characters, and emoji: two terminal cells. */
export function isWideCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3041 && code <= 0x33ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xa000 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

/**
 * Split a run so that every symbol outside the basic text ranges gets its own
 * fixed-width box, the way a terminal draws it. Phone monospace fonts lack
 * box-drawing and CJK glyphs; without this the fallback glyphs have another
 * width and the columns stop lining up.
 */
export function segmentCells(text: string): PreviewSegment[] {
  const out: PreviewSegment[] = [];
  let run = "";
  const flush = () => {
    if (run) out.push({ kind: "text", text: run });
    run = "";
  };
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const wide = isWideCodePoint(code);
    if (code < 0x2000 && !wide) {
      run += char;
      continue;
    }
    flush();
    const last = out[out.length - 1];
    if (RULE_CHARS.has(char)) {
      if (last?.kind === "rule") last.cells += 1;
      else out.push({ kind: "rule", cells: 1 });
    } else {
      out.push({ kind: "cell", text: char, cells: wide ? 2 : 1 });
    }
  }
  flush();
  return out;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Colours come from the desktop over the wire; only plain `#rrggbb` reaches a style. */
export function safeHexColor(color: string | null | undefined): string | undefined {
  return typeof color === "string" && HEX_COLOR.test(color) ? color : undefined;
}
