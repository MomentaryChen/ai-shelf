import { useState, type ReactNode } from "react";
import type { PortKillResult } from "../../shared/port-listeners.js";
import { useLocale } from "../i18n/LocaleProvider";
import type { MessageKey } from "../i18n/messages/en";
import { ConfirmDialog } from "./ConfirmDialog";

const ERROR_KEYS: Partial<Record<Exclude<PortKillResult, { ok: true }>["code"], MessageKey>> = {
  changed: "stop.error.changed",
  protected: "stop.error.protected",
  denied: "stop.error.denied",
};

type Pending<T> = { row: T; force: boolean };

/**
 * Confirm → stop → report. A process that ignores the first request gets a
 * second, separate confirmation before it is killed.
 */
export function useProcessStop<T extends { pid: number }>({
  name,
  description,
  stop,
  onStopped,
}: {
  name: (row: T) => string;
  description: (row: T) => string;
  stop: (row: T, force: boolean) => Promise<PortKillResult>;
  onStopped: (row: T) => void | Promise<void>;
}): {
  request: (row: T) => void;
  stoppingPid: number | null;
  error: string | null;
  clearError: () => void;
  dialog: ReactNode;
} {
  const { t } = useLocale();
  const [pending, setPending] = useState<Pending<T> | null>(null);
  const [stoppingPid, setStoppingPid] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async ({ row, force }: Pending<T>) => {
    setStoppingPid(row.pid);
    setError(null);
    try {
      const result = await stop(row, force);
      if (result.ok) {
        await onStopped(row);
      } else if (result.code === "still-running" && !force) {
        setPending({ row, force: true });
      } else {
        const key = ERROR_KEYS[result.code];
        setError(key ? t(key, { name: name(row) }) : t("stop.error.failed", { name: name(row) }));
      }
    } catch {
      setError(t("stop.error.failed", { name: name(row) }));
    } finally {
      setStoppingPid(null);
    }
  };

  const params = pending ? { name: name(pending.row), pid: pending.row.pid } : { name: "", pid: "" };
  return {
    request: (row) => {
      if (stoppingPid == null) setPending({ row, force: false });
    },
    stoppingPid,
    error,
    clearError: () => {
      setError(null);
    },
    dialog: (
      <ConfirmDialog
        open={pending !== null}
        title={t(pending?.force ? "stop.forceTitle" : "stop.title", params)}
        description={
          pending ? (pending.force ? t("stop.forceBody", params) : description(pending.row)) : ""
        }
        confirmLabel={t(pending?.force ? "stop.force" : "stop.action")}
        confirmVariant="destructive"
        defaultFocus="cancel"
        onCancel={() => {
          setPending(null);
        }}
        onConfirm={() => {
          const next = pending;
          setPending(null);
          if (next) void run(next);
        }}
      />
    ),
  };
}
