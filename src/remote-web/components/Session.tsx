import { useEffect, useRef, useState } from "react";
import type { RemoteTerminalState } from "../../shared/remote-protocol.js";
import { fetchSession } from "../api.js";
import { RemoteConnection, type ConnectionStatus, type StopReason } from "../connection.js";
import type { Messages } from "../lib/i18n.js";
import type { DeviceIdentity, DeviceKeyStore } from "../lib/keystore.js";
import { countWaiting } from "../lib/terminals.js";
import { Toast } from "./Screens.js";
import { TerminalList } from "./TerminalList.js";
import { TerminalView } from "./TerminalView.js";

/** How long "your last input was not sent" stays up. */
const NOTICE_MS = 6000;

/** Which terminal is open lives in the history entry, so the back gesture closes it. */
function sessionIdFromHistory(): string | null {
  const state: unknown = history.state;
  if (typeof state !== "object" || state === null) return null;
  const id = (state as { terminal?: unknown }).terminal;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export interface SessionProps {
  /** The keys this phone connects with. */
  identity: DeviceIdentity;
  keyStore: DeviceKeyStore;
  insecureContext: boolean;
  messages: Messages;
  onStopped: (reason: StopReason) => void;
  /** The user unpaired while the desktop could not be reached: delete the keys here. */
  onUnpairedHere: () => void;
}

/** Everything a paired device sees: the terminal list and the open terminal. */
export function Session(props: SessionProps) {
  const { messages, identity, keyStore } = props;
  const [connection, setConnection] = useState<RemoteConnection | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [terminals, setTerminals] = useState<RemoteTerminalState[]>([]);
  const [listKnown, setListKnown] = useState(false);
  const [deviceName, setDeviceName] = useState("");
  const [openId, setOpenId] = useState<string | null>(sessionIdFromHistory);
  /** Counts up with every refused input, so a second one restarts the timer. */
  const [inputNotSent, setInputNotSent] = useState(0);

  const onStopped = useRef(props.onStopped);
  onStopped.current = props.onStopped;

  useEffect(() => {
    const conn = new RemoteConnection({
      identity,
      keyStore,
      checkSession: () => fetchSession(),
      onStopped: (reason) => onStopped.current(reason),
    });
    conn.subscribe((message) => {
      if (message.t === "welcome") {
        // The name comes from the desktop, inside the encrypted channel.
        setDeviceName(message.deviceName);
        setTerminals(message.terminals);
        setListKnown(true);
      } else if (message.t === "terminals") {
        setTerminals(message.terminals);
        setListKnown(true);
      }
    });
    conn.onStatus(setStatus);
    conn.onNotice(() => setInputNotSent((count) => count + 1));
    setConnection(conn);
    conn.start();
    return () => {
      conn.dispose();
      setConnection(null);
    };
  }, [identity, keyStore]);

  useEffect(() => {
    if (inputNotSent === 0) return;
    const timer = window.setTimeout(() => setInputNotSent(0), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [inputNotSent]);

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

  const unpair = () => {
    // Connected: the desktop is told, encrypted, and its `revoked` answer is
    // what deletes the keys. Otherwise the user's own request does (R7).
    if (!connection?.signOut()) props.onUnpairedHere();
  };

  const toast =
    inputNotSent > 0 ? (
      <Toast
        key={inputNotSent}
        text={messages.inputNotSent}
        dismissLabel={messages.dismiss}
        onDismiss={() => setInputNotSent(0)}
      />
    ) : null;

  if (openId !== null && connection) {
    return (
      <>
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
        {toast}
      </>
    );
  }

  return (
    <>
      <TerminalList
        terminals={terminals}
        listKnown={listKnown}
        status={status}
        deviceName={deviceName}
        insecureContext={props.insecureContext}
        messages={messages}
        onOpen={open}
        onUnpair={unpair}
      />
      {toast}
    </>
  );
}
