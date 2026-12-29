/**
 * Which colours the phone page wears. DOM-free: the page-side half (storage,
 * the document, the system setting) is in ../theme-store.ts.
 */

/** A set of colours. The layout and the components are the same in all of them. */
export type PaletteName = "warm" | "classic-dark" | "classic-light";

/** What the user can pick: a palette, or the classic pair following the system. */
export type ThemeChoice = PaletteName | "system";

export const PALETTE_NAMES: readonly PaletteName[] = ["warm", "classic-dark", "classic-light"];

/** In the order the picker shows them. */
export const THEME_CHOICES: readonly ThemeChoice[] = [
  "warm",
  "classic-dark",
  "classic-light",
  "system",
];

/** A phone that never opened the picker keeps the warm dark look. */
export const DEFAULT_THEME_CHOICE: ThemeChoice = "warm";

/** localStorage key of the choice, next to the fit preference and the workspace. */
export const THEME_PREFERENCE_KEY = "aishelf.remote.theme";

/** Nothing stored, or anything this version did not write, is the default. */
export function parseThemeChoice(raw: string | null | undefined): ThemeChoice {
  return THEME_CHOICES.find((choice) => choice === raw) ?? DEFAULT_THEME_CHOICE;
}

/** The palette on screen. `systemLight` is `prefers-color-scheme: light`. */
export function resolvePalette(choice: ThemeChoice, systemLight: boolean): PaletteName {
  if (choice === "system") return systemLight ? "classic-light" : "classic-dark";
  return PALETTE_NAMES.includes(choice) ? choice : "warm";
}

export interface PaletteChrome {
  /** For `color-scheme`: form controls, scrollbars, the canvas behind the page. */
  scheme: "dark" | "light";
  /** The page background (`--bg` in styles.css), for the browser's own bars. */
  themeColor: string;
}

/** What the browser is told about each palette; the colours themselves are in styles.css. */
export const PALETTE_CHROME: Record<PaletteName, PaletteChrome> = {
  warm: { scheme: "dark", themeColor: "#171310" },
  "classic-dark": { scheme: "dark", themeColor: "#0d1117" },
  "classic-light": { scheme: "light", themeColor: "#f6f8fa" },
};
