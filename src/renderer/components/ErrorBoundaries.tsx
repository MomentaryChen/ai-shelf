import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorBoundary } from "../../shared/error-boundary";
import { describeError } from "../../shared/error-details";
import type { MessageKey, TranslateParams } from "../i18n";
import { useLocale } from "../i18n/LocaleProvider";
import { getStoredT } from "../i18n/stored-locale";
import { isFailedImport, renewFailedViews } from "../utils/lazy-view";

/** A missing file may stay missing (e.g. replaced by an update): say what helps then. */
const failureNote = (error: unknown): MessageKey =>
  isFailedImport(error) ? "errorBoundary.view.loadDesc" : "errorBoundary.view.desc";

type Translate = (key: MessageKey, params?: TranslateParams) => string;

/** The error's own words, with the stack folded away and one button that copies both. */
function ErrorReport({ error, t }: { error: unknown; t: Translate }) {
  const { summary, details } = describeError(error);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef(0);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const copy = async () => {
    const ok = await window.api.clipboardWriteText(details).catch(() => false);
    if (!ok) return;
    setCopied(true);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="w-full min-w-0 rounded-xl border border-current/15 px-3 py-2 text-left text-[12px]">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 py-1 font-mono break-words select-text">{summary}</p>
        <button
          type="button"
          onClick={() => void copy()}
          className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 hover:bg-current/10"
        >
          {copied ? (
            <Check aria-hidden className="h-3.5 w-3.5" />
          ) : (
            <Copy aria-hidden className="h-3.5 w-3.5" />
          )}
          {t(copied ? "errorBoundary.copied" : "errorBoundary.copy")}
        </button>
      </div>
      {details !== summary && (
        <details>
          <summary className="cursor-pointer py-1">{t("errorBoundary.details")}</summary>
          <pre className="max-h-40 overflow-auto font-mono text-[11px] whitespace-pre-wrap break-words select-text">
            {details}
          </pre>
        </details>
      )}
    </div>
  );
}

/**
 * Around one mode, tab or panel: the rest of the window stays mounted.
 * A failed import is tried again on retry, on a new `resetKey` and on the next mount.
 */
export function ViewErrorBoundary({
  scope,
  name,
  tone = "default",
  note,
  resetKey,
  close,
  children,
}: {
  /** For the console. */
  scope: string;
  /** Translated name of the view. */
  name: string;
  tone?: "default" | "chrome";
  /** What else the user should know before trying again. */
  note?: string;
  resetKey?: unknown;
  /** A way out, for a view that is opened and closed. */
  close?: { label: string; onClose: () => void };
  children: ReactNode;
}) {
  const { t } = useLocale();
  const chrome = tone === "chrome";
  return (
    <ErrorBoundary
      scope={scope}
      resetKey={resetKey}
      onReset={renewFailedViews}
      fallback={(error, retry) => (
        <div
          role="alert"
          className={`flex h-full min-h-0 flex-col items-center overflow-auto px-4 py-10 text-center ${
            chrome ? "text-chrome-text-muted" : "text-text-secondary"
          }`}
        >
          <div className="my-auto flex w-full max-w-lg flex-col items-center gap-3">
            <TriangleAlert aria-hidden className="h-6 w-6 shrink-0 text-fail" />
            <p
              className={`text-[15px] font-semibold ${
                chrome ? "text-chrome-text" : "text-text-primary"
              }`}
            >
              {t("errorBoundary.view.title", { name })}
            </p>
            <p className="text-[13px] leading-normal">{note ?? t(failureNote(error))}</p>
            <ErrorReport error={error} t={t} />
            <div className="mt-1 flex flex-wrap justify-center gap-2">
              <Button variant={chrome ? "chromeSolid" : "default"} size="sm" onClick={retry}>
                {t("errorBoundary.retry")}
              </Button>
              {close && (
                <Button
                  variant={chrome ? "chromeOutline" : "secondary"}
                  size="sm"
                  onClick={close.onClose}
                >
                  {close.label}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

/** Around a dialog: the message is a dialog too, and can always be closed. */
export function DialogErrorBoundary({
  scope,
  onClose,
  children,
}: {
  scope: string;
  /** Closes the dialog in its owner. Without one it stays hidden until the window is reloaded. */
  onClose?: () => void;
  children: ReactNode;
}) {
  const { t } = useLocale();
  const [dismissed, setDismissed] = useState(false);
  const dismiss = () => {
    setDismissed(true);
    onClose?.();
  };
  if (dismissed) return null;
  return (
    <ErrorBoundary
      scope={scope}
      onReset={renewFailedViews}
      fallback={(error, retry) => (
        <Dialog open onOpenChange={(next) => !next && dismiss()}>
          <DialogContent showCloseButton={false}>
            <DialogHeader>
              <DialogTitle className="text-[15px]">{t("errorBoundary.dialog.title")}</DialogTitle>
              <DialogDescription className="text-[13px] leading-relaxed">
                {t(failureNote(error))}
              </DialogDescription>
            </DialogHeader>
            <div className="min-w-0 text-chrome-text-muted">
              <ErrorReport error={error} t={t} />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" onClick={dismiss}>
                {t("errorBoundary.close")}
              </Button>
              <Button type="button" variant="chromeSolid" size="sm" onClick={retry}>
                {t("errorBoundary.retry")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

/**
 * Around everything a window shows. It sits outside LocaleProvider, which may be
 * what failed, so its text comes from the stored locale directly.
 */
export function RootErrorBoundary({
  scope,
  note,
  children,
}: {
  scope: string;
  /** What a reload does to the terminals of this window; read when the message is shown. */
  note: () => MessageKey | null;
  children: ReactNode;
}) {
  return (
    <ErrorBoundary
      scope={scope}
      fallback={(error) => {
        const noteKey = note();
        return (
          <div
            role="alert"
            className="flex h-screen flex-col bg-bg-primary text-center text-text-secondary"
          >
            {/* The main window has no native title bar to move it by. */}
            <div aria-hidden className="app-drag h-10 shrink-0" />
            <div className="flex min-h-0 flex-1 flex-col overflow-auto px-6 pb-10">
              <div className="m-auto flex w-full max-w-lg flex-col items-center gap-3">
                <TriangleAlert aria-hidden className="h-7 w-7 shrink-0 text-fail" />
                <h1 className="text-[17px] font-semibold text-text-primary">
                  {getStoredT("errorBoundary.root.title")}
                </h1>
                <p className="text-[13px] leading-normal">
                  {getStoredT("errorBoundary.root.desc")}
                </p>
                {noteKey && <p className="text-[13px] leading-normal">{getStoredT(noteKey)}</p>}
                <ErrorReport error={error} t={getStoredT} />
                <Button size="sm" className="mt-1" onClick={() => window.location.reload()}>
                  {getStoredT("errorBoundary.reload")}
                </Button>
              </div>
            </div>
          </div>
        );
      }}
    >
      {children}
    </ErrorBoundary>
  );
}
