import { useEffect, useState, useSyncExternalStore } from "react";
import { Cpu, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  getEnvReport,
  runEnvReport,
  subscribeEnvReport,
  type EnvReportError,
} from "../env-report-store";
import { useLocale } from "../i18n/LocaleProvider";
import type { MessageKey } from "../i18n/messages/en";
import {
  formatBytesPerSec,
  formatMemoryPair,
  memoryPercent,
  type HostResourceSnapshot,
} from "../../shared/host-env.js";
import { Card } from "./Card";
import { CopyTextButton } from "./CopyTextButton";
import { MarkdownContent } from "./MarkdownContent";
import { ProcessesCard } from "./ProcessesCard";
import { SectionHeading } from "./SectionHeading";
import { StaggerStack } from "./StaggerStack";
import { WarmTypingDots } from "./WarmTypingDots";

const HOST_STATS_POLL_MS = 5_000;

const REPORT_ERROR_KEYS: Record<EnvReportError, MessageKey> = {
  unavailable: "system.error.unavailable",
  "no-claude": "system.analyze.error.noClaude",
  timeout: "system.analyze.error.timeout",
  "already-running": "system.analyze.error.alreadyRunning",
  failed: "system.analyze.error.failed",
};

function formatPercent(value: number | null, fallback: string): string {
  if (value == null || !Number.isFinite(value)) return fallback;
  return `${String(value)}%`;
}

function MeterBar({ percent }: { percent: number | null }) {
  const width = percent == null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sand-deep" aria-hidden>
      <div
        className="h-full rounded-full bg-accent motion-safe:transition-[width] motion-safe:duration-300"
        style={{ width: `${String(width)}%` }}
      />
    </div>
  );
}

function ResourceMeters({ stats }: { stats: HostResourceSnapshot | null }) {
  const { t } = useLocale();
  const dash = t("system.meter.unavailable");
  const cpu = stats?.cpu.usagePercent ?? null;
  const memPct = stats ? memoryPercent(stats.memory.usedBytes, stats.memory.totalBytes) : null;
  const gpuPct = stats?.gpu?.usagePercent ?? null;
  const gpuMem =
    stats?.gpu?.memoryUsedBytes != null && stats.gpu.memoryTotalBytes != null
      ? formatMemoryPair(stats.gpu.memoryUsedBytes, stats.gpu.memoryTotalBytes)
      : null;

  return (
    <div className="mb-4 grid grid-cols-2 gap-2 @lg:grid-cols-4">
      <div className="rounded-[22px] bg-sand px-3.5 py-3">
        <div className="text-[12px] font-medium text-text-secondary">{t("system.meter.cpu")}</div>
        <div className="mt-1 text-[18px] font-medium tabular-nums text-ink">
          {stats ? formatPercent(cpu, dash) : <WarmTypingDots className="px-1" />}
        </div>
        <MeterBar percent={cpu} />
      </div>
      <div className="rounded-[22px] bg-sand px-3.5 py-3">
        <div className="text-[12px] font-medium text-text-secondary">{t("system.meter.memory")}</div>
        <div className="mt-1 text-[18px] font-medium tabular-nums text-ink">
          {stats ? formatMemoryPair(stats.memory.usedBytes, stats.memory.totalBytes) : <WarmTypingDots className="px-1" />}
        </div>
        <MeterBar percent={memPct} />
      </div>
      <div className="rounded-[22px] bg-sand px-3.5 py-3">
        <div className="text-[12px] font-medium text-text-secondary">{t("system.meter.network")}</div>
        <div className="mt-1 flex flex-col gap-0.5 text-[13px] font-medium tabular-nums text-ink">
          {stats ? (
            <>
              <span>
                {t("system.meter.down")} {formatBytesPerSec(stats.network.rxBytesPerSec)}
              </span>
              <span>
                {t("system.meter.up")} {formatBytesPerSec(stats.network.txBytesPerSec)}
              </span>
            </>
          ) : (
            <WarmTypingDots className="px-1" />
          )}
        </div>
      </div>
      <div className="rounded-[22px] bg-sand px-3.5 py-3" title={stats?.gpu?.name ?? undefined}>
        <div className="text-[12px] font-medium text-text-secondary">{t("system.meter.gpu")}</div>
        <div className="mt-1 text-[18px] font-medium tabular-nums text-ink">
          {stats ? formatPercent(gpuPct, dash) : <WarmTypingDots className="px-1" />}
        </div>
        {gpuMem ? (
          <div className="mt-0.5 truncate text-[11px] tabular-nums text-text-secondary">{gpuMem}</div>
        ) : null}
        {stats && !stats.gpu ? (
          <div className="mt-0.5 text-[11px] text-text-secondary">{t("system.meter.gpuNone")}</div>
        ) : (
          <MeterBar percent={gpuPct} />
        )}
      </div>
    </div>
  );
}

export function SystemToolsTab({ active = true }: { active?: boolean }) {
  const { t, locale } = useLocale();
  const [stats, setStats] = useState<HostResourceSnapshot | null>(null);
  const [statsFailed, setStatsFailed] = useState(false);
  const { running: analyzing, report, error } = useSyncExternalStore(
    subscribeEnvReport,
    getEnvReport,
  );

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let inFlight = false;

    const tick = async () => {
      if (cancelled || inFlight || document.hidden || !window.api?.portsHostStats) return;
      inFlight = true;
      try {
        const result = await window.api.portsHostStats();
        if (cancelled) return;
        // Keep the last sample on screen, but say that it stopped updating.
        if (result.ok) setStats(result.stats);
        setStatsFailed(!result.ok);
      } catch {
        if (!cancelled) setStatsFailed(true);
      } finally {
        inFlight = false;
      }
    };

    void tick();
    const timer = window.setInterval(() => {
      void tick();
    }, HOST_STATS_POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active]);

  return (
    <>
      <SectionHeading icon={Cpu}>{t("tools.tab.system")}</SectionHeading>
      <StaggerStack>
      <p className="max-w-2xl text-[13px] leading-relaxed text-text-secondary">
        {t("system.subtitle")}
      </p>
      {stats ? (
        <p className="mb-3 max-w-2xl truncate text-[12px] leading-relaxed text-text-secondary">
          {stats.platform} {stats.release} ({stats.arch}) · {stats.cpu.model} × {stats.cpu.cores}
        </p>
      ) : null}
      {statsFailed ? (
        <p className="mb-3 text-[13px] leading-relaxed text-destructive" role="alert">
          {t("system.error.stats")}
        </p>
      ) : null}
      {stats || !statsFailed ? <ResourceMeters stats={stats} /> : null}

      <ProcessesCard active={active} />

      <Card>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={analyzing}
              className="h-10 px-4"
              onClick={() => void runEnvReport(locale)}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {analyzing ? t("system.analyze.working") : t("system.analyze")}
            </Button>
            {analyzing && <WarmTypingDots className="px-1" />}
          </div>
          <p className="max-w-2xl text-[12px] leading-relaxed text-text-secondary">
            {t("system.analyze.hint")}
          </p>
          {error && (
            <p className="text-[13px] leading-relaxed text-text-primary" role="alert">
              {t(REPORT_ERROR_KEYS[error])}
            </p>
          )}
        </div>
      </Card>

      {(report || analyzing) && (
        <Card>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12px] font-medium text-text-secondary">{t("system.analyze.report")}</p>
              <CopyTextButton value={report ?? ""} labelKey="system.analyze.copy" />
            </div>
            {analyzing && !report ? (
              <p className="flex items-center gap-2 text-[13px] text-text-secondary">
                <WarmTypingDots className="px-1" />
                {t("system.analyze.workingHint")}
              </p>
            ) : report ? (
              <MarkdownContent content={report} />
            ) : null}
          </div>
        </Card>
      )}
      </StaggerStack>
    </>
  );
}
