import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLocale } from "../i18n/LocaleProvider";
import type { MessageKey } from "../i18n/index.js";
import type { TaskDef } from "../types";
import type { PaneAgentStatus } from "../../shared/pane-agent-state.js";
import { isRemoteCwd } from "../../shared/git-change-review.js";
import {
  HANDOFF_DIFF_PATCH_LIMIT,
  composeDiffHandoff,
  composeTextHandoff,
  handoffAssistantAvailable,
  handoffDestinationBlocked,
  sharesTranscript,
  type HandoffDiffFile,
  type HandoffKind,
} from "../../shared/pane-handoff.js";
import { getCommandHistorySource } from "../terminal/command-history";
import { getTerminalPasteTarget } from "../terminal/terminal-session-actions";
import { formatPaneCwdShort } from "../utils/pane-cwd";
import { ToolLogo } from "./ToolLogo";

export interface HandoffPane {
  id: string;
  sessionId: string;
  tool: string;
  cwd: string;
  agentSessionId?: string;
  label: string;
  agentStatus?: PaneAgentStatus;
}

type Dest =
  | { kind: "pane"; paneId: string }
  | { kind: "task"; taskId: string | null };

type LoadFailure =
  | "remote"
  | "not-repo"
  | "git"
  | "empty"
  | "assistant"
  | "assistant-empty"
  | "command-empty";

type LoadState =
  | { status: "loading" }
  | { status: "error"; reason: LoadFailure }
  | { status: "ready"; text: string; pathsOnly: number; patchTruncated: boolean };

const FAILURE_KEY: Record<LoadFailure, MessageKey> = {
  remote: "pane.handoff.err.remote",
  "not-repo": "pane.handoff.err.notRepo",
  git: "pane.handoff.err.git",
  empty: "pane.handoff.empty.diff",
  assistant: "pane.handoff.err.assistant",
  "assistant-empty": "pane.handoff.empty.assistant",
  "command-empty": "pane.handoff.empty.command",
};

function diffFailure(code: string): LoadFailure {
  if (code === "remote" || code === "unsupported-cwd") return "remote";
  if (code === "not-repo") return "not-repo";
  return "git";
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      const item = items[i];
      if (item !== undefined) out[i] = await fn(item);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Send this pane's diff or last reply as a new prompt: paste into another open
 * pane, or drop it into a task draft. Does not resume the source transcript.
 */
export function PaneHandoffDialog({
  source,
  targets,
  canFillTask,
  onClose,
  onPasteToPane,
  onFillTask,
}: {
  source: HandoffPane | null;
  /** On-screen panes in this window, including the source. */
  targets: readonly HandoffPane[];
  canFillTask: boolean;
  onClose: () => void;
  onPasteToPane: (pane: HandoffPane, text: string) => void;
  onFillTask: (taskId: string | null, text: string) => void;
}) {
  const { t, locale } = useLocale();
  const [kind, setKind] = useState<HandoffKind>("diff");
  const [kindPaneId, setKindPaneId] = useState<string | null>(null);
  const [dest, setDest] = useState<Dest | null>(null);
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [tasks, setTasks] = useState<TaskDef[]>([]);

  const assistantOk = source ? handoffAssistantAvailable(source) : false;
  const commandOk = source
    ? Boolean(getCommandHistorySource(source.sessionId)?.lastOutputText()?.trim())
    : false;

  const destinations = useMemo(
    () =>
      source
        ? targets.filter(
            (pane) => pane.id !== source.id && !sharesTranscript(source.agentSessionId, pane.agentSessionId),
          )
        : [],
    [source, targets],
  );

  const destKey = destinations.map((pane) => `${pane.id}:${pane.agentStatus ?? ""}`).join("|");
  const taskKey = tasks.map((task) => task.id).join("|");

  if ((source?.id ?? null) !== kindPaneId) {
    setKindPaneId(source?.id ?? null);
    setKind("diff");
  }

  useEffect(() => {
    if (!source || !canFillTask) {
      setTasks([]);
      return;
    }
    let cancelled = false;
    void window.api
      .tasksList()
      .then((list) => {
        if (!cancelled) setTasks(list);
      })
      .catch(() => {
        if (!cancelled) setTasks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [source?.id, canFillTask]);

  useEffect(() => {
    if (!source) return;
    setDest((prev) => {
      if (prev?.kind === "pane" && destinations.some((pane) => pane.id === prev.paneId)) return prev;
      if (prev?.kind === "task" && canFillTask) {
        if (prev.taskId === null || tasks.some((task) => task.id === prev.taskId)) return prev;
      }
      const open = destinations.find((pane) => !handoffDestinationBlocked(pane.agentStatus));
      if (open) return { kind: "pane", paneId: open.id };
      if (canFillTask) return { kind: "task", taskId: null };
      return null;
    });
    // destKey / taskKey stand in for the lists (new arrays every render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.id, destKey, taskKey, canFillTask]);

  const sourceKey = source
    ? `${source.id}\0${source.sessionId}\0${source.cwd}\0${source.agentSessionId ?? ""}\0${source.tool}`
    : "";

  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    setLoad({ status: "loading" });
    void loadHandoff(source, kind, locale, t)
      .then((next) => {
        if (!cancelled) setLoad(next);
      })
      .catch(() => {
        if (!cancelled) {
          setLoad({ status: "error", reason: kind === "diff" ? "git" : "assistant" });
        }
      });
    return () => {
      cancelled = true;
    };
    // sourceKey covers the pane fields this read depends on. Agent status must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, kind, locale, t]);

  const selectedPane =
    dest?.kind === "pane" ? destinations.find((pane) => pane.id === dest.paneId) : undefined;
  const paneBlocked = selectedPane ? handoffDestinationBlocked(selectedPane.agentStatus) : false;
  const ready = load.status === "ready" && load.text.trim().length > 0;
  const unbracketed =
    dest?.kind === "pane" &&
    load.status === "ready" &&
    /[\r\n]/.test(load.text) &&
    !getTerminalPasteTarget(selectedPane?.sessionId ?? "")?.isBracketedPaste();
  const canSend = ready && dest !== null && !paneBlocked;

  const submit = () => {
    if (load.status !== "ready" || !dest || !canSend) return;
    if (dest.kind === "pane") {
      if (!selectedPane) return;
      onPasteToPane(selectedPane, load.text);
    } else {
      onFillTask(dest.taskId, load.text);
    }
    onClose();
  };

  return (
    <Dialog open={source !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[min(88vh,720px)] max-w-xl flex-col gap-3">
        <DialogHeader>
          <DialogTitle className="text-[15px]">{t("pane.handoff.title")}</DialogTitle>
          <DialogDescription className="text-[13px] leading-relaxed">
            {source ? `${source.label}. ${t("pane.handoff.desc")}` : t("pane.handoff.desc")}
          </DialogDescription>
        </DialogHeader>

        <fieldset className="min-w-0">
          <legend className="mb-1 text-[12px] text-chrome-text-muted">{t("pane.handoff.kind")}</legend>
          <div className="flex flex-col gap-0.5">
            <KindChoice
              name="handoff-kind"
              checked={kind === "diff"}
              onSelect={() => setKind("diff")}
              label={t("pane.handoff.kind.diff")}
            />
            <KindChoice
              name="handoff-kind"
              checked={kind === "assistant"}
              disabled={!assistantOk}
              title={assistantOk ? undefined : t("pane.handoff.kind.assistantUnavailable")}
              onSelect={() => setKind("assistant")}
              label={t("pane.handoff.kind.assistant")}
              hint={assistantOk ? undefined : t("pane.handoff.kind.assistantUnavailable")}
            />
            <KindChoice
              name="handoff-kind"
              checked={kind === "command"}
              disabled={!commandOk}
              title={commandOk ? undefined : t("pane.handoff.kind.commandUnavailable")}
              onSelect={() => setKind("command")}
              label={t("pane.handoff.kind.command")}
              hint={commandOk ? undefined : t("pane.handoff.kind.commandUnavailable")}
            />
          </div>
        </fieldset>

        <fieldset className="min-w-0">
          <legend className="mb-1 text-[12px] text-chrome-text-muted">{t("pane.handoff.dest")}</legend>
          <div className="max-h-40 overflow-auto overscroll-contain rounded-lg border border-chrome-border-subtle">
            {destinations.length === 0 && (
              <p className="px-2 py-2 text-[12px] text-chrome-text-dim">{t("pane.handoff.dest.none")}</p>
            )}
            {destinations.map((pane) => {
              const blocked = handoffDestinationBlocked(pane.agentStatus);
              const checked = dest?.kind === "pane" && dest.paneId === pane.id;
              return (
                <label
                  key={pane.id}
                  className={`flex min-h-9 cursor-pointer items-center gap-2 px-2 py-1 ${
                    blocked ? "cursor-default opacity-60" : "hover:bg-chrome-hover-strong"
                  }`}
                >
                  <input
                    type="radio"
                    name="handoff-dest"
                    className="focus-visible:ring-2 focus-visible:ring-chrome-ui-accent"
                    checked={checked}
                    disabled={blocked}
                    onChange={() => setDest({ kind: "pane", paneId: pane.id })}
                  />
                  <ToolLogo tool={pane.tool} size={14} />
                  <span className="min-w-0 flex-1 truncate text-[12px] text-chrome-text">{pane.label}</span>
                  <span className="max-w-[40%] truncate text-[11px] text-chrome-text-dim">
                    {blocked ? t("pane.handoff.dest.running") : formatPaneCwdShort(pane.cwd)}
                  </span>
                </label>
              );
            })}
            {canFillTask && (
              <>
                {tasks.length === 0 && (
                  <p className="border-t border-chrome-border-subtle px-2 py-1.5 text-[11px] text-chrome-text-dim">
                    {t("pane.handoff.task.none")}
                  </p>
                )}
                <TaskChoice
                  checked={dest?.kind === "task" && dest.taskId === null}
                  label={t("pane.handoff.task.new")}
                  onSelect={() => setDest({ kind: "task", taskId: null })}
                />
                {tasks.map((task) => (
                  <TaskChoice
                    key={task.id}
                    checked={dest?.kind === "task" && dest.taskId === task.id}
                    label={task.name}
                    onSelect={() => setDest({ kind: "task", taskId: task.id })}
                  />
                ))}
              </>
            )}
          </div>
        </fieldset>

        <div className="flex min-h-0 flex-1 flex-col">
          <p className="mb-1 text-[12px] text-chrome-text-muted">{t("pane.handoff.preview")}</p>
          {load.status === "loading" ? (
            <p className="text-[12px] text-chrome-text-dim">{t("pane.handoff.loading")}</p>
          ) : load.status === "error" ? (
            <p className="text-[12px] leading-relaxed text-chrome-text">{t(FAILURE_KEY[load.reason])}</p>
          ) : (
            <>
              {(load.pathsOnly > 0 || load.patchTruncated) && (
                <p className="mb-1 text-[11px] leading-snug text-chrome-text-muted">
                  {load.pathsOnly > 0 && t("pane.handoff.pathsOnly", { count: load.pathsOnly })}
                  {load.pathsOnly > 0 && load.patchTruncated ? " " : ""}
                  {load.patchTruncated && t("pane.handoff.patchTruncated")}
                </p>
              )}
              <pre className="max-h-48 min-h-16 overflow-auto overscroll-contain whitespace-pre-wrap break-all rounded-lg border border-chrome-border-subtle bg-chrome-surface p-3 font-mono text-[11px] leading-snug text-chrome-text">
                {load.text}
              </pre>
            </>
          )}
        </div>

        {unbracketed && (
          <p className="text-[12px] leading-snug text-chrome-text-muted">
            {t("terminal.pasteConfirm.unbracketedWarning")}
          </p>
        )}

        <DialogFooter className="sm:items-center sm:justify-between">
          <p className="text-[11px] text-chrome-text-dim">
            {dest?.kind === "task" ? t("pane.handoff.fillHint") : t("pane.handoff.pasteHint")}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {t("profile.dialog.cancel")}
            </Button>
            <Button type="button" variant="chromeSolid" size="sm" disabled={!canSend} onClick={submit}>
              {dest?.kind === "task" ? t("pane.handoff.fill") : t("pane.handoff.paste")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function KindChoice({
  name,
  checked,
  disabled,
  title,
  label,
  hint,
  onSelect,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  title?: string;
  label: string;
  hint?: string;
  onSelect: () => void;
}) {
  return (
    <label
      title={title}
      className={`flex min-h-9 items-center gap-2 rounded-md px-1 ${
        disabled ? "cursor-default opacity-60" : "cursor-pointer hover:bg-chrome-hover-strong"
      }`}
    >
      <input
        type="radio"
        name={name}
        className="focus-visible:ring-2 focus-visible:ring-chrome-ui-accent"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
      />
      <span className="text-[12px] text-chrome-text">{label}</span>
      {hint && <span className="min-w-0 truncate text-[11px] text-chrome-text-dim">{hint}</span>}
    </label>
  );
}

function TaskChoice({
  checked,
  label,
  onSelect,
}: {
  checked: boolean;
  label: string;
  onSelect: () => void;
}) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-2 border-t border-chrome-border-subtle px-2 py-1 hover:bg-chrome-hover-strong">
      <input
        type="radio"
        name="handoff-dest"
        className="focus-visible:ring-2 focus-visible:ring-chrome-ui-accent"
        checked={checked}
        onChange={onSelect}
      />
      <span className="min-w-0 flex-1 truncate text-[12px] text-chrome-text">{label}</span>
    </label>
  );
}

async function loadHandoff(
  source: HandoffPane,
  kind: HandoffKind,
  locale: string,
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
): Promise<LoadState> {
  if (kind === "command") {
    const text = getCommandHistorySource(source.sessionId)?.lastOutputText() ?? "";
    if (!text.trim()) return { status: "error", reason: "command-empty" };
    const composed = composeTextHandoff({
      intro: t("pane.handoff.intro.command"),
      body: text,
      truncatedNote: t("pane.handoff.intro.truncated"),
    });
    return { status: "ready", text: composed.text, pathsOnly: 0, patchTruncated: false };
  }

  if (kind === "assistant") {
    if (!handoffAssistantAvailable(source) || !source.agentSessionId) {
      return { status: "error", reason: "assistant" };
    }
    const res = await window.api.conversationsLastAssistant("claude", source.agentSessionId);
    if (!res.success || !res.message) return { status: "error", reason: "assistant" };
    if (!res.message.text.trim()) return { status: "error", reason: "assistant-empty" };
    const composed = composeTextHandoff({
      intro: t("pane.handoff.intro.assistant"),
      body: res.message.text,
      truncatedNote: t("pane.handoff.intro.truncated"),
    });
    return { status: "ready", text: composed.text, pathsOnly: 0, patchTruncated: false };
  }

  if (isRemoteCwd(source.cwd)) return { status: "error", reason: "remote" };
  const list = await window.api.gitChangeReviewList({ sessionId: source.sessionId, cwd: source.cwd });
  if (!list.ok) return { status: "error", reason: diffFailure(list.code) };
  if (list.files.length === 0) return { status: "error", reason: "empty" };

  const fetchPaths = new Set(
    list.files
      .filter((file) => !file.gitlink)
      .slice(0, HANDOFF_DIFF_PATCH_LIMIT)
      .map((file) => file.path),
  );
  const fetched = await mapLimit(
    list.files.filter((file) => fetchPaths.has(file.path)),
    4,
    async (file) => {
      try {
        const diff = await window.api.gitChangeReviewDiff({
          sessionId: source.sessionId,
          cwd: source.cwd,
          path: file.path,
          snapshot: list.snapshot,
        });
        if (!diff.ok) return { path: file.path, patch: null as string | null, truncated: false };
        return { path: file.path, patch: diff.diff, truncated: diff.truncated };
      } catch {
        return { path: file.path, patch: null as string | null, truncated: false };
      }
    },
  );
  const byPath = new Map(fetched.map((file) => [file.path, file]));
  const files: HandoffDiffFile[] = list.files.map((file) => {
    const got = byPath.get(file.path);
    return {
      path: file.path,
      status: file.status,
      patch: got?.patch ?? null,
      patchTruncated: got?.truncated ?? false,
    };
  });
  const when = new Date(list.baseline.at).toLocaleString(locale === "zh" ? "zh-TW" : "en", {
    hour12: false,
  });
  const head = list.baseline.head?.slice(0, 7);
  const place = head
    ? t("pane.handoff.baselineWithHead", { when, head })
    : t("pane.handoff.baseline", { when });
  const composed = composeDiffHandoff({
    intro: t("pane.handoff.intro.diff"),
    place: `${place}\n${list.baseline.toplevel}`,
    truncatedLabel: t("pane.handoff.file.truncated"),
    pathsOnlyIntro: t("pane.handoff.pathsOnlyIntro"),
    files,
  });
  return {
    status: "ready",
    text: composed.text,
    pathsOnly: composed.pathsOnly.length,
    patchTruncated: composed.patchTruncated,
  };
}
