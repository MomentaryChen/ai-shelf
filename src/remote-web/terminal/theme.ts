import type { ITheme } from "@xterm/xterm";

/** No web fonts: the page may not load anything from another origin. */
export const TERMINAL_FONT_FAMILY =
  'ui-monospace, "Cascadia Mono", "Roboto Mono", "Noto Sans Mono", "Droid Sans Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';

const DARK: ITheme = {
  background: "#0d1117",
  foreground: "#e6edf3",
  cursor: "#e6edf3",
  cursorAccent: "#0d1117",
  selectionBackground: "#3b82f660",
  black: "#1f2630",
  brightBlack: "#6e7681",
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

const LIGHT: ITheme = {
  background: "#ffffff",
  foreground: "#0f172a",
  cursor: "#0f172a",
  cursorAccent: "#ffffff",
  selectionBackground: "#0f172a30",
  black: "#0f172a",
  brightBlack: "#475569",
  red: "#dc2626",
  brightRed: "#ef4444",
  green: "#16a34a",
  brightGreen: "#22c55e",
  yellow: "#ca8a04",
  brightYellow: "#eab308",
  blue: "#0284c7",
  brightBlue: "#0ea5e9",
  magenta: "#9333ea",
  brightMagenta: "#a855f7",
  cyan: "#0891b2",
  brightCyan: "#06b6d4",
  white: "#334155",
  brightWhite: "#0f172a",
};

export function terminalTheme(light: boolean): ITheme {
  return light ? LIGHT : DARK;
}
