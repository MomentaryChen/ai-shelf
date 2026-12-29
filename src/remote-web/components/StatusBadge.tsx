import type { ConnectionStatus } from "../connection.js";
import type { Messages } from "../lib/i18n.js";

export function connectionLabel(status: ConnectionStatus, messages: Messages): string {
  switch (status) {
    case "connected":
      return messages.statusConnected;
    case "connecting":
      return messages.statusConnecting;
    case "reconnecting":
      return messages.statusReconnecting;
    case "offline":
      return messages.statusOffline;
  }
}

export function StatusBadge(props: {
  status: ConnectionStatus;
  messages: Messages;
  /** Dot only; the label stays available to screen readers. */
  compact?: boolean;
}) {
  const label = connectionLabel(props.status, props.messages);
  return (
    <span className={`conn conn-${props.status}`} role="status" aria-label={label} title={label}>
      <span className="conn-dot" aria-hidden="true" />
      {!props.compact && <span className="conn-label">{label}</span>}
    </span>
  );
}
