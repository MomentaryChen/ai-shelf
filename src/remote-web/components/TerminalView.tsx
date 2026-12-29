import { useEffect, useRef, useState } from "react";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import type { ConnectionStatus, RemoteConnection } from "../connection.js";
import type { Messages } from "../lib/i18n.js";
import { shortenCwd } from "../lib/terminals.js";
import {
  INITIAL_TERMINAL_VIEW_STATE,
  TerminalSession,
  type TerminalViewState,
} from "../terminal/terminal-session.js";
import { KeyBar } from "./KeyBar.js";
import { StatusBadge } from "./StatusBadge.js";

export interface TerminalViewProps {
  connection: RemoteConnection;
  sessionId: string;
  /** Undefined once the desktop has closed the pane. */
  info: RemoteTerminalState | undefined;
  status: ConnectionStatus;
  messages: Messages;
  onBack: () => void;
}

export function TerminalView(props: TerminalViewProps) {
  const { connection, sessionId, info, status, messages } = props;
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
  const inputOff = view.exited || view.gone || !connected || !view.loaded;
  const title = info?.label || info?.tool || messages.listTitle;

  let banner: string | null = null;
  if (view.gone) banner = messages.terminalGone;
  else if (view.exited) banner = messages.processExited(view.exitCode);
  else if (!connected) banner = messages.terminalPaused;

  return (
    <div className="screen">
      <header className="bar">
        <button
          type="button"
          className="icon-button"
          aria-label={messages.back}
          onClick={props.onBack}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path
              d="M15 5l-7 7 7 7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div className="bar-heading">
          <span className="bar-title">{title}</span>
          {info && (
            <span className="bar-sub">
              {info.profileName}
              {info.cwd ? ` · ${shortenCwd(info.cwd)}` : ""}
            </span>
          )}
        </div>
        <StatusBadge status={status} messages={messages} compact />
        <button
          type="button"
          className={`chip-button${view.mode === "fit" ? " chip-button-on" : ""}`}
          aria-pressed={view.mode === "fit"}
          disabled={inputOff && view.mode !== "fit"}
          onClick={() => sessionRef.current?.toggleFit()}
        >
          {view.mode === "fit" ? messages.restoreSize : messages.fitToPhone}
        </button>
      </header>

      {banner && (
        <p className={`banner${view.gone || view.exited ? "" : " banner-warn"}`} role="status">
          {banner}
        </p>
      )}

      <div className="term-area">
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
            aria-label={messages.jumpToLatest}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => sessionRef.current?.jumpToLatest()}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path
                d="M6 9l6 6 6-6"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>

      <KeyBar
        messages={messages}
        mods={view.mods}
        disabled={inputOff}
        onKey={(key) => sessionRef.current?.pressKey(key)}
        onModifier={(key) => sessionRef.current?.pressModifier(key)}
        onPaste={(text) => sessionRef.current?.paste(text)}
        onToggleKeyboard={() => sessionRef.current?.toggleKeyboard()}
      />
    </div>
  );
}
