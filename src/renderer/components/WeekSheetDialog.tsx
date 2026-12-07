import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { MessageKey, TranslateParams } from "../i18n";
import { useLocale } from "../i18n/LocaleProvider";
import {
  formatWeekCost,
  formatWeekStamp,
  formatWeekTokens,
  weekSheetCsv,
  weekSheetMarkdown,
  weekToolLabel,
  type WeekSheet,
  type WeekSheetLabels,
} from "../../shared/week-sheet.js";

function labelsFor(
  sheet: WeekSheet,
  t: (key: MessageKey, params?: TranslateParams) => string,
): WeekSheetLabels {
  const estimated = formatWeekCost(sheet.estimatedCostUsd, sheet.estimatePartial);
  const supplier =
    sheet.supplierCostUsd == null ? null : formatWeekCost(sheet.supplierCostUsd, false);
  const gap =
    sheet.supplierCostUsd == null
      ? ""
      : formatWeekCost(sheet.supplierCostUsd - sheet.estimatedCostUsd, false);
  return {
    byFolder: t("weekSheet.byFolder"),
    repo: t("weekSheet.repo"),
    what: t("weekSheet.what"),
    tool: t("weekSheet.tool"),
    when: t("weekSheet.when"),
    tokens: t("weekSheet.tokens"),
    cost: t("weekSheet.cost"),
    empty: t("weekSheet.empty"),
    estimated: t("weekSheet.estimated", {
      amount: estimated,
      priced: sheet.pricedCount,
      unpriced: sheet.unpricedCount,
    }),
    partial: t("weekSheet.partial"),
    supplier: supplier ? t("weekSheet.supplier", { amount: supplier }) : t("weekSheet.supplierMissing"),
    supplierMissing: t("weekSheet.supplierMissing"),
    gap: t("weekSheet.gap", { amount: gap }),
    unplaced: t("weekSheet.unplaced", { count: sheet.unplacedCount }),
    home: t("weekSheet.home"),
    truncated: t("weekSheet.truncated"),
  };
}

/**
 * The week a profile group would open on Friday: repository, what ran, local cost.
 * Chrome density — this sits next to the profile switcher, not in a chat surface.
 */
export function WeekSheetDialog({
  groupId,
  onClose,
}: {
  groupId: string | null;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [sheet, setSheet] = useState<WeekSheet | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!groupId) {
      setSheet(null);
      setFailed(false);
      setNotice(null);
      return;
    }
    let stale = false;
    setLoading(true);
    setFailed(false);
    setSheet(null);
    setNotice(null);
    void window.api
      .weekSheetGet(groupId)
      .then((result) => {
        if (stale) return;
        if (result.success) setSheet(result.sheet);
        else setFailed(true);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [groupId]);

  const copy = async (text: string) => {
    try {
      const ok = await window.api.clipboardWriteText(text);
      setNotice(ok ? t("weekSheet.copied") : t("weekSheet.copyFailed"));
    } catch {
      setNotice(t("weekSheet.copyFailed"));
    }
  };

  const labels = sheet ? labelsFor(sheet, t) : null;

  return (
    <Dialog open={groupId !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[min(85vh,760px)] max-w-4xl flex-col gap-3 sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="text-[15px]">
            {sheet ? t("weekSheet.title", { name: sheet.groupName }) : t("weekSheet.open")}
          </DialogTitle>
          <DialogDescription className="text-[12px]">
            {sheet
              ? t("weekSheet.desc", { start: sheet.weekStart, end: sheet.weekEnd })
              : t("weekSheet.byFolder")}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <p className="flex items-center justify-center gap-2 py-10 text-[12px] text-chrome-text-dim">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            {t("weekSheet.loading")}
          </p>
        ) : failed || !sheet || !labels ? (
          <p className="py-10 text-center text-[12px] text-chrome-text-dim">{t("weekSheet.failed")}</p>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-chrome-border-subtle">
              {sheet.rows.length === 0 ? (
                <p className="px-3 py-8 text-center text-[12px] text-chrome-text-muted">{t("weekSheet.empty")}</p>
              ) : (
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead className="sticky top-0 bg-chrome-surface text-[11px] text-chrome-text-muted">
                    <tr>
                      <th className="px-3 py-1.5 font-medium">{t("weekSheet.repo")}</th>
                      <th className="px-3 py-1.5 font-medium">{t("weekSheet.what")}</th>
                      <th className="px-3 py-1.5 font-medium">{t("weekSheet.tool")}</th>
                      <th className="px-3 py-1.5 font-medium">{t("weekSheet.when")}</th>
                      <th className="px-3 py-1.5 text-right font-medium">{t("weekSheet.tokens")}</th>
                      <th className="px-3 py-1.5 text-right font-medium">{t("weekSheet.cost")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.rows.map((row) => (
                      <tr
                        key={`${row.provider}:${row.sessionId}`}
                        className="border-t border-chrome-border-subtle"
                      >
                        <td className="max-w-[140px] truncate px-3 py-1.5 text-chrome-text" title={row.cwd}>
                          {row.repo}
                        </td>
                        <td className="max-w-[280px] truncate px-3 py-1.5 text-chrome-text" title={row.what}>
                          {row.what || t("conversations.untitled")}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-chrome-text-muted">
                          {weekToolLabel(row.tool)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-chrome-text-muted">
                          {formatWeekStamp(row.updatedAt)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-chrome-text">
                          {formatWeekTokens(row.totalTokens)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-chrome-text">
                          {formatWeekCost(row.costUsd, row.costPartial)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="flex flex-col gap-1 text-[12px] text-chrome-text-secondary">
              <p>{labels.estimated}</p>
              <p>{labels.supplier}</p>
              {sheet.supplierCostUsd != null && <p>{labels.gap}</p>}
              {sheet.estimatePartial && <p>{labels.partial}</p>}
              {sheet.unplacedCount > 0 && <p>{labels.unplaced}</p>}
              {sheet.homeFolderUsed && <p>{labels.home}</p>}
              {sheet.truncated && <p>{labels.truncated}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="chromeSolid"
                size="sm"
                className="text-[12px]"
                onClick={() => void copy(weekSheetMarkdown(sheet, labels))}
              >
                {t("weekSheet.copyMarkdown")}
              </Button>
              <Button
                type="button"
                variant="chromeOutline"
                size="sm"
                className="text-[12px]"
                onClick={() => void copy(weekSheetCsv(sheet, labels))}
              >
                {t("weekSheet.copyCsv")}
              </Button>
              {notice && <span className="text-[12px] text-chrome-text-muted">{notice}</span>}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
