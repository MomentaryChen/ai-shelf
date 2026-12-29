import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { fetchSession, pairDevice, type PairFailure } from "./api.js";
import { Session } from "./components/Session.js";
import type { StopReason } from "./connection.js";
import { deviceNameFromUserAgent } from "./lib/device-name.js";
import type { Messages } from "./lib/i18n.js";

type UnpairedNotice = PairFailure | "revoked" | "signed_out";

type Phase =
  | { kind: "boot"; pairing: boolean }
  | { kind: "unpaired"; notice: UnpairedNotice | null }
  | { kind: "unreachable" }
  | { kind: "outdated" }
  | { kind: "ready"; deviceName: string };

function noticeText(notice: UnpairedNotice, messages: Messages): string {
  switch (notice) {
    case "invalid_code":
      return messages.pairErrorInvalidCode;
    case "rate_limited":
      return messages.pairErrorRateLimited;
    case "disabled":
      return messages.pairErrorDisabled;
    case "bad_request":
      return messages.pairErrorBadRequest;
    case "network":
      return messages.pairErrorNetwork;
    case "revoked":
      return messages.pairRevoked;
    case "signed_out":
      return messages.pairSignedOut;
  }
}

function Notice(props: { title: string; children: ReactNode }) {
  return (
    <div className="screen">
      <main className="notice">
        <h1>{props.title}</h1>
        {props.children}
      </main>
    </div>
  );
}

export interface AppProps {
  messages: Messages;
  /** Pairing code taken from the URL fragment before the first render. */
  pairCode: string | null;
}

export function App({ messages, pairCode }: AppProps) {
  const [phase, setPhase] = useState<Phase>({ kind: "boot", pairing: pairCode !== null });
  // The code is single use; it is kept only until the server has answered it.
  const pendingCode = useRef(pairCode);
  const booting = useRef(false);

  const boot = useCallback(async () => {
    if (booting.current) return;
    booting.current = true;
    try {
      let pairError: PairFailure | null = null;
      const code = pendingCode.current;
      if (code !== null) {
        setPhase({ kind: "boot", pairing: true });
        const paired = await pairDevice(code, deviceNameFromUserAgent(navigator.userAgent));
        if (paired.ok) pendingCode.current = null;
        else {
          pairError = paired.error;
          // Keep the code for "Try again" only if it never reached the server.
          if (paired.error !== "network") pendingCode.current = null;
        }
      }
      const session = await fetchSession();
      if (session.kind === "ok") {
        // Already paired: a stale code in the URL is not worth an error.
        pendingCode.current = null;
        setPhase({ kind: "ready", deviceName: session.deviceName });
      } else if (session.kind === "unpaired") {
        setPhase({ kind: "unpaired", notice: pairError });
      } else if (pairError !== null && pairError !== "network") {
        setPhase({ kind: "unpaired", notice: pairError });
      } else {
        setPhase({ kind: "unreachable" });
      }
    } finally {
      booting.current = false;
    }
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  // Coming back to the tab or regaining the network is the usual cure.
  const unreachable = phase.kind === "unreachable";
  useEffect(() => {
    if (!unreachable) return;
    const retry = () => {
      if (document.visibilityState === "visible") void boot();
    };
    document.addEventListener("visibilitychange", retry);
    window.addEventListener("online", retry);
    return () => {
      document.removeEventListener("visibilitychange", retry);
      window.removeEventListener("online", retry);
    };
  }, [unreachable, boot]);

  const onStopped = useCallback((reason: StopReason) => {
    setPhase(reason === "revoked" ? { kind: "unpaired", notice: "revoked" } : { kind: "outdated" });
  }, []);

  const onSignedOut = useCallback(() => {
    history.replaceState(null, "");
    setPhase({ kind: "unpaired", notice: "signed_out" });
  }, []);

  switch (phase.kind) {
    case "boot":
      return (
        <div className="screen">
          <p className="splash" role="status">
            {phase.pairing ? messages.pairing : messages.loading}
          </p>
        </div>
      );
    case "unpaired":
      return (
        <Notice title={messages.pairTitle}>
          {phase.notice && (
            <p className={`callout${phase.notice === "signed_out" ? "" : " callout-error"}`}>
              {noticeText(phase.notice, messages)}
            </p>
          )}
          <p>{messages.pairIntro}</p>
          <ol className="steps">
            {messages.pairSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </Notice>
      );
    case "unreachable":
      return (
        <Notice title={messages.unreachableTitle}>
          <p>{messages.unreachableBody}</p>
          <button type="button" className="primary-button" onClick={() => void boot()}>
            {messages.retry}
          </button>
        </Notice>
      );
    case "outdated":
      return (
        <Notice title={messages.outdatedTitle}>
          <p>{messages.outdatedBody}</p>
          <button type="button" className="primary-button" onClick={() => location.reload()}>
            {messages.reload}
          </button>
        </Notice>
      );
    case "ready":
      return (
        <Session
          deviceName={phase.deviceName}
          messages={messages}
          onStopped={onStopped}
          onSignedOut={onSignedOut}
        />
      );
  }
}
