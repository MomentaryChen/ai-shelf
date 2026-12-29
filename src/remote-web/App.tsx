import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSession } from "./api.js";
import {
  OutdatedScreen,
  PairCodeScreen,
  ProblemScreen,
  ReplacePairingScreen,
  SplashScreen,
  UnpairedScreen,
  UnreachableScreen,
  type PairingProblem,
  type UnpairedNotice,
} from "./components/Screens.js";
import { Session } from "./components/Session.js";
import type { StopReason } from "./connection.js";
import { planBoot } from "./lib/boot-plan.js";
import { deviceNameFromUserAgent } from "./lib/device-name.js";
import type { PickedE2eeProvider } from "./lib/e2ee-provider.js";
import type { PairFragment, PairOffer } from "./lib/hash.js";
import type { Messages } from "./lib/i18n.js";
import type { DeviceIdentity, DeviceKeyStore } from "./lib/keystore.js";
import { pairDeviceName, runPairing, type PairTransport } from "./pairing.js";

type Phase =
  | { kind: "boot" }
  | { kind: "pairing"; code: string | null }
  /** An offer was scanned on a phone that is already paired; nothing is sent until the user says so. */
  | { kind: "replace"; offer: PairOffer }
  | { kind: "unpaired"; notice: UnpairedNotice | null }
  | { kind: "problem"; problem: PairingProblem }
  | { kind: "unreachable" }
  | { kind: "outdated" }
  | { kind: "ready"; identity: DeviceIdentity };

export interface AppProps {
  messages: Messages;
  /** What the URL fragment held, taken out of the address bar before the first render. */
  pairFragment: PairFragment;
  keyStore: DeviceKeyStore;
  /** The provider a new pairing makes its key with. */
  provider: PickedE2eeProvider;
  pairTransport: PairTransport;
  /** The page was not opened over HTTPS. */
  insecureContext: boolean;
}

export function App(props: AppProps) {
  const { messages, keyStore } = props;
  const [phase, setPhase] = useState<Phase>({ kind: "boot" });
  // The offer is single use; it is kept only until one pairing has been tried with it.
  const pending = useRef(props.pairFragment);
  const booting = useRef(false);
  const pairing = useRef<{ aborted: boolean } | null>(null);
  const deviceName = useRef(pairDeviceName(deviceNameFromUserAgent(navigator.userAgent)));

  /** Where things stand without a fresh QR code: what is stored here, what the desktop says. */
  const resume = useCallback(
    async (onUnpaired: UnpairedNotice | null) => {
      const [stored, session] = await Promise.all([keyStore.load(), fetchSession()]);
      if (session.kind === "unreachable") {
        // A failed pairing explains itself better than "can't reach".
        setPhase(
          onUnpaired && onUnpaired !== "network"
            ? { kind: "unpaired", notice: onUnpaired }
            : { kind: "unreachable" },
        );
      } else if (session.kind === "outdated") {
        setPhase({ kind: "outdated" });
      } else if (stored.status === "ok" && session.kind === "ok") {
        setPhase({ kind: "ready", identity: stored.identity });
      } else if (onUnpaired) {
        setPhase({ kind: "unpaired", notice: onUnpaired });
      } else if (session.kind === "ok") {
        setPhase({ kind: "problem", problem: "key_missing" });
      } else if (stored.status === "ok") {
        setPhase({ kind: "problem", problem: "cookie_rejected" });
      } else {
        setPhase({ kind: "unpaired", notice: null });
      }
    },
    [keyStore],
  );

  const pair = useCallback(
    async (offer: PairOffer) => {
      const signal = { aborted: false };
      pairing.current = signal;
      setPhase({ kind: "pairing", code: null });
      const outcome = await runPairing({
        crypto: props.provider.crypto,
        kind: props.provider.kind,
        offer,
        deviceName: deviceName.current,
        transport: props.pairTransport,
        keyStore,
        signal,
        onProgress: (progress) => {
          if (progress.step === "code") setPhase({ kind: "pairing", code: progress.code });
        },
      });
      pairing.current = null;
      if (outcome.ok) {
        setPhase({ kind: "ready", identity: outcome.identity });
      } else if (outcome.reason === "outdated") {
        setPhase({ kind: "outdated" });
      } else {
        // An earlier pairing that still works is worth more than an error about this one.
        await resume(outcome.reason === "cancelled" ? null : outcome.reason);
      }
    },
    [keyStore, props.provider, props.pairTransport, resume],
  );

  /** One of these at a time: each ends by deciding what is on screen. */
  const exclusively = useCallback(async (task: () => Promise<void>) => {
    if (booting.current) return;
    booting.current = true;
    try {
      await task();
    } finally {
      booting.current = false;
    }
  }, []);

  const boot = useCallback(
    () =>
      exclusively(async () => {
        const fragment = pending.current;
        pending.current = { present: false, offer: null, rest: "" };
        const plan = await planBoot(fragment, keyStore);
        if (plan.kind === "resume") await resume(plan.notice);
        // A link must not replace a working pairing by itself: ask first.
        else if (plan.kind === "confirm_replace") setPhase({ kind: "replace", offer: plan.offer });
        else await pair(plan.offer);
      }),
    [exclusively, keyStore, pair, resume],
  );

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
    history.replaceState(null, "");
    switch (reason) {
      case "revoked":
        setPhase({ kind: "unpaired", notice: "revoked" });
        return;
      case "signed_out":
        setPhase({ kind: "unpaired", notice: "signed_out" });
        return;
      case "unsupported_version":
        setPhase({ kind: "outdated" });
        return;
      case "insecure":
        setPhase({ kind: "problem", problem: "insecure" });
        return;
      case "unpaired":
        setPhase({ kind: "problem", problem: "cookie_rejected" });
        return;
    }
  }, []);

  /** "Unpair this phone" where the desktop cannot be asked: delete the keys here (R7). */
  const unpairHere = useCallback(() => {
    history.replaceState(null, "");
    void keyStore
      .clear()
      .catch(() => undefined)
      .then(() => setPhase({ kind: "unpaired", notice: "unpaired_here" }));
  }, [keyStore]);

  switch (phase.kind) {
    case "boot":
      return <SplashScreen label={messages.loading} />;
    case "pairing":
      return phase.code === null ? (
        <SplashScreen label={messages.pairing} />
      ) : (
        <PairCodeScreen
          messages={messages}
          code={phase.code}
          deviceName={deviceName.current}
          onCancel={() => {
            if (pairing.current) pairing.current.aborted = true;
            setPhase({ kind: "unpaired", notice: null });
          }}
        />
      );
    case "replace": {
      const { offer } = phase;
      return (
        <ReplacePairingScreen
          messages={messages}
          onKeep={() => {
            // The offer is dropped with this phase; the stored pairing connects as usual.
            setPhase({ kind: "boot" });
            void boot();
          }}
          onReplace={() => void exclusively(() => pair(offer))}
        />
      );
    }
    case "unpaired":
      return <UnpairedScreen messages={messages} notice={phase.notice} />;
    case "problem":
      return (
        <ProblemScreen
          messages={messages}
          problem={phase.problem}
          onRetry={() => {
            setPhase({ kind: "boot" });
            void boot();
          }}
          onPairAgain={() => setPhase({ kind: "unpaired", notice: null })}
          onUnpair={unpairHere}
        />
      );
    case "unreachable":
      return <UnreachableScreen messages={messages} onRetry={() => void boot()} />;
    case "outdated":
      return <OutdatedScreen messages={messages} onReload={() => location.reload()} />;
    case "ready":
      return (
        <Session
          identity={phase.identity}
          keyStore={keyStore}
          insecureContext={props.insecureContext}
          messages={messages}
          onStopped={onStopped}
          onUnpairedHere={unpairHere}
        />
      );
  }
}
