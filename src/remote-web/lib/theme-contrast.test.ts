import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { terminalMinimumContrast, terminalTheme } from "../terminal/theme.js";
import { PALETTE_CHROME, PALETTE_NAMES, type PaletteName } from "./theme.js";

/** The stylesheet is the palette table: the tests read the colours the page really uses. */
const css = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");

type Rgba = [number, number, number, number];

function parseColor(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value);
  if (hex?.[1]) {
    const n = parseInt(hex[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255, hex[2] ? parseInt(hex[2], 16) / 255 : 1];
  }
  const rgb = /^rgb\((\d+) (\d+) (\d+)(?: \/ (\d+(?:\.\d+)?)%)?\)$/.exec(value);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] ? Number(rgb[4]) / 100 : 1];
  }
  throw new Error(`not a colour this test can read: ${value}`);
}

/** `top` painted over an opaque `under`. */
function over(top: Rgba, under: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i]! * a + under[i]! * (1 - a)).concat(1) as Rgba;
}

function luminance(color: Rgba): number {
  const [r, g, b] = [0, 1, 2].map((i) => {
    const c = color[i]! / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG 2 contrast ratio of two opaque colours. */
function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** The custom properties of the rule whose selector names this palette. */
function paletteVariables(name: PaletteName): Map<string, string> {
  const rule = new RegExp(`(?:^|\\n)[^{}\\n]*\\[data-theme="${name}"\\] \\{([^}]*)\\}`).exec(css);
  assert.ok(rule?.[1], `no rule for ${name}`);
  const vars = new Map<string, string>();
  for (const [, key, value] of rule[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    vars.set(key!, value!.trim());
  }
  return vars;
}

/**
 * Text and what it is painted on: `on` is read bottom-up, so a tint is given
 * after the surface it lies over. Every pairing the page uses for words.
 */
const TEXT_PAIRS: readonly { text: string; on: readonly string[]; where: string }[] = [
  { text: "--text", on: ["--bg"], where: "body text" },
  { text: "--text", on: ["--surface"], where: "sheets, callouts, key strip" },
  { text: "--text", on: ["--raised"], where: "keys, swipe hint" },
  { text: "--text", on: ["--bg", "--waiting-tint"], where: "waiting row's last line" },
  { text: "--text", on: ["--bg", "--accent-tint"], where: "selected workspace or theme" },
  { text: "--muted", on: ["--bg"], where: "secondary text" },
  { text: "--muted", on: ["--surface"], where: "secondary text in sheets" },
  { text: "--muted", on: ["--bg", "--waiting-tint"], where: "tool name on a waiting row" },
  { text: "--muted", on: ["--term-bg"], where: "terminal loading" },
  { text: "--muted", on: ["--plank-top"], where: "count on a board" },
  { text: "--plank-text", on: ["--bg"], where: "profile heading" },
  { text: "--plank-text", on: ["--plank-top"], where: "board label, top" },
  { text: "--plank-text", on: ["--plank-bottom"], where: "board label, bottom" },
  { text: "--clay-hi", on: ["--bg"], where: "headline, code, accent button" },
  { text: "--clay-hi", on: ["--surface"], where: "launcher tag, step icons" },
  { text: "--clay-hi", on: ["--bg", "--accent-tint"], where: "fit toggle when on" },
  { text: "--ink", on: ["--clay-hi"], where: "primary button, count, armed key" },
  { text: "--ink", on: ["--clay"], where: "primary button pressed" },
  { text: "--state-waiting", on: ["--bg"], where: "state label" },
  { text: "--state-waiting", on: ["--surface"], where: "state label in a sheet" },
  { text: "--state-waiting", on: ["--bg", "--waiting-tint"], where: "state on a waiting row" },
  { text: "--state-running", on: ["--bg"], where: "state label, connected" },
  { text: "--state-running", on: ["--surface"], where: "state label in a sheet" },
  { text: "--state-stalled", on: ["--bg"], where: "state label, reconnecting, notes" },
  { text: "--state-stalled", on: ["--surface"], where: "state label in a sheet" },
  { text: "--state-idle", on: ["--bg"], where: "state label" },
  { text: "--state-idle", on: ["--surface"], where: "state label in a sheet" },
  { text: "--state-exited", on: ["--bg"], where: "state label, offline, unpair" },
  { text: "--state-exited", on: ["--surface"], where: "state label in a sheet" },
  { text: "--danger-text", on: ["--surface", "--danger-tint"], where: "close button in the sheet" },
  { text: "--danger-text", on: ["--surface"], where: "close warning" },
  { text: "--danger-text", on: ["--bg", "--danger-wash"], where: "error callout, ended banner" },
  { text: "--warn-text", on: ["--warn-bg"], where: "toast, paused banner" },
];

/** Used as text by programs; "black" on a dark screen (and nothing else) is a background. */
const ANSI = [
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

const AA = 4.5;

describe("styles.css", () => {
  it("takes every colour from the palette variables", () => {
    const start = css.lastIndexOf('[data-theme="classic-light"]');
    const rest = css.slice(css.indexOf("}", start));
    assert.deepEqual(rest.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi) ?? [], []);
  });

  it("defines the same variables in every palette", () => {
    const names = (palette: PaletteName) => [...paletteVariables(palette).keys()].sort();
    for (const palette of PALETTE_NAMES) assert.deepEqual(names(palette), names("warm"), palette);
  });

  it("uses no variable that the palettes do not define", () => {
    const defined = new Set([...paletteVariables("warm").keys()]);
    const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!));
    const layout = ["--font-ui", "--font-mono", "--font-serif", "--vv-height", "--vv-top"];
    const unknown = [...used].filter((name) => !defined.has(name) && !layout.includes(name));
    assert.deepEqual(unknown, []);
  });
});

for (const palette of PALETTE_NAMES) {
  describe(`${palette} palette`, () => {
    const vars = paletteVariables(palette);
    const color = (name: string) => {
      const value = vars.get(name);
      assert.ok(value, `${palette} has no ${name}`);
      return parseColor(value);
    };

    it("keeps text at 4.5:1 or better on what it is painted on", () => {
      const failures: string[] = [];
      let lowest = { ratio: Infinity, what: "" };
      for (const pair of TEXT_PAIRS) {
        const [base, ...tints] = pair.on;
        const ground = tints.reduce((under, tint) => over(color(tint), under), color(base!));
        const ratio = contrast(color(pair.text), ground);
        const what = `${pair.text} on ${pair.on.join(" + ")} (${pair.where})`;
        if (ratio < lowest.ratio) lowest = { ratio, what };
        if (ratio < AA) failures.push(`${ratio.toFixed(2)} ${what}`);
      }
      if (process.env.THEME_CONTRAST_REPORT) {
        console.log(`${palette}: lowest page ratio ${lowest.ratio.toFixed(2)}, ${lowest.what}`);
      }
      assert.deepEqual(failures, []);
    });

    it("tells the browser the colours it really has", () => {
      assert.equal(PALETTE_CHROME[palette].themeColor, vars.get("--bg"));
      assert.equal(
        vars.get("color-scheme") ?? PALETTE_CHROME[palette].scheme,
        PALETTE_CHROME[palette].scheme,
      );
      assert.match(
        css,
        new RegExp(
          `\\[data-theme="${palette}"\\] \\{\\s*color-scheme: ${PALETTE_CHROME[palette].scheme};`,
        ),
      );
    });

    it("gives the terminal a palette that reads on its background", () => {
      const theme = terminalTheme(palette);
      assert.equal(theme.background, vars.get("--term-bg"));
      const ground = parseColor(theme.background!);
      const failures: string[] = [];
      let lowest = { ratio: Infinity, what: "" };
      const names = palette === "classic-light" ? (["black", ...ANSI] as const) : ANSI;
      for (const name of ["foreground", ...names] as const) {
        const value = theme[name];
        assert.ok(value, `${palette} terminal has no ${name}`);
        const ratio = contrast(parseColor(value), ground);
        if (ratio < lowest.ratio) lowest = { ratio, what: name };
        if (ratio < AA) failures.push(`${ratio.toFixed(2)} ${name} ${value}`);
      }
      if (process.env.THEME_CONTRAST_REPORT) {
        console.log(`${palette}: lowest terminal ratio ${lowest.ratio.toFixed(2)}, ${lowest.what}`);
      }
      assert.deepEqual(failures, []);
      // The cursor is a block, not text: it has to be seen, and the glyph under it read.
      assert.ok(contrast(parseColor(theme.cursor!), ground) >= 3, "cursor");
      assert.ok(
        contrast(parseColor(theme.cursorAccent!), parseColor(theme.cursor!)) >= AA,
        "glyph under the cursor",
      );
      // Selected text keeps its colour; the selection must not swallow it.
      const selected = over(parseColor(theme.selectionBackground!), ground);
      assert.ok(contrast(parseColor(theme.foreground!), selected) >= AA, "selected text");
    });

    it("corrects contrast only where the terminal is light", () => {
      assert.equal(terminalMinimumContrast(palette), palette === "classic-light" ? AA : 1);
    });
  });
}
