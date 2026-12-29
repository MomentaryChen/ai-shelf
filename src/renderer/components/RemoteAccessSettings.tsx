import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { E2EE_INSECURE_SESSION_IDLE_MS, E2EE_SAS_DIGITS } from "../../shared/remote-e2ee.js";
import {
  REMOTE_SESSION_IDLE_MS,
  type RemoteAccessState,
  type RemoteDeviceInfo,
  type RemotePairingOffer,
  type RemotePairingRequestInfo,
} from "../../shared/remote-protocol.js";
import { useLocale } from "../i18n/LocaleProvider";
import {
  findNewDevice,
  formatPairingCountdown,
  parseHttpsOrigin,
  relativeTimeParts,
} from "../remote-access-format";
import { writeClipboardText } from "../terminal/xterm-clipboard";
import { ConfirmDialog } from "./ConfirmDialog";

const IDLE_DAYS = Math.round(REMOTE_SESSION_IDLE_MS / 86_400_000);
const INSECURE_IDLE_DAYS = Math.round(E2EE_INSECURE_SESSION_IDLE_MS / 86_400_000);
const PAIRING_CODE_SHAPE = new RegExp(`^[0-9]{${E2EE_SAS_DIGITS}}$`);
const PAIRED_NOTICE_MS = 5000;
const COPIED_NOTICE_MS = 1500;

function isRemoteAccessState(value: unknown): value is RemoteAccessState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<RemoteAccessState>;
  return typeof v.enabled === "boolean" && Array.isArray(v.devices);
}

function isPairingOffer(value: unknown): value is RemotePairingOffer {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<RemotePairingOffer>;
  return (
    typeof v.url === "string" && typeof v.qrDataUrl === "string" && typeof v.expiresAt === "number"
  );
}

/**
 * The main-process handlers ship separately from this panel. A missing method or
 * an unregistered channel both end up here as undefined instead of a throw.
 */
async function callRemote<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch {
    return undefined;
  }
}

/** One line of text to copy, with its button. `chrome` is for use inside a Dialog. */
function CopyRow({
  text,
  tone = "default",
  wrap = false,
}: {
  text: string;
  tone?: "default" | "chrome";
  wrap?: boolean;
}) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), COPIED_NOTICE_MS);
    return () => window.clearTimeout(id);
  }, [copied]);

  const frame =
    tone === "chrome"
      ? "border-chrome-border-subtle bg-chrome-bg text-chrome-text"
      : "border-border bg-bg-secondary text-text-primary";

  return (
    <div className={`flex items-center gap-2 rounded-lg border py-1.5 pr-1.5 pl-3 ${frame}`}>
      <code
        data-no-dialog-drag
        title={text}
        className={`min-w-0 flex-1 font-mono text-[12px] select-text ${
          wrap ? "break-all" : "truncate"
        }`}
      >
        {text}
      </code>
      <Button
        type="button"
        variant={tone === "chrome" ? "chromeOutline" : "outline"}
        size="sm"
        className="shrink-0 text-[12px]"
        onClick={() => {
          void writeClipboardText(text).then((ok) => {
            if (ok) setCopied(true);
          });
        }}
      >
        <span aria-live="polite">
          {copied ? t("settings.remote.copied") : t("settings.remote.copy")}
        </span>
      </Button>
    </div>
  );
}

type PairingPhase =
  | { kind: "loading" }
  | { kind: "offer"; offer: RemotePairingOffer }
  /** `message` is null when the request itself failed (handler missing). */
  | { kind: "error"; message: string | null };

type ConfirmNote = { kind: "wrong"; attemptsLeft: number } | { kind: "failed" };

function PairingDialog({
  open,
  devices,
  request,
  via,
  onClose,
  onPaired,
}: {
  open: boolean;
  /** A local network address to pair over, instead of the default address. */
  via: string | null;
  devices: RemoteDeviceInfo[];
  /** A device that scanned the code and waits for its six digits to be typed here. */
  request: RemotePairingRequestInfo | null;
  onClose: () => void;
  onPaired: () => void;
}) {
  const { t } = useLocale();
  const [phase, setPhase] = useState<PairingPhase>({ kind: "loading" });
  const [now, setNow] = useState(() => Date.now());
  const [code, setCode] = useState("");
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmNote, setConfirmNote] = useState<ConfirmNote | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const devicesRef = useRef(devices);
  devicesRef.current = devices;
  const knownIdsRef = useRef<ReadonlySet<string>>(new Set());
  const requestSeqRef = useRef(0);
  const activeRef = useRef(false);
  const pairedRef = useRef(false);

  const requestCode = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setPhase({ kind: "loading" });
    const result = await callRemote(() => window.api.remoteAccessCreatePairing(via ?? undefined));
    if (seq !== requestSeqRef.current) {
      // The dialog closed while the code was being made: the close-time cancel
      // may have run before this offer existed, so cancel it again.
      if (!activeRef.current) void callRemote(() => window.api.remoteAccessCancelPairing());
      return;
    }
    if (isPairingOffer(result)) {
      setNow(Date.now());
      setPhase({ kind: "offer", offer: result });
    } else if (result && typeof (result as { error?: unknown }).error === "string") {
      setPhase({ kind: "error", message: (result as { error: string }).error });
    } else {
      setPhase({ kind: "error", message: null });
    }
  }, [via]);

  // Declared before the pairing-detection effect so `knownIdsRef` is set first.
  useEffect(() => {
    if (!open) return;
    activeRef.current = true;
    pairedRef.current = false;
    knownIdsRef.current = new Set(devicesRef.current.map((d) => d.id));
    void requestCode();
    return () => {
      activeRef.current = false;
      requestSeqRef.current += 1;
      // A used code is already dead; only an unused one needs killing.
      if (!pairedRef.current) void callRemote(() => window.api.remoteAccessCancelPairing());
    };
  }, [open, requestCode]);

  useEffect(() => {
    if (!open || pairedRef.current) return;
    if (findNewDevice(knownIdsRef.current, devices)) {
      pairedRef.current = true;
      onPaired();
    }
  }, [open, devices, onPaired]);

  const ticking = open && phase.kind === "offer";
  useEffect(() => {
    if (!ticking) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [ticking]);

  const msLeft = phase.kind === "offer" ? phase.offer.expiresAt - now : 0;
  const expired = phase.kind === "offer" && msLeft <= 0;
  /** A device is waiting: the QR code gives way to the box for its code. */
  const confirming = phase.kind === "offer" && !expired && request !== null;
  const codeComplete = PAIRING_CODE_SHAPE.test(code);

  useEffect(() => {
    if (!confirming) return;
    setCode("");
    setConfirmNote(null);
    // The box takes the focus, never a button: nothing here is one keypress away.
    codeRef.current?.focus();
  }, [confirming]);

  const submitCode = useCallback(async () => {
    if (!PAIRING_CODE_SHAPE.test(code) || confirmBusy) return;
    setConfirmBusy(true);
    const result = await callRemote(() => window.api.remoteAccessConfirmPairing(code));
    setConfirmBusy(false);
    if (!activeRef.current) return;
    switch (result?.result) {
      case "paired":
        if (!pairedRef.current) {
          pairedRef.current = true;
          onPaired();
        }
        return;
      case "wrong":
        setCode("");
        setConfirmNote({ kind: "wrong", attemptsLeft: result.attemptsLeft });
        codeRef.current?.focus();
        return;
      case "rejected":
        setPhase({ kind: "error", message: "rejected" });
        return;
      case "none":
        setPhase({ kind: "error", message: "expired" });
        return;
      default:
        setConfirmNote({ kind: "failed" });
    }
  }, [code, confirmBusy, onPaired]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-[15px]">
            {confirming ? t("settings.remote.pair.confirmTitle") : t("settings.remote.pair.title")}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-relaxed">
            {confirming
              ? t("settings.remote.pair.confirmDescription")
              : t("settings.remote.pair.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-[252px] flex-col items-center justify-center gap-3">
          {phase.kind === "loading" && (
            <p className="text-[12px] text-chrome-text-muted">{t("settings.remote.pair.loading")}</p>
          )}

          {phase.kind === "error" && (
            <>
              <p role="alert" className="text-center text-[12px] leading-snug text-fail">
                {phase.message === null
                  ? t("settings.remote.unavailable")
                  : phase.message === "not-enabled"
                    ? t("settings.remote.pair.errorNotEnabled")
                    : phase.message === "no-address"
                      ? t("settings.remote.pair.errorNoAddress")
                      : phase.message === "qr-failed"
                        ? t("settings.remote.pair.errorQrFailed")
                        : phase.message === "rejected"
                          ? t("settings.remote.pair.errorRejected")
                          : phase.message === "expired"
                            ? t("settings.remote.pair.expired")
                            : t("settings.remote.pair.error", { error: phase.message })}
              </p>
              <Button
                type="button"
                variant="chromeOutline"
                size="sm"
                onClick={() => void requestCode()}
              >
                {t("settings.remote.pair.newCode")}
              </Button>
            </>
          )}

          {phase.kind === "offer" && expired && (
            <>
              <p role="status" className="text-[13px] font-medium text-chrome-text">
                {t("settings.remote.pair.expired")}
              </p>
              <Button
                type="button"
                variant="chromeSolid"
                size="sm"
                onClick={() => void requestCode()}
              >
                {t("settings.remote.pair.newCode")}
              </Button>
            </>
          )}

          {confirming && request && (
            <div className="flex w-full flex-col gap-3">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
                <dt className="text-chrome-text-muted">{t("settings.remote.pair.confirmDevice")}</dt>
                <dd className="min-w-0 break-words font-medium text-chrome-text">
                  {request.deviceName}
                </dd>
                <dt className="text-chrome-text-muted">
                  {t("settings.remote.pair.confirmUserAgent")}
                </dt>
                <dd className="min-w-0 break-words text-chrome-text">
                  {request.userAgent || t("settings.remote.pair.confirmUserAgentUnknown")}
                </dd>
              </dl>
              {request.insecureContext && (
                <p className="text-[12px] leading-snug text-warn">
                  {t("settings.remote.pair.confirmInsecure")}
                </p>
              )}
              <Label
                htmlFor="remote-pairing-code"
                className="text-[12px] font-normal text-chrome-text-muted"
              >
                {t("settings.remote.pair.confirmCodeLabel")}
              </Label>
              <Input
                ref={codeRef}
                id="remote-pairing-code"
                data-no-dialog-drag
                type="text"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                maxLength={E2EE_SAS_DIGITS}
                placeholder={"0".repeat(E2EE_SAS_DIGITS)}
                value={code}
                readOnly={confirmBusy}
                aria-invalid={confirmNote?.kind === "wrong"}
                onChange={(e) => {
                  setCode(e.target.value.replace(/[^0-9]/g, "").slice(0, E2EE_SAS_DIGITS));
                  setConfirmNote(null);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  // Enter does nothing until all the digits are there.
                  e.preventDefault();
                  if (codeComplete) void submitCode();
                }}
                className="border-chrome-border-subtle bg-chrome-bg text-center font-mono text-[20px] tracking-[0.4em] text-chrome-text tabular-nums"
              />
              {confirmNote && (
                <p role="alert" className="text-[12px] leading-snug text-fail">
                  {confirmNote.kind === "wrong"
                    ? t("settings.remote.pair.confirmWrong", { count: confirmNote.attemptsLeft })
                    : t("settings.remote.pair.confirmFailed")}
                </p>
              )}
              <p className="text-[12px] text-chrome-text-muted tabular-nums">
                {t("settings.remote.pair.expiresIn", { time: formatPairingCountdown(msLeft) })}
              </p>
            </div>
          )}

          {phase.kind === "offer" && !expired && !confirming && (
            <>
              {/* Always white with a quiet zone: a QR code on a dark surface does not scan. */}
              <div className="rounded-lg bg-white p-4">
                <img
                  src={phase.offer.qrDataUrl}
                  alt={t("settings.remote.pair.qrAlt")}
                  width={220}
                  height={220}
                  draggable={false}
                  className="block h-[220px] w-[220px]"
                  style={{ imageRendering: "pixelated" }}
                />
              </div>
              <p className="text-[12px] text-chrome-text-muted tabular-nums">
                {t("settings.remote.pair.expiresIn", { time: formatPairingCountdown(msLeft) })}
              </p>
            </>
          )}
        </div>

        {phase.kind === "offer" && !expired && !confirming && (
          <CopyRow text={phase.offer.url} tone="chrome" wrap />
        )}

        <DialogFooter>
          {/* Closing the dialog cancels the offer, which rejects a waiting device. */}
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {confirming ? t("settings.remote.pair.reject") : t("settings.remote.pair.close")}
          </Button>
          {confirming && (
            <Button
              type="button"
              variant="chromeSolid"
              size="sm"
              disabled={!codeComplete || confirmBusy}
              onClick={() => void submitCode()}
            >
              {t("settings.remote.pair.confirmAction")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function useLastSeenFormatter(locale: string) {
  return useMemo(() => {
    const tag = locale === "zh" ? "zh-TW" : "en";
    const rtf = new Intl.RelativeTimeFormat(tag, { numeric: "auto" });
    return (timestamp: number, now: number) => {
      const parts = relativeTimeParts(timestamp, now);
      return parts ? rtf.format(parts.value, parts.unit) : new Date(timestamp).toLocaleDateString(tag);
    };
  }, [locale]);
}

const HINT = "text-[11px] leading-snug text-text-tertiary";

/** Settings → Remote access: enable, public address, paired devices. */
export function RemoteAccessSettings({ sectionTitle }: { sectionTitle: string }) {
  const { t, locale } = useLocale();
  const formatLastSeen = useLastSeenFormatter(locale);

  const [state, setState] = useState<RemoteAccessState | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [addressDraft, setAddressDraft] = useState("");
  const [addressInvalid, setAddressInvalid] = useState(false);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingVia, setPairingVia] = useState<string | null>(null);
  const [pairedNotice, setPairedNotice] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<RemoteDeviceInfo | null>(null);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const applyResult = useCallback((result: unknown) => {
    if (isRemoteAccessState(result)) {
      setState(result);
      setUnavailable(false);
    } else {
      setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void callRemote(() => window.api.remoteAccessGetState()).then((result) => {
      if (!cancelled) applyResult(result);
    });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = window.api.onRemoteAccessState((next) => {
        if (isRemoteAccessState(next)) applyResult(next);
      });
    } catch {
      // Older preload without the subscription: the panel still works from call results.
    }
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [applyResult]);

  const savedBaseUrl = state?.baseUrl ?? null;
  useEffect(() => {
    setAddressDraft(savedBaseUrl ?? "");
    setAddressInvalid(false);
  }, [savedBaseUrl]);

  useEffect(() => {
    if (!pairedNotice) return;
    const id = window.setTimeout(() => setPairedNotice(false), PAIRED_NOTICE_MS);
    return () => window.clearTimeout(id);
  }, [pairedNotice]);

  const deviceCount = state?.devices.length ?? 0;
  useEffect(() => {
    if (deviceCount === 0) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [deviceCount]);

  const mutate = useCallback(
    async (fn: () => Promise<RemoteAccessState>) => {
      setBusy(true);
      try {
        applyResult(await callRemote(fn));
      } finally {
        setBusy(false);
      }
    },
    [applyResult],
  );

  const closePairing = useCallback(() => setPairingOpen(false), []);
  const handlePaired = useCallback(() => {
    setPairingOpen(false);
    setPairedNotice(true);
  }, []);

  const enabled = state?.enabled === true;
  const lanUrls = state?.lanUrls ?? [];
  const effectiveUrl = state
    ? (state.baseUrl ?? state.detectedBaseUrl ?? lanUrls[0] ?? null)
    : null;
  // Only when an HTTPS address is the default: otherwise "Add device" already uses the LAN one.
  const lanPairUrl =
    state?.lanEnabled === true && (state.baseUrl ?? state.detectedBaseUrl) ? (lanUrls[0] ?? null) : null;
  const draftTrimmed = addressDraft.trim();
  const draftUnchanged = draftTrimmed === (savedBaseUrl ?? "");

  function saveAddress() {
    const origin = parseHttpsOrigin(addressDraft);
    if (!origin) {
      setAddressInvalid(true);
      return;
    }
    setAddressInvalid(false);
    setAddressDraft(origin);
    void mutate(() => window.api.remoteAccessSetBaseUrl(origin));
  }

  return (
    <>
      {/* Enable */}
      <div>
        <p className={sectionTitle}>{t("settings.remote.title")}</p>
        <Label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border px-3.5 py-3 font-normal transition-colors hover:border-accent/40">
          <Checkbox
            checked={enabled}
            disabled={state === null || busy}
            onCheckedChange={(v) => void mutate(() => window.api.remoteAccessSetEnabled(v === true))}
            className="mt-0.5"
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-[13px] text-text-primary">{t("settings.remote.enable")}</span>
            <span className={HINT}>{t("settings.remote.enableHint")}</span>
          </span>
        </Label>
        {unavailable && <p className={`mt-2 ${HINT}`}>{t("settings.remote.unavailable")}</p>}
        {state && enabled && !state.listening && (
          <p role="alert" className="mt-2 text-[11px] leading-snug text-fail">
            {state.error
              ? t("settings.remote.startFailed", { error: state.error })
              : t("settings.remote.startFailedUnknown")}
          </p>
        )}
      </div>

      {/* Address */}
      {state && enabled && (
        <div>
          <p className={sectionTitle}>{t("settings.remote.address")}</p>
          {effectiveUrl ? (
            <>
              <CopyRow text={effectiveUrl} />
              <p className={`mt-1.5 ${HINT}`}>
                {state.baseUrl === null
                  ? state.detectedBaseUrl
                    ? t("settings.remote.addressDetected")
                    : t("settings.remote.addressLan")
                  : state.detectedBaseUrl && state.detectedBaseUrl !== state.baseUrl
                    ? t("settings.remote.addressCustomDetected", { url: state.detectedBaseUrl })
                    : t("settings.remote.addressCustom")}
              </p>
            </>
          ) : (
            <p className="text-[12px] leading-snug text-warn">
              {state.port === null
                ? t("settings.remote.addressMissingNoPort")
                : t("settings.remote.addressMissing", { port: state.port })}
            </p>
          )}

          <Label
            htmlFor="remote-access-address"
            className="mt-3 mb-1.5 block text-[12px] font-normal text-text-secondary"
          >
            {t("settings.remote.addressOverride")}
          </Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="remote-access-address"
              type="url"
              inputMode="url"
              spellCheck={false}
              autoComplete="off"
              placeholder="https://pc.tail1234.ts.net"
              value={addressDraft}
              aria-invalid={addressInvalid}
              onChange={(e) => {
                setAddressDraft(e.target.value);
                setAddressInvalid(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && draftTrimmed !== "" && !draftUnchanged && !busy) {
                  saveAddress();
                }
              }}
              className="min-w-0 flex-1 basis-56 border-border bg-bg-secondary font-mono text-[12px] focus-visible:border-accent/40"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 text-[12px]"
              disabled={busy || draftTrimmed === "" || draftUnchanged}
              onClick={saveAddress}
            >
              {t("settings.remote.addressSave")}
            </Button>
            {state.baseUrl !== null && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0 text-[12px]"
                disabled={busy}
                onClick={() => void mutate(() => window.api.remoteAccessSetBaseUrl(null))}
              >
                {state.detectedBaseUrl
                  ? t("settings.remote.addressUseDetected")
                  : t("settings.remote.addressClear")}
              </Button>
            )}
          </div>
          {addressInvalid && (
            <p role="alert" className="mt-1.5 text-[11px] leading-snug text-fail">
              {t("settings.remote.addressInvalid")}
            </p>
          )}

          {state.port !== null && (
            <>
              <p className={`mt-3 mb-1.5 ${HINT}`}>
                {t("settings.remote.publishHint", { port: state.port })}
              </p>
              <CopyRow text={`tailscale serve --bg ${state.port}`} />
            </>
          )}

          <Label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg border border-border px-3.5 py-3 font-normal transition-colors hover:border-accent/40">
            <Checkbox
              checked={state.lanEnabled === true}
              disabled={busy}
              onCheckedChange={(v) =>
                void mutate(() => window.api.remoteAccessSetLanEnabled(v === true))
              }
              className="mt-0.5"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-[13px] text-text-primary">{t("settings.remote.lanEnable")}</span>
              <span className="text-[11px] leading-snug text-warn">
                {t("settings.remote.lanHint")}
              </span>
            </span>
          </Label>
          {state.lanEnabled === true &&
            (lanUrls.length > 0 ? (
              <div className="mt-2 flex flex-col gap-1.5">
                {lanUrls.map((url) => (
                  <CopyRow key={url} text={url} />
                ))}
              </div>
            ) : (
              <p className={`mt-2 ${HINT}`}>{t("settings.remote.lanNoAddress")}</p>
            ))}
        </div>
      )}

      {/* Devices */}
      {state && enabled && (
        <div>
          <p className={sectionTitle}>{t("settings.remote.devices")}</p>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-[12px]"
              disabled={!effectiveUrl || !state.listening}
              onClick={() => {
                setPairedNotice(false);
                setPairingVia(null);
                setPairingOpen(true);
              }}
            >
              {t("settings.remote.addDevice")}
            </Button>
            {lanPairUrl && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-[12px]"
                disabled={!state.listening}
                title={lanPairUrl}
                onClick={() => {
                  setPairedNotice(false);
                  setPairingVia(lanPairUrl);
                  setPairingOpen(true);
                }}
              >
                {t("settings.remote.addDeviceLan")}
              </Button>
            )}
            {!effectiveUrl && <span className={HINT}>{t("settings.remote.addDeviceNeedsAddress")}</span>}
            {pairedNotice && (
              <span role="status" className="text-[12px] text-ok">
                {t("settings.remote.paired")}
              </span>
            )}
          </div>

          {state.devices.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-3.5 py-3 text-[12px] text-text-tertiary">
              {t("settings.remote.noDevices")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {state.devices.map((device) => (
                <li
                  key={device.id}
                  className="flex items-center gap-3 rounded-lg border border-border px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="truncate text-[13px] text-text-primary"
                        title={device.userAgent || device.name}
                      >
                        {device.name}
                      </span>
                      {device.connected && (
                        <Badge variant="ok">{t("settings.remote.connected")}</Badge>
                      )}
                      {device.held === true && (
                        <Badge variant="warn">{t("settings.remote.held")}</Badge>
                      )}
                    </span>
                    <span className={HINT}>
                      {t("settings.remote.lastSeen", {
                        time: formatLastSeen(device.lastSeenAt, now),
                      })}
                    </span>
                    {device.insecureContext === true && (
                      <span className="text-[11px] leading-snug text-warn">
                        {t("settings.remote.insecureDevice", { days: INSECURE_IDLE_DAYS })}
                      </span>
                    )}
                  </div>
                  {device.held === true ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0 text-[12px]"
                      disabled={busy}
                      onClick={() =>
                        void mutate(() => window.api.remoteAccessAllowDevice(device.id))
                      }
                    >
                      {t("settings.remote.allow")}
                    </Button>
                  ) : (
                    device.connected && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="shrink-0 text-[12px]"
                        disabled={busy}
                        onClick={() =>
                          void mutate(() => window.api.remoteAccessDisconnectDevice(device.id))
                        }
                      >
                        {t("settings.remote.disconnect")}
                      </Button>
                    )
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 text-[12px]"
                    disabled={busy}
                    onClick={() => {
                      setRevokeTarget(device);
                      setRevokeOpen(true);
                    }}
                  >
                    {t("settings.remote.revoke")}
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <p className={`mt-3 ${HINT}`}>{t("settings.remote.idleNote", { days: IDLE_DAYS })}</p>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-2 text-[12px]"
            disabled={busy}
            onClick={() => setResetOpen(true)}
          >
            {t("settings.remote.resetKey")}
          </Button>

          <PairingDialog
            open={pairingOpen}
            devices={state.devices}
            request={state.pairingRequest ?? null}
            via={pairingVia}
            onClose={closePairing}
            onPaired={handlePaired}
          />
        </div>
      )}

      <ConfirmDialog
        open={revokeOpen}
        title={t("settings.remote.revokeTitle", { name: revokeTarget?.name ?? "" })}
        description={t("settings.remote.revokeConfirm")}
        confirmLabel={t("settings.remote.revoke")}
        confirmVariant="destructive"
        defaultFocus="cancel"
        onCancel={() => setRevokeOpen(false)}
        onConfirm={() => {
          setRevokeOpen(false);
          const id = revokeTarget?.id;
          if (id) void mutate(() => window.api.remoteAccessRevokeDevice(id));
        }}
      />

      <ConfirmDialog
        open={resetOpen}
        title={t("settings.remote.resetKeyTitle")}
        description={t("settings.remote.resetKeyConfirm")}
        confirmLabel={t("settings.remote.resetKey")}
        confirmVariant="destructive"
        defaultFocus="cancel"
        onCancel={() => setResetOpen(false)}
        onConfirm={() => {
          setResetOpen(false);
          void mutate(() => window.api.remoteAccessResetIdentity());
        }}
      />
    </>
  );
}
