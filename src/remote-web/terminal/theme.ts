import type { ITheme } from "@xterm/xterm";

/** No web fonts: the page may not load anything from another origin. */
export const TERMINAL_FONT_FAMILY =
  'ui-monospace, "Cascadia Mono", "Roboto Mono", "Noto Sans Mono", "Droid Sans Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';

/**
 * Warm near-black, to sit inside the shelf look. The page has one theme: the
 * thumbnails are drawn with the desktop's own colours, which are picked for a
 * dark screen, so a light page around them would not read.
 */
const SHELF: ITheme = {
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

/** `light` is what the system asks for; it is not followed, see above. */
export function terminalTheme(_light: boolean): ITheme {
  return SHELF;
}
