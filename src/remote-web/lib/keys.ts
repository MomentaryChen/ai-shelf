/** Sticky modifiers armed on the key bar; they apply to the next key only. */
export interface ModifierState {
  ctrl: boolean;
  alt: boolean;
}

export const NO_MODIFIERS: ModifierState = { ctrl: false, alt: false };

export type ModifierKey = "ctrl" | "alt";

/** Keys on the bar that send bytes (the modifiers themselves are not here). */
export type BarKey =
  | "enter"
  | "esc"
  | "tab"
  | "shift-tab"
  | "ctrl-c"
  | "up"
  | "down"
  | "left"
  | "right"
  | "home"
  | "end"
  | "pgup"
  | "pgdn"
  | "/"
  | "-"
  | "|"
  | "~";

export interface KeyContext {
  /** DECCKM: full-screen programs ask for `ESC O A` instead of `ESC [ A`. */
  applicationCursor?: boolean;
}

const ESC = "\x1b";

const CURSOR_FINAL: Partial<Record<BarKey, string>> = {
  up: "A",
  down: "B",
  right: "C",
  left: "D",
  home: "H",
  end: "F",
};

const TILDE_CODE: Partial<Record<BarKey, number>> = {
  pgup: 5,
  pgdn: 6,
};

export function hasModifier(mods: ModifierState): boolean {
  return mods.ctrl || mods.alt;
}

export function toggleModifier(mods: ModifierState, key: ModifierKey): ModifierState {
  return { ...mods, [key]: !mods[key] };
}

/** xterm modifier parameter: 1 + shift(1) + alt(2) + ctrl(4). */
function modifierParam(mods: ModifierState): number {
  return 1 + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
}

/**
 * Control character for one typed character, following xterm's keyboard:
 * letters and `@[\]^_` map to their C0 code, plus the usual digit and
 * punctuation aliases. Null when Ctrl has no meaning for the character.
 */
export function controlCharacter(char: string): string | null {
  if (char.length !== 1) return null;
  const code = char.charCodeAt(0);
  // a-z and A-Z
  if ((code >= 0x61 && code <= 0x7a) || (code >= 0x41 && code <= 0x5a)) {
    return String.fromCharCode(code & 0x1f);
  }
  switch (char) {
    case "@":
    case " ":
    case "2":
      return "\x00";
    case "[":
    case "3":
      return "\x1b";
    case "\\":
    case "4":
    case "|":
      return "\x1c";
    case "]":
    case "5":
      return "\x1d";
    case "^":
    case "6":
    case "~":
      return "\x1e";
    case "_":
    case "7":
    case "/":
    case "-":
      return "\x1f";
    case "?":
    case "8":
      return "\x7f";
    default:
      return null;
  }
}

function modifyCharacter(char: string, mods: ModifierState): string {
  const base = mods.ctrl ? (controlCharacter(char) ?? char) : char;
  return mods.alt ? ESC + base : base;
}

/** Bytes for a key on the bar, with the armed modifiers applied. */
export function barKeySequence(
  key: BarKey,
  mods: ModifierState = NO_MODIFIERS,
  context: KeyContext = {},
): string {
  const modified = hasModifier(mods);
  switch (key) {
    case "enter":
      // Ctrl has no code of its own for Enter; a terminal sends a plain CR.
      return mods.alt ? `${ESC}\r` : "\r";
    case "esc":
      return mods.alt ? ESC + ESC : ESC;
    case "tab":
      return mods.alt ? `${ESC}\t` : "\t";
    case "shift-tab":
      return `${ESC}[Z`;
    case "ctrl-c":
      return mods.alt ? `${ESC}\x03` : "\x03";
    case "/":
    case "-":
    case "|":
    case "~":
      return modifyCharacter(key, mods);
    default:
      break;
  }

  const final = CURSOR_FINAL[key];
  if (final) {
    if (modified) return `${ESC}[1;${modifierParam(mods)}${final}`;
    return context.applicationCursor ? `${ESC}O${final}` : `${ESC}[${final}`;
  }
  const code = TILDE_CODE[key];
  if (code !== undefined) {
    return modified ? `${ESC}[${code};${modifierParam(mods)}~` : `${ESC}[${code}~`;
  }
  return "";
}

export interface ModifiedInput {
  data: string;
  /** True when the armed modifiers were used up and should be released. */
  consumed: boolean;
}

/**
 * Apply the armed modifiers to text coming from the on-screen keyboard.
 * Only the first character is modified: Android keyboards may commit a whole
 * word at once, and a modifier is meant for one key.
 * Escape sequences (arrow keys from a hardware keyboard, mouse reports) pass
 * through untouched and leave the modifiers armed.
 */
export function applyStickyModifiers(data: string, mods: ModifierState): ModifiedInput {
  if (!data || !hasModifier(mods)) return { data, consumed: false };
  if (data.length > 1 && data.startsWith(ESC)) return { data, consumed: false };
  const first = String.fromCodePoint(data.codePointAt(0) ?? 0);
  return { data: modifyCharacter(first, mods) + data.slice(first.length), consumed: true };
}
