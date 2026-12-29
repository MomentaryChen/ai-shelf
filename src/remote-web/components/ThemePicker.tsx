import { useSyncExternalStore } from "react";
import type { Messages } from "../lib/i18n.js";
import { THEME_CHOICES, type PaletteName, type ThemeChoice } from "../lib/theme.js";
import { getThemeChoice, setThemeChoice, subscribeTheme } from "../theme-store.js";
import { Icon } from "./Icons.js";

function choiceLabel(choice: ThemeChoice, messages: Messages): string {
  switch (choice) {
    case "warm":
      return messages.themeWarm;
    case "classic-dark":
      return messages.themeClassicDark;
    case "classic-light":
      return messages.themeClassicLight;
    case "system":
      return messages.themeSystem;
  }
}

/** The palettes a choice can put on screen; "system" shows both of its. */
const SWATCHES: Record<ThemeChoice, readonly PaletteName[]> = {
  warm: ["warm"],
  "classic-dark": ["classic-dark"],
  "classic-light": ["classic-light"],
  system: ["classic-light", "classic-dark"],
};

/** The colours of this page, chosen per device. Takes effect at once, terminals included. */
export function ThemePicker(props: { messages: Messages }) {
  const { messages } = props;
  const current = useSyncExternalStore(subscribeTheme, getThemeChoice);
  return (
    <div className="theme-pick">
      <div className="theme-pick-label" id="theme-pick-label">
        {messages.themeLabel}
      </div>
      <div className="theme-options" role="radiogroup" aria-labelledby="theme-pick-label">
        {THEME_CHOICES.map((choice) => {
          const on = choice === current;
          return (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={on}
              className={`theme-option${on ? " theme-option-on" : ""}`}
              onClick={() => setThemeChoice(choice)}
            >
              <span className="theme-swatch" aria-hidden="true">
                {SWATCHES[choice].map((palette) => (
                  <span key={palette} className="theme-swatch-half" data-theme={palette} />
                ))}
              </span>
              <span className="theme-option-name">{choiceLabel(choice, messages)}</span>
              {on && <Icon name="check" size={16} strokeWidth={2.4} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
