import { memo, useMemo, useRef } from "react";
import type { RemotePreviewRun, RemoteTerminalPreview } from "../../shared/remote-protocol.js";
import { useElementWidth, useMonoAdvance } from "../lib/measure.js";
import {
  PREVIEW_MAX_ROWS,
  previewLayout,
  safeHexColor,
  segmentCells,
  trimPreviewRows,
  usedCols,
  type PreviewVariant,
} from "../lib/preview.js";

function Run(props: { run: RemotePreviewRun }) {
  const [text, fg, bg] = props.run;
  return (
    <span style={{ color: safeHexColor(fg), background: safeHexColor(bg) }}>
      {segmentCells(text).map((segment, index) => {
        if (segment.kind === "text") return segment.text;
        if (segment.kind === "rule") {
          return (
            <span key={index} className="thumb-rule" style={{ width: `${segment.cells}ch` }}>
              {"\u00a0"}
            </span>
          );
        }
        return (
          <span key={index} className="thumb-cell" style={{ width: `${segment.cells}ch` }}>
            {segment.text}
          </span>
        );
      })}
    </span>
  );
}

export interface PreviewProps {
  preview: RemoteTerminalPreview;
  variant: PreviewVariant;
  /** Drawn without colour: the process has exited. */
  faded?: boolean;
}

/**
 * A terminal's screen as real monospace text, laid out at one size and scaled
 * as a block to the card: the layout stays the terminal's own, only smaller.
 */
export const Preview = memo(function Preview({ preview, variant, faded }: PreviewProps) {
  const box = useRef<HTMLSpanElement>(null);
  // The screen sits 4px in from each side of the card.
  const width = Math.max(0, useElementWidth(box) - 8);
  const advance = useMonoAdvance();
  const rows = useMemo(
    () => trimPreviewRows(preview.lines, PREVIEW_MAX_ROWS[variant]),
    [preview, variant],
  );
  const cols = useMemo(() => usedCols(rows, preview.cols), [rows, preview.cols]);
  const layout = previewLayout({
    cols,
    rowCount: rows.length,
    width,
    advance,
    readable: variant === "waiting",
  });

  return (
    <span
      ref={box}
      className={`thumb${faded ? " thumb-faded" : ""}${layout.clipped ? " thumb-clipped" : ""}`}
      style={{ height: Math.round(layout.height) + 12 }}
      aria-hidden="true"
    >
      <span
        className="thumb-screen"
        style={{ width: layout.innerWidth, transform: `scale(${layout.scale})` }}
      >
        {rows.map((row, index) => (
          <span key={index} className="thumb-row">
            {row.length === 0
              ? "\u00a0"
              : row.map((run, runIndex) => <Run key={runIndex} run={run} />)}
          </span>
        ))}
      </span>
    </span>
  );
});
