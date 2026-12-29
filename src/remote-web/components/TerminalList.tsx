import { useEffect, useMemo, useState } from "react";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import type { ConnectionStatus } from "../connection.js";
import type { Messages } from "../lib/i18n.js";
import {
  countWaiting,
  groupTerminals,
  shortenCwd,
  terminalStatusKind,
  type TerminalStatusKind,
} from "../lib/terminals.js";
import { StatusBadge } from "./StatusBadge.js";

function statusLabel(kind: TerminalStatusKind, messages: Messages): string {
  switch (kind) {
    case "waiting":
      return messages.stateWaiting;
    case "running":
      return messages.stateRunning;
    case "stalled":
      return messages.stateStalled;
    case "exited":
      return messages.stateExited;
    case "idle":
      return messages.stateIdle;
  }
}

/** The colour comes from the desktop's profile settings; only use it if CSS accepts it. */
function safeColor(color: string | null): string | undefined {
  if (!color) return undefined;
  return typeof CSS !== "undefined" && CSS.supports("color", color) ? color : undefined;
}

function TerminalRow(props: {
  terminal: RemoteTerminalState;
  messages: Messages;
  onOpen: (sessionId: string) => void;
}) {
  const { terminal, messages } = props;
  const kind = terminalStatusKind(terminal);
  return (
    <li>
      <button
        type="button"
        className={`row row-${kind}`}
        onClick={() => props.onOpen(terminal.sessionId)}
      >
        <span className={`dot dot-${kind}`} aria-hidden="true" />
        <span className="row-main">
          <span className="row-label">{terminal.label || terminal.tool}</span>
          <span className="row-sub">
            {terminal.tool && <span className="row-tool">{terminal.tool}</span>}
            <span className="row-cwd" title={terminal.cwd}>
              {shortenCwd(terminal.cwd)}
            </span>
          </span>
        </span>
        <span className={`row-state row-state-${kind}`}>{statusLabel(kind, messages)}</span>
      </button>
    </li>
  );
}

export interface TerminalListProps {
  terminals: readonly RemoteTerminalState[];
  /** False until the first list has arrived, so "no terminals" is not shown too early. */
  listKnown: boolean;
  status: ConnectionStatus;
  deviceName: string;
  messages: Messages;
  onOpen: (sessionId: string) => void;
  onSignOut: () => void;
}

export function TerminalList(props: TerminalListProps) {
  const { terminals, messages } = props;
  const groups = useMemo(() => groupTerminals(terminals), [terminals]);
  const waiting = useMemo(() => countWaiting(terminals), [terminals]);

  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  useEffect(() => {
    if (!confirmingSignOut) return;
    const timer = window.setTimeout(() => setConfirmingSignOut(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmingSignOut]);

  return (
    <div className="screen">
      <header className="bar">
        <h1 className="bar-title">{messages.listTitle}</h1>
        <StatusBadge status={props.status} messages={messages} />
      </header>

      <main className="list">
        {waiting > 0 && (
          <p className="waiting-banner" role="status">
            {messages.listWaiting(waiting)}
          </p>
        )}

        {groups.length === 0 ? (
          props.listKnown ? (
            <div className="empty">
              <h2>{messages.listEmptyTitle}</h2>
              <p>{messages.listEmptyBody}</p>
            </div>
          ) : (
            <p className="empty">{messages.loading}</p>
          )
        ) : (
          groups.map((group) => (
            <section key={group.profileKey} className="group">
              <h2 className="group-title">
                <span
                  className="group-accent"
                  style={{ background: safeColor(group.accentColor) }}
                  aria-hidden="true"
                />
                {group.profileName}
              </h2>
              <ul className="rows">
                {group.terminals.map((terminal) => (
                  <TerminalRow
                    key={terminal.sessionId}
                    terminal={terminal}
                    messages={messages}
                    onOpen={props.onOpen}
                  />
                ))}
              </ul>
            </section>
          ))
        )}

        <footer className="list-footer">
          {props.deviceName && <p>{messages.pairedAs(props.deviceName)}</p>}
          <button
            type="button"
            className={`link-button${confirmingSignOut ? " link-button-danger" : ""}`}
            onClick={() => {
              if (confirmingSignOut) props.onSignOut();
              else setConfirmingSignOut(true);
            }}
          >
            {confirmingSignOut ? messages.signOutConfirm : messages.signOut}
          </button>
        </footer>
      </main>
    </div>
  );
}
