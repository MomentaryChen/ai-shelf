import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import type { ConnectionStatus, RemoteConnection } from "../connection.js";
import type { Messages } from "../lib/i18n.js";
import type { ListPosition } from "../lib/home.js";
import { headerSwipe, type SwipeFeedback, type SwipeTarget } from "../lib/swipe-switch.js";
import { terminalStatusKind, type TerminalStatusKind } from "../lib/terminals.js";
import {
  INITIAL_TERMINAL_VIEW_STATE,
  TerminalSession,
  type TerminalViewState,
} from "../terminal/terminal-session.js";
import { Icon, Spinner, StateGlyph } from "./Icons.js";
import { KeyBar } from "./KeyBar.js";
import { connectionLabel } from "./StatusBadge.js";
import { statusLabel } from "./TerminalList.js";

export interface TerminalViewProps {
  connection: RemoteConnection;
  sessionId: string;
  /** Undefined once the desktop has closed the pane. */
  info: RemoteTerminalState | undefined;
  /** Where this terminal sits in the list the user came from; null when it is not listed. */
  position: ListPosition | null;
  /** The whole list, to name the neighbours. */
  terminals: readonly RemoteTerminalState[];
  /** A swipe brought this terminal in from that side. */
  enterFrom: SwipeTarget | null;
  status: ConnectionStatus;
  messages: Messages;
  onBack: () => void;
  /** Open another terminal in place of this one; `from` is the side it lies on. */
  onSwitch: (sessionId: string, from: SwipeTarget) => void;
  /** Ask to close this terminal (the question comes first). */
  onClose: () => void;
}

/** How far the finger has to pull before the neighbour's name is fully shown. */
const HINT_FULL_PX = 56;

export function TerminalView(props: TerminalViewProps) {
  const { connection, sessionId, info, terminals, status, messages, position } = props;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const prevHintRef = useRef<HTMLDivElement>(null);
  const nextHintRef = useRef<HTMLDivElement>(null);

  const go = (target: SwipeTarget) => {
    const id = target === "prev" ? position?.prev : position?.next;
    if (id) props.onSwitch(id, target);
  };
  // The session outlives renders; it reads the neighbours of the moment through these.
  const positionRef = useRef(position);
  positionRef.current = position;
  const goRef = useRef(go);
  goRef.current = go;

  /**
   * While a sideways drag is down: the picture follows the finger and the
   * neighbour's name shows at the edge it will come from. Written straight to
   * the elements, so a drag does not re-render the screen on every move.
   */
  const showSwipe = (feedback: SwipeFeedback) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const over = feedback.offset === 0 && feedback.target === null;
    // Released early: glide back. During the drag there is no transition to lag behind the finger.
    scroller.classList.toggle("term-scroller-settling", over);
    scroller.style.transform = still || over ? "" : `translateX(${feedback.offset}px)`;
    const shown = Math.min(1, Math.abs(feedback.offset) / HINT_FULL_PX);
    for (const [side, hint] of [
      ["prev", prevHintRef.current],
      ["next", nextHintRef.current],
    ] as const) {
      if (!hint) continue;
      const on = feedback.target === side;
      hint.style.opacity = on ? String(shown) : "";
      hint.classList.toggle("swipe-hint-armed", on && feedback.armed);
    }
  };
  const showSwipeRef = useRef(showSwipe);
  showSwipeRef.current = showSwipe;
  const sessionRef = useRef<TerminalSession | null>(null);
  const [view, setView] = useState<TerminalViewState>(INITIAL_TERMINAL_VIEW_STATE);

  // Only the size known when the view opens matters; later sizes arrive as messages.
  const initialSize = useRef(info ? { cols: info.cols, rows: info.rows } : undefined);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const mount = mountRef.current;
    if (!scroller || !mount) return;
    setView(INITIAL_TERMINAL_VIEW_STATE);
    const session = new TerminalSession({
      connection,
      sessionId,
      scroller,
      mount,
      initialSize: initialSize.current,
      onState: setView,
      swipe: {
        neighbours: () => ({
          prev: Boolean(positionRef.current?.prev),
          next: Boolean(positionRef.current?.next),
        }),
        onFeedback: (feedback) => showSwipeRef.current(feedback),
        onSwitch: (target) => goRef.current(target),
      },
    });
    sessionRef.current = session;
    return () => {
      sessionRef.current = null;
      session.dispose();
    };
  }, [connection, sessionId]);

  const connected = status === "connected";
  const ended = view.exited || view.gone;
  const inputOff = ended || !connected || !view.loaded;
  const title = info?.label || info?.tool || messages.listTitle;
  const kind: TerminalStatusKind = ended || !info ? "exited" : terminalStatusKind(info);

  const nameOf = (id: string | null | undefined): string => {
    const hit = id ? terminals.find((terminal) => terminal.sessionId === id) : undefined;
    return hit ? hit.label || hit.tool : "";
  };

  // The header takes the same swipe; on the terminal itself see lib/swipe-switch.ts.
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const onHeaderDown = (event: ReactPointerEvent) => {
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const onHeaderUp = (event: ReactPointerEvent) => {
    const start = drag.current;
    drag.current = null;
    if (!start || start.id !== event.pointerId) return;
    const target = headerSwipe(event.clientX - start.x, event.clientY - start.y);
    if (target) go(target);
  };

  const fit = view.mode === "fit";

  return (
    <div className="screen">
      <header
        className="term-head"
        onPointerDown={onHeaderDown}
        onPointerUp={onHeaderUp}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        <button
          type="button"
          className="head-button"
          aria-label={messages.back}
          onClick={props.onBack}
        >
          <Icon name="back" size={22} />
        </button>

        <div className="head-title">
          <div className={`head-name state-${kind}`} title={statusLabel(kind, messages)}>
            <StateGlyph kind={kind} size={13} />
            <span className="head-name-text">{title}</span>
          </div>
          <div className="head-sub">
            <span className={`head-state state-${kind}`}>{statusLabel(kind, messages)}</span>
            {info && <span className="head-shelf">{info.profileName}</span>}
            {position && position.count > 1 && (
              <span
                className="head-position"
                aria-label={messages.terminalPosition(position.index + 1, position.count)}
              >
                {position.index + 1} / {position.count}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          className="head-button head-close"
          aria-label={messages.closeTerminal}
          disabled={!connected || view.gone || !info}
          onClick={props.onClose}
        >
          <Icon name="close" size={20} />
        </button>
        <button
          type="button"
          className={`size-toggle${fit ? " size-toggle-on" : ""}`}
          aria-pressed={fit}
          title={fit ? messages.restoreSize : messages.fitToPhone}
          disabled={inputOff && !fit}
          onClick={() => sessionRef.current?.toggleFit()}
        >
          <span className="size-face">
            <Icon name={fit ? "phone" : "monitor"} size={17} />
            <span>{messages.fitToPhone}</span>
          </span>
        </button>
      </header>

      {view.gone ? (
        <p className="banner banner-ended" role="status">
          <StateGlyph kind="exited" />
          <span>{messages.terminalGone}</span>
        </p>
      ) : view.exited ? (
        <p className="banner banner-ended" role="status">
          <StateGlyph kind="exited" />
          <span>{messages.processExited(view.exitCode)}</span>
        </p>
      ) : !connected ? (
        <p className="banner banner-paused" role="status">
          <Spinner />
          <span>
            <b>{connectionLabel(status, messages)}</b> {messages.terminalPaused}
          </span>
        </p>
      ) : null}

      <div
        className={`term-area${ended ? " term-area-ended" : !connected ? " term-area-paused" : ""}`}
      >
        <div
          className={`term-scroller${props.enterFrom ? ` term-enter-${props.enterFrom}` : ""}`}
          ref={scrollerRef}
        >
          <div className="term-mount" ref={mountRef} />
        </div>
        {position?.prev && (
          <div className="swipe-hint swipe-hint-prev" ref={prevHintRef} aria-hidden="true">
            {nameOf(position.prev)}
          </div>
        )}
        {position?.next && (
          <div className="swipe-hint swipe-hint-next" ref={nextHintRef} aria-hidden="true">
            {nameOf(position.next)}
          </div>
        )}
        {!view.loaded && !view.gone && connected && (
          <p className="term-loading">{messages.loadingTerminal}</p>
        )}
        {view.scrolledUp && (
          <button
            type="button"
            className="jump-button"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => sessionRef.current?.jumpToLatest()}
          >
            <Icon name="arrowDown" size={18} strokeWidth={2.2} />
            {messages.jumpToLatest}
          </button>
        )}
      </div>

      {ended ? (
        <div className="ended-bar">
          <button type="button" className="primary-button" onClick={props.onBack}>
            {messages.back}
          </button>
        </div>
      ) : (
        <KeyBar
          messages={messages}
          mods={view.mods}
          disabled={inputOff}
          onKey={(key) => sessionRef.current?.pressKey(key)}
          onModifier={(key) => sessionRef.current?.pressModifier(key)}
          onPaste={(text) => sessionRef.current?.paste(text)}
          onToggleKeyboard={() => sessionRef.current?.toggleKeyboard()}
        />
      )}
    </div>
  );
}
