import {
  REMOTE_PREVIEW_MAX_COLS,
  REMOTE_PREVIEW_MAX_ROWS,
  type RemotePreviewRun,
  type RemoteTerminalPreview,
} from "../../shared/remote-protocol";

/**
 * The part of xterm's `IBufferCell` a preview reads. xterm answers some of the
 * flag getters with a number, so both are accepted.
 */
export interface PreviewBufferCell {
  getChars(): string;
  /** 2 for a wide character, 0 for the cell its second half covers. */
  getWidth(): number;
  isFgDefault(): boolean | number;
  isFgPalette(): boolean | number;
  isFgRGB(): boolean | number;
  /** Palette index or 0xRRGGBB, depending on the mode. */
  getFgColor(): number;
  isBgDefault(): boolean | number;
  isBgPalette(): boolean | number;
  isBgRGB(): boolean | number;
  getBgColor(): number;
  isInverse(): boolean | number;
  isInvisible(): boolean | number;
}

export interface PreviewBufferLine {
  readonly length: number;
  getCell(x: number): PreviewBufferCell | undefined;
}

/** The part of xterm's `IBuffer` a preview reads. */
export interface PreviewBuffer {
  /** Buffer row at the top of what the terminal shows. */
  readonly baseY: number;
  getLine(y: number): PreviewBufferLine | undefined;
}

/** The colour entries of xterm's `ITheme`. */
export interface PreviewTheme {
  foreground?: string;
  background?: string;
  black?: string;
  red?: string;
  green?: string;
  yellow?: string;
  blue?: string;
  magenta?: string;
  cyan?: string;
  white?: string;
  brightBlack?: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightMagenta?: string;
  brightCyan?: string;
  brightWhite?: string;
  /** Overrides for palette indexes 16 and up. */
  extendedAnsi?: readonly string[];
}

/** Every colour as `#rrggbb`. */
export interface PreviewPalette {
  /** Only used to swap in for a default colour under inverse video. */
  foreground: string;
  background: string;
  /** Indexes 0–255. */
  colors: readonly string[];
}

const ANSI_KEYS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

/** xterm.js defaults, for a theme that leaves an entry out. */
const DEFAULT_ANSI = [
  "#2e3436",
  "#cc0000",
  "#4e9a06",
  "#c4a000",
  "#3465a4",
  "#75507b",
  "#06989a",
  "#d3d7cf",
  "#555753",
  "#ef2929",
  "#8ae234",
  "#fce94f",
  "#729fcf",
  "#ad7fa8",
  "#34e2e2",
  "#eeeeec",
] as const;
const DEFAULT_FOREGROUND = "#ffffff";
const DEFAULT_BACKGROUND = "#000000";

function hex2(n: number): string {
  return n.toString(16).padStart(2, "0");
}

function rgbHex(rgb: number): string {
  return `#${(rgb & 0xffffff).toString(16).padStart(6, "0")}`;
}

/** `#rgb`, `#rrggbb` or `#rrggbbaa` (alpha dropped) as lower-case `#rrggbb`; anything else is null. */
export function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(v)) return v.slice(0, 7);
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  return null;
}

/** The 256-colour table for a theme: its 16 ANSI colours, the 6×6×6 cube, the grey ramp. */
export function previewPalette(theme: PreviewTheme | undefined): PreviewPalette {
  const colors: string[] = ANSI_KEYS.map(
    (key, i) => normalizeHexColor(theme?.[key]) ?? DEFAULT_ANSI[i]!,
  );
  const steps = [0, 95, 135, 175, 215, 255];
  for (let i = 0; i < 216; i++) {
    const r = steps[Math.floor(i / 36)]!;
    const g = steps[Math.floor(i / 6) % 6]!;
    const b = steps[i % 6]!;
    colors.push(`#${hex2(r)}${hex2(g)}${hex2(b)}`);
  }
  for (let i = 0; i < 24; i++) {
    const v = hex2(8 + i * 10);
    colors.push(`#${v}${v}${v}`);
  }
  theme?.extendedAnsi?.forEach((value, i) => {
    const hex = normalizeHexColor(value);
    if (hex && i + 16 < 256) colors[i + 16] = hex;
  });
  return {
    foreground: normalizeHexColor(theme?.foreground) ?? DEFAULT_FOREGROUND,
    background: normalizeHexColor(theme?.background) ?? DEFAULT_BACKGROUND,
    colors,
  };
}

function resolve(
  isDefault: boolean | number,
  isPalette: boolean | number,
  isRgb: boolean | number,
  color: number,
  palette: PreviewPalette,
): string | null {
  if (isDefault) return null;
  if (isRgb) return rgbHex(color);
  if (isPalette) return palette.colors[color] ?? null;
  return null;
}

function previewLine(
  line: PreviewBufferLine | undefined,
  cols: number,
  palette: PreviewPalette,
): RemotePreviewRun[] {
  const runs: RemotePreviewRun[] = [];
  if (!line) return runs;
  const end = Math.min(cols, line.length);
  for (let x = 0; x < end; x++) {
    const cell = line.getCell(x);
    if (!cell) break;
    const width = cell.getWidth();
    // The second half of a wide character, or a wide character cut by the column limit.
    if (width === 0 || x + width > end) continue;

    let fg = resolve(
      cell.isFgDefault(),
      cell.isFgPalette(),
      cell.isFgRGB(),
      cell.getFgColor(),
      palette,
    );
    let bg = resolve(
      cell.isBgDefault(),
      cell.isBgPalette(),
      cell.isBgRGB(),
      cell.getBgColor(),
      palette,
    );
    if (cell.isInverse()) [fg, bg] = [bg ?? palette.background, fg ?? palette.foreground];

    const chars = cell.isInvisible() ? "" : cell.getChars();
    const text = chars === "" ? " ".repeat(width) : chars;
    const last = runs[runs.length - 1];
    // A blank shows only its background, so it never needs a run of its own.
    if (last && last[2] === bg && (last[1] === fg || text.trim() === "")) last[0] += text;
    else runs.push([text, fg, bg]);
  }

  // Blanks on the default background at the end of a row draw nothing.
  for (let last = runs[runs.length - 1]; last && last[2] === null; last = runs[runs.length - 1]) {
    last[0] = last[0].replace(/ +$/, "");
    if (last[0] !== "") break;
    runs.pop();
  }
  return runs;
}

/**
 * What the terminal shows right now, cut down for a thumbnail: the rows on
 * screen without the blank ones at the bottom, then the last
 * `REMOTE_PREVIEW_MAX_ROWS` of those, each up to `REMOTE_PREVIEW_MAX_COLS` wide.
 */
export function buildTerminalPreview(
  buffer: PreviewBuffer,
  rows: number,
  cols: number,
  palette: PreviewPalette,
): RemoteTerminalPreview {
  const width = Math.max(1, Math.min(Math.floor(cols) || 1, REMOTE_PREVIEW_MAX_COLS));
  const lines: RemotePreviewRun[][] = [];
  for (let y = 0; y < rows; y++) {
    lines.push(previewLine(buffer.getLine(buffer.baseY + y), width, palette));
  }
  while (lines.length > 0 && lines[lines.length - 1]!.length === 0) lines.pop();
  return { cols: width, lines: lines.slice(-REMOTE_PREVIEW_MAX_ROWS) };
}
