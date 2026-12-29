import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Messages } from "../lib/i18n.js";
import type { BarKey, ModifierKey, ModifierState } from "../lib/keys.js";
import { Icon } from "./Icons.js";

type KeyId = BarKey | ModifierKey;

interface KeyDef {
  id: KeyId;
  label: string;
  /** Spoken name when the label is a symbol. */
  name?: string;
  /** Holding the key repeats it, like a hardware keyboard. */
  repeat?: boolean;
}

const KEYS: Record<KeyId, KeyDef> = {
  enter: { id: "enter", label: "Enter", name: "Enter" },
  esc: { id: "esc", label: "Esc" },
  tab: { id: "tab", label: "Tab" },
  "shift-tab": { id: "shift-tab", label: "S-Tab", name: "Shift Tab" },
  ctrl: { id: "ctrl", label: "Ctrl" },
  alt: { id: "alt", label: "Alt" },
  "ctrl-c": { id: "ctrl-c", label: "^C", name: "Control C" },
  left: { id: "left", label: "←", name: "Left", repeat: true },
  down: { id: "down", label: "↓", name: "Down", repeat: true },
  up: { id: "up", label: "↑", name: "Up", repeat: true },
  right: { id: "right", label: "→", name: "Right", repeat: true },
  home: { id: "home", label: "Home" },
  end: { id: "end", label: "End" },
  pgup: { id: "pgup", label: "PgUp", name: "Page Up", repeat: true },
  pgdn: { id: "pgdn", label: "PgDn", name: "Page Down", repeat: true },
  "/": { id: "/", label: "/" },
  "-": { id: "-", label: "-" },
  "|": { id: "|", label: "|" },
  "~": { id: "~", label: "~" },
};

function pick(ids: readonly KeyId[]): KeyDef[] {
  return ids.map((id) => KEYS[id]);
}

/** One row, scrolled sideways: the keys used to answer an agent come first. */
const ROW_ALL = pick([
  "enter",
  "esc",
  "tab",
  "shift-tab",
  "ctrl",
  "alt",
  "ctrl-c",
  "left",
  "down",
  "up",
  "right",
  "home",
  "end",
  "pgup",
  "pgdn",
  "/",
  "-",
  "|",
  "~",
]);
/** Two rows: Enter and the arrows sit on the lower one, nearest the thumb. */
const ROW_UPPER = pick(["esc", "tab", "shift-tab", "ctrl", "alt", "ctrl-c", "/", "-", "|", "~"]);
const ROW_LOWER = pick(["enter", "left", "down", "up", "right", "home", "end", "pgup", "pgdn"]);

const REPEAT_DELAY_MS = 400;
const REPEAT_INTERVAL_MS = 70;
/** A finger that travels further than this is scrolling the row, not pressing a key. */
const TAP_SLOP_PX = 10;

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

interface Press {
  pointerId: number;
  x: number;
  y: number;
  id: KeyId;
  /** Holding the key has already sent it at least once. */
  repeated: boolean;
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
  const [expanded, setExpanded] = useState(false);
  const repeatTimer = useRef<number | undefined>(undefined);
  const pressed = useRef<Press | null>(null);
  // The repeat timer outlives the render that started it.
  const latest = useRef(props);
  latest.current = props;

  const stopRepeat = () => {
    window.clearTimeout(repeatTimer.current);
    window.clearInterval(repeatTimer.current);
    repeatTimer.current = undefined;
  };
  const cancelPress = () => {
    stopRepeat();
    pressed.current = null;
  };
  useEffect(() => cancelPress, []);
  useEffect(() => {
    if (disabled) cancelPress();
  }, [disabled]);

  const fire = (id: KeyId) => {
    const now = latest.current;
    if (now.disabled) return;
    if (isModifier(id)) now.onModifier(id);
    else now.onKey(id);
  };

  // The rows scroll sideways, so a key is sent when the finger lifts without
  // having moved, not when it lands. A held arrow still repeats.
  const onDown = (def: KeyDef, event: ReactPointerEvent) => {
    keepFocus(event);
    if (disabled || (event.pointerType === "mouse" && event.button !== 0)) return;
    cancelPress();
    const press: Press = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      id: def.id,
      repeated: false,
    };
    pressed.current = press;
    if (!def.repeat) return;
    repeatTimer.current = window.setTimeout(() => {
      if (pressed.current !== press) return;
      press.repeated = true;
      fire(press.id);
      repeatTimer.current = window.setInterval(() => {
        if (latest.current.disabled || pressed.current !== press) stopRepeat();
        else fire(press.id);
      }, REPEAT_INTERVAL_MS);
    }, REPEAT_DELAY_MS);
  };
  const onMove = (event: ReactPointerEvent) => {
    const press = pressed.current;
    if (!press || press.pointerId !== event.pointerId || press.repeated) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > TAP_SLOP_PX) cancelPress();
  };
  const onUp = (def: KeyDef, event: ReactPointerEvent) => {
    const press = pressed.current;
    cancelPress();
    if (!press || press.pointerId !== event.pointerId || press.id !== def.id) return;
    if (!press.repeated) fire(def.id);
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
        onPointerDown={(event) => onDown(def, event)}
        onPointerMove={onMove}
        onPointerUp={(event) => onUp(def, event)}
        onPointerCancel={cancelPress}
        onPointerLeave={cancelPress}
        onMouseDown={keepFocus}
        onContextMenu={keepFocus}
      >
        {def.id === "enter" ? <Icon name="enter" size={17} /> : def.label}
        {isModifier(def.id) && <span className="key-lamp" aria-hidden="true" />}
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
    <div
      className={`keybar${expanded ? " keybar-expanded" : ""}`}
      role="toolbar"
      aria-label={messages.keyBar}
    >
      <div className="keybar-side">
        <button
          type="button"
          tabIndex={-1}
          className="side-key side-key-quiet"
          aria-expanded={expanded}
          aria-label={expanded ? messages.keysCollapse : messages.keysExpand}
          onPointerDown={keepFocus}
          onMouseDown={keepFocus}
          onClick={() => setExpanded((value) => !value)}
        >
          <Icon name={expanded ? "chevDown" : "chevUp"} />
        </button>
      </div>

      <div className="keybar-rows">
        {expanded ? (
          <>
            <div className="keybar-row">{ROW_UPPER.map(renderKey)}</div>
            <div className="keybar-row">{ROW_LOWER.map(renderKey)}</div>
          </>
        ) : (
          <div className="keybar-row">{ROW_ALL.map(renderKey)}</div>
        )}
      </div>

      <div className="keybar-side keybar-tools">
        {canPaste && (
          <button
            type="button"
            tabIndex={-1}
            className="side-key"
            aria-label={messages.paste}
            disabled={disabled}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            // Clipboard access needs a completed tap, so this one acts on click.
            onClick={paste}
          >
            <Icon name="paste" />
          </button>
        )}
        <button
          type="button"
          tabIndex={-1}
          className="side-key"
          aria-label={messages.keyboard}
          onPointerDown={keepFocus}
          onMouseDown={keepFocus}
          // Android only raises the keyboard for a focus made inside a completed tap.
          onClick={props.onToggleKeyboard}
        >
          <Icon name="keyboard" size={21} />
        </button>
      </div>
    </div>
  );
}
