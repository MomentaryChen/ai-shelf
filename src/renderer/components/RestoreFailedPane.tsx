import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocale } from "../i18n/LocaleProvider";
import type { PaneInfo } from "../terminal/split-tree";
import { paneToolLabel } from "../utils/pane-label";

/** Shown in place of the terminal of a saved pane that could not be started again. */
export function RestoreFailedPane({
  pane,
  onRetry,
  onClose,
}: {
  pane: PaneInfo;
  onRetry: () => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <div
      role="alert"
      className="absolute inset-0 flex flex-col items-center justify-center gap-2 overflow-auto px-4 py-3 text-center text-[12px] text-chrome-text-muted"
    >
      <TriangleAlert aria-hidden className="h-5 w-5 shrink-0 text-fail" />
      <p className="font-medium text-chrome-text">
        {t("pane.restoreFailed.title", { tool: paneToolLabel(pane.tool) })}
      </p>
      {pane.cwd && <p className="max-w-full break-all">{pane.cwd}</p>}
      <p className="max-w-sm">{t("pane.restoreFailed.desc")}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="chromeSolid" size="sm" onClick={onRetry}>
          {t("pane.restoreFailed.retry")}
        </Button>
        <Button variant="chromeOutline" size="sm" onClick={onClose}>
          {t("pane.restoreFailed.close")}
        </Button>
      </div>
    </div>
  );
}
