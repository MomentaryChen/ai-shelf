import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import type { ConnectionStatus, RemoteConnection } from "../connection.js";
import type { Messages } from "../lib/i18n.js";
import { shelfPosition, swipeDirection } from "../lib/shelves.js";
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
  /** The whole list, to find the neighbours on the same shelf. */
  terminals: readonly RemoteTerminalState[];
  status: ConnectionStatus;
  messages: Messages;
  onBack: () => void;
  /** Open another terminal in place of this one. */
  onSwitch: (sessionId: string) => void;
}

export function TerminalView(props: TerminalViewProps) {
  const { connection, sessionId, info, terminals, status, messages } = props;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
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

  const position = useMemo(() => shelfPosition(terminals, sessionId), [terminals, sessionId]);
  const go = (target: string | null | undefined) => {
    if (target) props.onSwitch(target);
  };

  // Swiping happens on the header only: the terminal below keeps every drag for scrolling.
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const onHeaderDown = (event: ReactPointerEvent) => {
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const onHeaderUp = (event: ReactPointerEvent) => {
    const start = drag.current;
    drag.current = null;
    if (!start || start.id !== event.pointerId) return;
    const direction = swipeDirection(event.clientX - start.x, event.clientY - start.y);
    if (direction === 1) go(position?.next);
    else if (direction === -1) go(position?.prev);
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
        <button
          type="button"
          className="head-button head-step"
          aria-label={messages.prevTerminal}
          disabled={!position?.prev}
          onClick={() => go(position?.prev)}
        >
          <Icon name="chevLeft" />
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
                className="pips"
                role="img"
                aria-label={messages.shelfPosition(position.index + 1, position.count)}
              >
                {Array.from({ length: position.count }, (_, index) => (
                  <span key={index} className={`pip${index === position.index ? " pip-on" : ""}`} />
                ))}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          className="head-button head-step"
          aria-label={messages.nextTerminal}
          disabled={!position?.next}
          onClick={() => go(position?.next)}
        >
          <Icon name="chevRight" />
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
        <div className="term-scroller" ref={scrollerRef}>
          <div className="term-mount" ref={mountRef} />
        </div>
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
