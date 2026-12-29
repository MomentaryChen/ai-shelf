import {
  REMOTE_MAX_COLS,
  REMOTE_MAX_ROWS,
  REMOTE_MIN_COLS,
  REMOTE_MIN_ROWS,
} from "../../shared/remote-protocol.js";

/** Below this the glyphs stop being readable; the grid scrolls sideways instead. */
export const MIN_FONT_PX = 7;
/** A narrow desktop pane should not turn into billboard-sized text on the phone. */
export const MAX_MIRROR_FONT_PX = 15;
/** Font size "Fit to phone" lays the grid out for. */
export const COMFORT_FONT_PX = 13;
export const TERMINAL_LINE_HEIGHT = 1.15;
/** Advance width of a monospace glyph relative to the font size, until measured. */
export const DEFAULT_CHAR_WIDTH_RATIO = 0.6;
/** Natural line box of a monospace font relative to the font size, until measured. */
export const DEFAULT_CHAR_HEIGHT_RATIO = 1.2;

const FONT_STEP_PX = 0.5;

export interface FontFitInput {
  availWidth: number;
  cols: number;
  /** Glyph advance width divided by font size. */
  charWidthRatio: number;
  min?: number;
  max?: number;
}

/**
 * Largest font size at which `cols` columns fit in `availWidth`, in half-pixel
 * steps and clamped to [min, max]. At `min` the grid may still be wider than
 * the viewport; the caller lets it scroll horizontally.
 */
export function fitFontSize(input: FontFitInput): number {
  const min = input.min ?? MIN_FONT_PX;
  const max = Math.max(min, input.max ?? MAX_MIRROR_FONT_PX);
  const { availWidth, cols, charWidthRatio } = input;
  if (!(availWidth > 0) || !(cols > 0) || !(charWidthRatio > 0)) return min;
  const exact = availWidth / (cols * charWidthRatio);
  const stepped = Math.floor(exact / FONT_STEP_PX) * FONT_STEP_PX;
  return Math.min(max, Math.max(min, stepped));
}

export interface GridSize {
  cols: number;
  rows: number;
}

export function clampGrid(cols: number, rows: number): GridSize {
  const clamp = (value: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Number.isFinite(value) ? Math.floor(value) : min));
  return {
    cols: clamp(cols, REMOTE_MIN_COLS, REMOTE_MAX_COLS),
    rows: clamp(rows, REMOTE_MIN_ROWS, REMOTE_MAX_ROWS),
  };
}

export interface GridFitInput {
  availWidth: number;
  availHeight: number;
  /** Cell size in CSS pixels at the font size being laid out. */
  cellWidth: number;
  cellHeight: number;
}

/** Columns and rows that fill the viewport, clamped to what the server accepts. */
export function fitGrid(input: GridFitInput): GridSize {
  const { availWidth, availHeight, cellWidth, cellHeight } = input;
  if (!(cellWidth > 0) || !(cellHeight > 0)) return clampGrid(0, 0);
  return clampGrid(availWidth / cellWidth, availHeight / cellHeight);
}

/**
 * Scroll offset that keeps the cursor row (plus a little context below it) in
 * view when the grid is taller than the viewport, e.g. above the keyboard.
 */
export function cursorScrollTop(input: {
  cursorRow: number;
  cellHeight: number;
  viewportHeight: number;
  contentHeight: number;
  /** Rows kept visible under the cursor. */
  marginRows?: number;
}): number {
  const { cursorRow, cellHeight, viewportHeight, contentHeight } = input;
  const max = Math.max(0, contentHeight - viewportHeight);
  if (max === 0 || !(cellHeight > 0)) return 0;
  const bottom = (cursorRow + 1 + (input.marginRows ?? 2)) * cellHeight;
  return Math.min(max, Math.max(0, Math.round(bottom - viewportHeight)));
}
