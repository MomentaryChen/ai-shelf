import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import {
  closeErrorText,
  closeWarning,
  closeWarningText,
  type CloseTerminalState,
} from "../lib/close-terminal.js";
import type { Messages } from "../lib/i18n.js";
import { terminalStatusKind } from "../lib/terminals.js";
import { Icon, StateGlyph } from "./Icons.js";
import { statusLabel } from "./TerminalList.js";

export interface CloseTerminalSheetProps {
  state: Exclude<CloseTerminalState, { step: "idle" }>;
  /** The terminal as the desktop lists it now; undefined once it is gone. */
  terminal: RemoteTerminalState | undefined;
  messages: Messages;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * "Close this terminal?" Says what is in it, from the state the list already
 * shows, before anything is sent. The desktop closes it; this only asks.
 */
export function CloseTerminalSheet(props: CloseTerminalSheetProps) {
  const { state, terminal, messages } = props;
  const name = terminal?.label || terminal?.tool || messages.listTitle;
  const kind = terminal ? terminalStatusKind(terminal) : "exited";
  const warning = closeWarning(kind);
  const sending = state.step === "sending" || state.step === "closed";

  return (
    <div className="sheet-layer">
      <button
        type="button"
        className="sheet-scrim"
        aria-label={messages.cancel}
        onClick={props.onCancel}
      />
      <div
        className="sheet"
        role="alertdialog"
        aria-modal="true"
        aria-label={messages.closeTerminal}
      >
        <header className="sheet-head sheet-head-plain">
          <div className="sheet-titles">
            <h2 className="sheet-title">
              {state.step === "error" ? messages.closeFailedTitle(name) : messages.closeTitle(name)}
            </h2>
            <p className={`sheet-state state-${kind}`}>
              <StateGlyph kind={kind} size={13} />
              <span>{statusLabel(kind, messages)}</span>
              {terminal?.profileName && (
                <span className="sheet-state-where">{terminal.profileName}</span>
              )}
            </p>
          </div>
        </header>
        <div className="sheet-body">
          {state.step === "error" ? (
            <p className="sheet-error" role="alert">
              <Icon name="alert" size={18} />
              <span>{closeErrorText(state.code, messages)}</span>
            </p>
          ) : (
            <div className="close-text">
              <p
                className={
                  warning === "running" || warning === "waiting" ? "close-warn" : undefined
                }
              >
                {closeWarningText(warning, messages)}
              </p>
              <p className="close-hint">{messages.closeReopenHint}</p>
            </div>
          )}
          <div className="sheet-actions">
            <button
              type="button"
              className="outline-button"
              disabled={sending}
              onClick={props.onCancel}
            >
              {state.step === "error" ? messages.close : messages.cancel}
            </button>
            {state.step !== "error" && (
              <button
                type="button"
                className="danger-button"
                disabled={sending}
                onClick={props.onConfirm}
              >
                {sending ? messages.closeSending : messages.closeTerminal}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
