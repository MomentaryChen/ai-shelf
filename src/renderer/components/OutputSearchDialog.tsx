import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLocale } from "../i18n/LocaleProvider";
import {
  OUTPUT_SEARCH_MATCH_CAP,
  isValidSearchRegex,
  type PtySessionSearchResult,
} from "../../shared/pty-output-search";
import {
  outputSearchRows,
  type OutputSearchRow,
  type OutputSearchTarget,
} from "../terminal/output-search-catalog";
import { scheduleOutputJump } from "../terminal/output-search-jump";

interface Props {
  open: boolean;
  onClose: () => void;
  panes: OutputSearchTarget[];
  /** Switch to the profile and focus the pane. The dialog scrolls the match after this resolves. */
  onOpenRow: (row: OutputSearchRow) => Promise<void>;
}

const SEARCH_DEBOUNCE_MS = 180;

function profileCaption(row: OutputSearchRow, showGroup: boolean): string {
  if (showGroup && row.groupName) return `${row.groupName} · ${row.profileName}`;
  return row.profileName;
}

/**
 * Search the output records of open terminals across every profile.
 * A row shows the profile and the pane; choosing it opens that pane.
 */
export function OutputSearchDialog({ open, onClose, panes, onOpenRow }: Props) {
  const { t } = useLocale();
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [rows, setRows] = useState<OutputSearchRow[]>([]);
  const [capped, setCapped] = useState(false);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const panesRef = useRef(panes);
  panesRef.current = panes;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setRows([]);
    setCapped(false);
    setSearching(false);
    setFailed(false);
    setSelected(0);
  }, [open]);

  const invalidRegex = regex && query.length > 0 && !isValidSearchRegex(query);
  const profileCount = useMemo(() => new Set(panes.map((p) => p.profileId)).size, [panes]);
  const showGroup = useMemo(
    () => new Set(panes.map((p) => p.groupName).filter(Boolean)).size > 1,
    [panes],
  );

  useEffect(() => {
    if (!open) return;
    if (!query || invalidRegex) {
      setRows([]);
      setCapped(false);
      setSearching(false);
      setFailed(false);
      return;
    }
    const sessionIds = panesRef.current.map((p) => p.sessionId);
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void window.api
        .ptySearchOutputs(sessionIds, query, {
          caseSensitive,
          wholeWord,
          regex,
          maxMatches: OUTPUT_SEARCH_MATCH_CAP,
          contextChars: 48,
        })
        .then((result: PtySessionSearchResult) => {
          if (cancelled) return;
          setRows(outputSearchRows(panesRef.current, result.hits));
          setCapped(result.capped);
          setFailed(false);
          setSelected(0);
        })
        .catch(() => {
          if (cancelled) return;
          setRows([]);
          setCapped(false);
          setFailed(true);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, caseSensitive, wholeWord, regex, invalidRegex, panes]);

  useEffect(() => {
    setSelected((i) => Math.min(i, Math.max(0, rows.length - 1)));
  }, [rows.length]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row-index="${selected}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const jump = (row: OutputSearchRow) => {
    onClose();
    void onOpenRow(row).then(() => {
      scheduleOutputJump(row.sessionId, {
        line: row.line,
        col: row.col,
        size: row.size,
        lineText: row.lineText,
        lineCount: row.lineCount,
      });
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "BUTTON" && e.key === "Enter") return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => Math.min(rows.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      const row = rows[selected];
      if (!row) return;
      e.preventDefault();
      jump(row);
    }
  };

  let status = "";
  if (invalidRegex) status = t("find.invalidRegex");
  else if (failed) status = t("outputSearch.failed");
  else if (searching && query) status = t("outputSearch.searching");
  else if (query && rows.length > 0) {
    status = t("outputSearch.count", { count: rows.length });
    if (capped) status = `${status} · ${t("outputSearch.capped", { count: rows.length })}`;
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="flex max-h-[min(80vh,640px)] max-w-2xl flex-col gap-2"
        onKeyDown={onKeyDown}
      >
        <DialogHeader>
          <DialogTitle className="text-[15px]">{t("outputSearch.title")}</DialogTitle>
          <DialogDescription className="text-[12px]">{t("outputSearch.desc")}</DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2">
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("outputSearch.placeholder")}
            aria-label={t("outputSearch.title")}
            className="h-8 flex-1 border-chrome-border-subtle bg-chrome-surface font-mono text-[12px]"
          />
          <Label
            className="flex cursor-pointer select-none items-center gap-1 text-[11px] font-normal text-chrome-text-muted"
            title={t("find.caseSensitive")}
          >
            <Checkbox
              checked={caseSensitive}
              onCheckedChange={(v) => setCaseSensitive(v === true)}
            />
            Aa
          </Label>
          <Label
            className="flex cursor-pointer select-none items-center gap-1 text-[11px] font-normal text-chrome-text-muted"
            title={t("find.wholeWord")}
          >
            <Checkbox checked={wholeWord} onCheckedChange={(v) => setWholeWord(v === true)} />
            Ab
          </Label>
          <Label
            className="flex cursor-pointer select-none items-center gap-1 text-[11px] font-normal text-chrome-text-muted"
            title={t("find.regex")}
          >
            <Checkbox checked={regex} onCheckedChange={(v) => setRegex(v === true)} />
            .*
          </Label>
        </div>

        {status ? (
          <p className="text-[11px] tabular-nums text-chrome-text-muted">{status}</p>
        ) : null}

        <div
          ref={listRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-lg border border-chrome-border-subtle"
        >
          {rows.length === 0 ? (
            <p className="px-4 py-8 text-center text-[12px] text-chrome-text-dim">
              {panes.length === 0
                ? t("outputSearch.empty")
                : !query
                  ? t("outputSearch.hint", { panes: panes.length, profiles: profileCount })
                  : searching
                    ? t("outputSearch.searching")
                    : invalidRegex
                      ? t("find.invalidRegex")
                      : failed
                        ? t("outputSearch.failed")
                        : t("outputSearch.noMatch")}
            </p>
          ) : (
            rows.map((row, i) => {
              const caption = profileCaption(row, showGroup);
              return (
                <button
                  key={row.key}
                  type="button"
                  data-row-index={i}
                  onMouseEnter={() => setSelected(i)}
                  onClick={() => jump(row)}
                  className={`flex w-full cursor-pointer flex-col gap-0.5 border-b border-chrome-border-subtle px-3 py-1.5 text-left last:border-b-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-chrome-ui-accent ${
                    i === selected ? "bg-chrome-hover" : ""
                  }`}
                >
                  <span className="flex min-w-0 items-baseline gap-2 text-[11px]">
                    <span className="truncate text-chrome-text" title={caption}>
                      {caption}
                    </span>
                    <span className="shrink-0 text-chrome-text-secondary">{row.paneLabel}</span>
                  </span>
                  <span className="truncate font-mono text-[12px] text-chrome-text" title={row.lineText}>
                    <span className="text-chrome-text-muted">{row.before}</span>
                    <mark className="bg-chrome-ui-accent/25 text-chrome-text">{row.matchText}</mark>
                    <span className="text-chrome-text-muted">{row.after}</span>
                  </span>
                </button>
              );
            })
          )}
        </div>

        <p className="text-[11px] text-chrome-text-dim">{t("outputSearch.footer")}</p>
      </DialogContent>
    </Dialog>
  );
}
