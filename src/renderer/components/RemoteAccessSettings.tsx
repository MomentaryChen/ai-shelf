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
import {
  REMOTE_SESSION_IDLE_MS,
  type RemoteAccessState,
  type RemoteDeviceInfo,
  type RemotePairingOffer,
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

function PairingDialog({
  open,
  devices,
  onClose,
  onPaired,
}: {
  open: boolean;
  devices: RemoteDeviceInfo[];
  onClose: () => void;
  onPaired: () => void;
}) {
  const { t } = useLocale();
  const [phase, setPhase] = useState<PairingPhase>({ kind: "loading" });
  const [now, setNow] = useState(() => Date.now());

  const devicesRef = useRef(devices);
  devicesRef.current = devices;
  const knownIdsRef = useRef<ReadonlySet<string>>(new Set());
  const requestSeqRef = useRef(0);
  const activeRef = useRef(false);
  const pairedRef = useRef(false);

  const requestCode = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setPhase({ kind: "loading" });
    const result = await callRemote(() => window.api.remoteAccessCreatePairing());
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
  }, []);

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

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-[15px]">{t("settings.remote.pair.title")}</DialogTitle>
          <DialogDescription className="text-[13px] leading-relaxed">
            {t("settings.remote.pair.description")}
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

          {phase.kind === "offer" && !expired && (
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

        {phase.kind === "offer" && !expired && (
          <CopyRow text={phase.offer.url} tone="chrome" wrap />
        )}

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t("settings.remote.pair.close")}
          </Button>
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
  const [pairedNotice, setPairedNotice] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<RemoteDeviceInfo | null>(null);
  const [revokeOpen, setRevokeOpen] = useState(false);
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
                setPairingOpen(true);
              }}
            >
              {t("settings.remote.addDevice")}
            </Button>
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
                    </span>
                    <span className={HINT}>
                      {t("settings.remote.lastSeen", {
                        time: formatLastSeen(device.lastSeenAt, now),
                      })}
                    </span>
                  </div>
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

          <PairingDialog
            open={pairingOpen}
            devices={state.devices}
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
    </>
  );
}
