import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { Messages } from "../lib/i18n.js";
import type { BarKey, ModifierKey, ModifierState } from "../lib/keys.js";

type KeyId = BarKey | ModifierKey;

interface KeyDef {
  id: KeyId;
  label: string;
  /** Spoken name when the label is a symbol. */
  name?: string;
  /** Holding the key repeats it, like a hardware keyboard. */
  repeat?: boolean;
}

const ROW_ONE: readonly KeyDef[] = [
  { id: "esc", label: "Esc" },
  { id: "tab", label: "Tab" },
  { id: "shift-tab", label: "S-Tab", name: "Shift Tab" },
  { id: "ctrl", label: "Ctrl" },
  { id: "alt", label: "Alt" },
  { id: "ctrl-c", label: "^C", name: "Control C" },
  { id: "left", label: "←", name: "Left", repeat: true },
  { id: "down", label: "↓", name: "Down", repeat: true },
  { id: "up", label: "↑", name: "Up", repeat: true },
  { id: "right", label: "→", name: "Right", repeat: true },
];

const ROW_TWO: readonly KeyDef[] = [
  { id: "home", label: "Home" },
  { id: "end", label: "End" },
  { id: "pgup", label: "PgUp", name: "Page Up", repeat: true },
  { id: "pgdn", label: "PgDn", name: "Page Down", repeat: true },
  { id: "/", label: "/" },
  { id: "-", label: "-" },
  { id: "|", label: "|" },
  { id: "~", label: "~" },
];

const REPEAT_DELAY_MS = 400;
const REPEAT_INTERVAL_MS = 70;

function isModifier(id: KeyId): id is ModifierKey {
  return id === "ctrl" || id === "alt";
}

/**
 * Taking the pointer's default action away keeps focus in the terminal, so
 * the on-screen keyboard stays up while the bar is used.
 */
function keepFocus(event: { preventDefault(): void }): void {
  event.preventDefault();
}

export interface KeyBarProps {
  messages: Messages;
  mods: ModifierState;
  disabled: boolean;
  onKey: (key: BarKey) => void;
  onModifier: (key: ModifierKey) => void;
  onPaste: (text: string) => void;
  onToggleKeyboard: () => void;
}

export function KeyBar(props: KeyBarProps) {
  const { messages, mods, disabled } = props;
  const repeatTimer = useRef<number | undefined>(undefined);
  // The repeat timer outlives the render that started it.
  const latest = useRef(props);
  latest.current = props;

  const stopRepeat = () => {
    window.clearTimeout(repeatTimer.current);
    window.clearInterval(repeatTimer.current);
    repeatTimer.current = undefined;
  };
  useEffect(() => stopRepeat, []);
  useEffect(() => {
    if (disabled) stopRepeat();
  }, [disabled]);

  const press = (def: KeyDef, event: ReactPointerEvent) => {
    keepFocus(event);
    if (disabled || (event.pointerType === "mouse" && event.button !== 0)) return;
    if (isModifier(def.id)) {
      props.onModifier(def.id);
      return;
    }
    const key = def.id;
    props.onKey(key);
    if (!def.repeat) return;
    stopRepeat();
    repeatTimer.current = window.setTimeout(() => {
      repeatTimer.current = window.setInterval(() => {
        if (latest.current.disabled) stopRepeat();
        else latest.current.onKey(key);
      }, REPEAT_INTERVAL_MS);
    }, REPEAT_DELAY_MS);
  };

  const renderKey = (def: KeyDef) => {
    const armed = isModifier(def.id) && mods[def.id];
    return (
      <button
        key={def.id}
        type="button"
        tabIndex={-1}
        className={`key${armed ? " key-armed" : ""}`}
        aria-label={def.name}
        aria-pressed={isModifier(def.id) ? armed : undefined}
        disabled={disabled}
        onPointerDown={(event) => press(def, event)}
        onPointerUp={stopRepeat}
        onPointerCancel={stopRepeat}
        onPointerLeave={stopRepeat}
        onMouseDown={keepFocus}
        onContextMenu={keepFocus}
      >
        {def.label}
      </button>
    );
  };

  // Reading the clipboard needs a secure context and a browser that offers it.
  const canPaste = typeof navigator.clipboard?.readText === "function";
  const paste = () => {
    if (disabled) return;
    navigator.clipboard.readText().then(
      (text) => latest.current.onPaste(text),
      () => {
        // Permission refused: nothing to paste.
      },
    );
  };

  return (
    <div className="keybar" role="toolbar" aria-label={messages.keyBar}>
      <div className="keybar-row">{ROW_ONE.map(renderKey)}</div>
      <div className="keybar-row">
        {ROW_TWO.map(renderKey)}
        {canPaste && (
          <button
            type="button"
            tabIndex={-1}
            className="key key-wide"
            disabled={disabled}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            // Clipboard access needs a completed tap, so this one acts on click.
            onClick={paste}
          >
            {messages.paste}
          </button>
        )}
        <button
          type="button"
          tabIndex={-1}
          className="key"
          aria-label={messages.keyboard}
          onPointerDown={keepFocus}
          onMouseDown={keepFocus}
          // Android only raises the keyboard for a focus made inside a completed tap.
          onClick={props.onToggleKeyboard}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <rect
              x="2.5"
              y="6"
              width="19"
              height="12"
              rx="2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path
              d="M6 10h1.5M10 10h1.5M14 10h1.5M6 14h12M18 10h.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
    </div>
  );
}
