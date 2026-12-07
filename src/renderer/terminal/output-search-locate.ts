/** Map a PTY logical line onto the xterm logical lines still in scrollback. */

export function alignPtyLine(ptyLine: number, ptyLineCount: number, viewLineCount: number): number {
  if (viewLineCount <= 0) return -1;
  const dropped = Math.max(0, ptyLineCount - viewLineCount);
  return ptyLine - dropped;
}

export function normalizeOutputLine(text: string): string {
  return text.replace(/\s+$/u, "");
}

/**
 * Index of the logical line to reveal. Prefers the line that lines up once
 * older PTY history (trimmed out of xterm) is dropped, then the closest line
 * with the same text.
 */
export function pickLogicalLine(
  lines: readonly string[],
  hit: { line: number; lineText: string; lineCount: number },
): number {
  if (lines.length === 0) return -1;
  const wanted = normalizeOutputLine(hit.lineText);
  const aligned = alignPtyLine(hit.line, hit.lineCount, lines.length);
  if (
    aligned >= 0 &&
    aligned < lines.length &&
    normalizeOutputLine(lines[aligned] ?? "") === wanted
  ) {
    return aligned;
  }
  const target = aligned >= 0 ? aligned : lines.length - 1;
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < lines.length; i++) {
    if (normalizeOutputLine(lines[i] ?? "") !== wanted) continue;
    const dist = Math.abs(i - target);
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  }
  return best;
}

/** Column on a wrapped logical line → cell on one physical row. */
export function wrappedBufferCell(
  col: number,
  cols: number,
  physicalRows: number,
): { rowOffset: number; col: number } {
  const width = Math.max(1, cols);
  const rows = Math.max(1, physicalRows);
  const safeCol = Math.max(0, col);
  const rowOffset = Math.min(rows - 1, Math.floor(safeCol / width));
  const raw = safeCol - rowOffset * width;
  return { rowOffset, col: Math.min(raw, width - 1) };
}
