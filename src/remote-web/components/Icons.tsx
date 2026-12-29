import type { ReactNode } from "react";
import iconUrl from "../../assets/icon.svg";
import type { TerminalStatusKind } from "../lib/terminals.js";

/** Line icons, lucide style: 24px grid, round caps, no fill. */
const PATHS = {
  back: <path d="M19 12H5M12 19l-7-7 7-7" />,
  chevLeft: <path d="M15 18l-6-6 6-6" />,
  chevRight: <path d="M9 18l6-6-6-6" />,
  chevUp: <path d="M18 15l-6-6-6 6" />,
  chevDown: <path d="M6 9l6 6 6-6" />,
  arrowDown: <path d="M12 5v14M19 12l-7 7-7-7" />,
  paste: (
    <>
      <rect x="8" y="2" width="8" height="4" rx="1" />
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12.5h.01M18 12.5h.01M10 12.5h4M8 16h8" />
    </>
  ),
  phone: (
    <>
      <rect x="6" y="2" width="12" height="20" rx="2" />
      <path d="M11 18h2" />
    </>
  ),
  monitor: (
    <>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </>
  ),
  sliders: <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />,
  qr: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3h-3zM21 14v.01M21 21v-3M17 21h-3" />
    </>
  ),
  logout: <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />,
  alert: (
    <path d="M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
  ),
  enter: <path d="M9 10l-5 5 5 5M20 4v7a4 4 0 0 1-4 4H4" />,
  unlock: (
    <>
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 9.9-1" />
    </>
  ),
  close: <path d="M18 6L6 18M6 6l12 12" />,
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon(props: { name: IconName; size?: number; strokeWidth?: number }) {
  const size = props.size ?? 20;
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={props.strokeWidth ?? 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[props.name]}
    </svg>
  );
}

/** The AI Shelf mark: src/assets/icon.svg as it is, served as a file of its own. */
export function BrandIcon(props: { size?: number }) {
  const size = props.size ?? 28;
  return <img className="brand-icon" src={iconUrl} width={size} height={size} alt="" />;
}

/** A turning arc, for "busy" in banners. */
export function Spinner(props: { size?: number }) {
  const size = props.size ?? 16;
  return (
    <svg
      className="icon spin"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M8 2a6 6 0 1 1-6 6" />
    </svg>
  );
}

/**
 * The five terminal states. Each has its own shape as well as its own colour,
 * so they can be told apart without colour: pulsing dot, turning arc, pause
 * bars, hollow ring, crossed box.
 */
export function StateGlyph(props: { kind: TerminalStatusKind; size?: number }) {
  const size = props.size ?? 14;
  const common = {
    className: `glyph glyph-${props.kind}`,
    width: size,
    height: size,
    viewBox: "0 0 14 14",
    "aria-hidden": true,
  } as const;
  switch (props.kind) {
    case "waiting":
      return (
        <span className="glyph glyph-waiting" style={{ width: size, height: size }} aria-hidden>
          <span className="glyph-waiting-ring" />
          <span className="glyph-waiting-dot" />
        </span>
      );
    case "running":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M7 1.5a5.5 5.5 0 1 1-5.5 5.5" />
        </svg>
      );
    case "stalled":
      return (
        <svg {...common} fill="currentColor">
          <rect x="2.5" y="2" width="3.2" height="10" rx="1" />
          <rect x="8.3" y="2" width="3.2" height="10" rx="1" />
        </svg>
      );
    case "idle":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="7" cy="7" r="4.2" />
        </svg>
      );
    case "exited":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <rect x="1.8" y="1.8" width="10.4" height="10.4" rx="2" />
          <path d="M5 5l4 4M9 5l-4 4" />
        </svg>
      );
  }
}
