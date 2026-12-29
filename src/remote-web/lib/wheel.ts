/** Largest coordinate the pre-SGR mouse encoding can carry (one byte, offset 32). */
const LEGACY_MAX_CELL = 223;

/**
 * The bytes a terminal sends for one wheel notch when the program has asked for
 * mouse events. `col` and `row` are 1-based cells. Null when the legacy
 * encoding cannot express the position.
 */
export function wheelReport(
  direction: "up" | "down",
  col: number,
  row: number,
  sgr: boolean,
): string | null {
  const button = direction === "up" ? 64 : 65;
  const x = Math.max(1, Math.round(col));
  const y = Math.max(1, Math.round(row));
  if (sgr) return `\x1b[<${button};${x};${y}M`;
  if (x > LEGACY_MAX_CELL || y > LEGACY_MAX_CELL) return null;
  return `\x1b[M${String.fromCharCode(32 + button, 32 + x, 32 + y)}`;
}

/**
 * Follows DECSET/DECRST 1006 in the output stream. xterm.js knows whether the
 * program wants mouse events but does not say which encoding it asked for.
 */
export function nextSgrMouseMode(
  current: boolean,
  params: readonly number[],
  set: boolean,
): boolean {
  return params.includes(1006) ? set : current;
}
