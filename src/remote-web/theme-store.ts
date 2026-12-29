import {
  PALETTE_CHROME,
  THEME_PREFERENCE_KEY,
  parseThemeChoice,
  resolvePalette,
  type PaletteName,
  type ThemeChoice,
} from "./lib/theme.js";

/**
 * The theme of this page: the choice saved on the device, the palette it
 * resolves to, and the document kept in step with it. Everything that paints
 * outside CSS (the terminals) subscribes here.
 */

const systemLight =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: light)")
    : null;

function readChoice(): ThemeChoice {
  try {
    return parseThemeChoice(window.localStorage.getItem(THEME_PREFERENCE_KEY));
  } catch {
    return parseThemeChoice(null);
  }
}

let choice: ThemeChoice = readChoice();
let palette: PaletteName = resolvePalette(choice, systemLight?.matches ?? false);
const listeners = new Set<() => void>();

function setMeta(name: string, content: string): void {
  let meta = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = name;
    document.head.append(meta);
  }
  if (meta.content !== content) meta.content = content;
}

/** The colours are in styles.css under `[data-theme]`; this also tells the browser. */
function paint(): void {
  const chrome = PALETTE_CHROME[palette];
  document.documentElement.dataset.theme = palette;
  setMeta("color-scheme", chrome.scheme);
  setMeta("theme-color", chrome.themeColor);
}

function refresh(): void {
  const next = resolvePalette(choice, systemLight?.matches ?? false);
  const changed = next !== palette;
  palette = next;
  paint();
  if (changed) for (const listener of [...listeners]) listener();
}

/** Call once, before the first render, so the page never shows another theme first. */
export function initTheme(): void {
  paint();
  systemLight?.addEventListener("change", refresh);
}

export function getThemeChoice(): ThemeChoice {
  return choice;
}

export function getPalette(): PaletteName {
  return palette;
}

export function setThemeChoice(next: ThemeChoice): void {
  if (next === choice) return;
  choice = next;
  try {
    window.localStorage.setItem(THEME_PREFERENCE_KEY, next);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  const before = palette;
  refresh();
  // The picker shows the choice, which can change while the palette stays.
  if (before === palette) for (const listener of [...listeners]) listener();
}

/** Told after the choice or the palette on screen changed. */
export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
