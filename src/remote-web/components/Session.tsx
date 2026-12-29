import { useEffect, useRef, useState } from "react";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import { fetchSession, signOutDevice } from "../api.js";
import { RemoteConnection, type ConnectionStatus, type StopReason } from "../connection.js";
import type { Messages } from "../lib/i18n.js";
import { countWaiting } from "../lib/terminals.js";
import { TerminalList } from "./TerminalList.js";
import { TerminalView } from "./TerminalView.js";

/** Which terminal is open lives in the history entry, so the back gesture closes it. */
function sessionIdFromHistory(): string | null {
  const state: unknown = history.state;
  if (typeof state !== "object" || state === null) return null;
  const id = (state as { terminal?: unknown }).terminal;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export interface SessionProps {
  deviceName: string;
  messages: Messages;
  onStopped: (reason: StopReason) => void;
  onSignedOut: () => void;
}

/** Everything a paired device sees: the terminal list and the open terminal. */
export function Session(props: SessionProps) {
  const { messages } = props;
  const [connection, setConnection] = useState<RemoteConnection | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [terminals, setTerminals] = useState<RemoteTerminalState[]>([]);
  const [listKnown, setListKnown] = useState(false);
  const [deviceName, setDeviceName] = useState(props.deviceName);
  const [openId, setOpenId] = useState<string | null>(sessionIdFromHistory);

  const onStopped = useRef(props.onStopped);
  onStopped.current = props.onStopped;

  useEffect(() => {
    const conn = new RemoteConnection({
      checkSession: fetchSession,
      onStopped: (reason) => onStopped.current(reason),
    });
    conn.subscribe((message) => {
      if (message.t === "welcome") {
        if (message.deviceName) setDeviceName(message.deviceName);
        setTerminals(message.terminals);
        setListKnown(true);
      } else if (message.t === "terminals") {
        setTerminals(message.terminals);
        setListKnown(true);
      }
    });
    conn.onStatus(setStatus);
    setConnection(conn);
    conn.start();
    return () => {
      conn.dispose();
      setConnection(null);
    };
  }, []);

  useEffect(() => {
    const onPopState = () => setOpenId(sessionIdFromHistory());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const waiting = countWaiting(terminals);
  useEffect(() => {
    document.title = waiting > 0 ? `(${waiting}) ${messages.appName}` : messages.appName;
  }, [waiting, messages]);

  const open = (sessionId: string) => {
    history.pushState({ terminal: sessionId }, "");
    setOpenId(sessionId);
  };

  const back = () => {
    // Pop the entry `open` pushed; popstate then clears the view. After a
    // reload straight into a terminal there may be nothing to pop.
    if (sessionIdFromHistory() !== null && history.length > 1) {
      history.back();
      return;
    }
    history.replaceState(null, "");
    setOpenId(null);
  };

  // Moving along a shelf replaces the open terminal, so "back" still lands on the wall.
  const switchTo = (sessionId: string) => {
    history.replaceState({ terminal: sessionId }, "");
    setOpenId(sessionId);
  };

  const signOut = () => {
    void signOutDevice().then((done) => {
      if (done) props.onSignedOut();
    });
  };

  if (openId !== null && connection) {
    return (
      <TerminalView
        key={openId}
        connection={connection}
        sessionId={openId}
        info={terminals.find((terminal) => terminal.sessionId === openId)}
        terminals={terminals}
        status={status}
        messages={messages}
        onBack={back}
        onSwitch={switchTo}
      />
    );
  }

  return (
    <TerminalList
      terminals={terminals}
      listKnown={listKnown}
      status={status}
      deviceName={deviceName}
      messages={messages}
      onOpen={open}
      onSignOut={signOut}
    />
  );
}
