import type { ITheme } from "@xterm/xterm";
import type { PaletteName } from "../lib/theme.js";

/** No web fonts: the page may not load anything from another origin. */
export const TERMINAL_FONT_FAMILY =
  'ui-monospace, "Cascadia Mono", "Roboto Mono", "Noto Sans Mono", "Droid Sans Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';

/** Warm near-black, to sit inside the shelf look. */
const WARM: ITheme = {
  background: "#0d0a08",
  foreground: "#d9cec1",
  cursor: "#e2a184",
  cursorAccent: "#0d0a08",
  selectionBackground: "#c97b5a59",
  black: "#2a221c",
  brightBlack: "#8f8275",
  red: "#ec6f86",
  brightRed: "#f593a5",
  green: "#8fbf7f",
  brightGreen: "#a9d49a",
  yellow: "#e0b04e",
  brightYellow: "#edc777",
  blue: "#7fa9d8",
  brightBlue: "#9dc0e6",
  magenta: "#c79bd6",
  brightMagenta: "#dab8e6",
  cyan: "#6fc2c0",
  brightCyan: "#8fd6d4",
  white: "#d9cec1",
  brightWhite: "#f3ebe1",
};

/** The page's first look: neutral dark, blue accent. */
const CLASSIC_DARK: ITheme = {
  background: "#0d1117",
  foreground: "#e6edf3",
  cursor: "#e6edf3",
  cursorAccent: "#0d1117",
  selectionBackground: "#3b82f660",
  black: "#1f2630",
  // Was #6e7681, which is hard to read as text on this background.
  brightBlack: "#7d8590",
  red: "#f47067",
  brightRed: "#ff938a",
  green: "#57ab5a",
  brightGreen: "#6bc46d",
  yellow: "#c69026",
  brightYellow: "#daaa3f",
  blue: "#539bf5",
  brightBlue: "#6cb6ff",
  magenta: "#b083f0",
  brightMagenta: "#dcbdfb",
  cyan: "#39c5cf",
  brightCyan: "#56d4dd",
  white: "#c9d1d9",
  brightWhite: "#ffffff",
};

/**
 * On white every one of the sixteen has to be dark enough to read as text,
 * "white" and "bright white" included: programs use them for plain and
 * emphasised text far more often than for a background.
 */
const CLASSIC_LIGHT: ITheme = {
  background: "#ffffff",
  foreground: "#1f2328",
  cursor: "#1f2328",
  cursorAccent: "#ffffff",
  selectionBackground: "#0969da40",
  black: "#1f2328",
  brightBlack: "#59636e",
  red: "#cf222e",
  brightRed: "#a40e26",
  green: "#116329",
  brightGreen: "#1a7f37",
  yellow: "#7d4e00",
  brightYellow: "#9a6700",
  blue: "#0969da",
  brightBlue: "#0550ae",
  magenta: "#8250df",
  brightMagenta: "#6639ba",
  cyan: "#1b7c83",
  brightCyan: "#0e6a73",
  white: "#424a53",
  brightWhite: "#1f2328",
};

const THEMES: Record<PaletteName, ITheme> = {
  warm: WARM,
  "classic-dark": CLASSIC_DARK,
  "classic-light": CLASSIC_LIGHT,
};

export function terminalTheme(palette: PaletteName): ITheme {
  return THEMES[palette];
}

/**
 * xterm.js lifts a cell's text to this contrast against the cell's own
 * background. The programs on the computer pick 24-bit colours for a dark
 * terminal (pale greys, pastel highlights); on the white palette those would
 * vanish, so there they are darkened until they read. 1 leaves colours alone.
 */
export function terminalMinimumContrast(palette: PaletteName): number {
  return palette === "classic-light" ? 4.5 : 1;
}
