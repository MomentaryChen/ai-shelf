import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatBytes } from "../../shared/host-env.js";
import {
  groupProcesses,
  type HostProcessRow,
  type ProcessSort,
} from "../../shared/host-processes.js";
import { useLocale } from "../i18n/LocaleProvider";
import { Card } from "./Card";
import { useProcessStop } from "./useProcessStop";

const TOP_COUNT = 10;
const SEARCH_LIMIT = 50;

const headClass = "normal-case tracking-normal text-[12px] font-medium text-text-secondary";

function formatCpu(value: number | null): string {
  return value == null ? "—" : `${value.toFixed(1)}%`;
}

/** What is using the machine. Loaded on open and on request: listing processes is not free. */
export function ProcessesCard({ active }: { active: boolean }) {
  const { t } = useLocale();
  const [processes, setProcesses] = useState<HostProcessRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sort, setSort] = useState<ProcessSort>("memory");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!window.api?.hostProcesses) {
      setError(t("system.error.unavailable"));
      return;
    }
    setLoading(true);
    try {
      const result = await window.api.hostProcesses();
      if (result.ok) setProcesses(result.processes);
      setError(result.ok ? null : t("system.proc.error"));
    } catch {
      setError(t("system.proc.error"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const stopper = useProcessStop<HostProcessRow>({
    name: (row) => row.name,
    description: (row) => t("system.proc.stopBody", { name: row.name, pid: row.pid }),
    stop: (row, force) =>
      window.api.hostProcessKill(
        { pid: row.pid, name: row.name, startedAt: row.startedAt ?? "" },
        force,
      ),
    onStopped: async (row) => {
      setNotice(t("system.proc.stopped", { name: row.name, pid: row.pid }));
      await load();
    },
  });

  const groups = useMemo(() => groupProcesses(processes ?? [], sort), [processes, sort]);
  const q = query.trim().toLowerCase();
  const visible = q
    ? groups
        .filter(
          (group) =>
            group.name.toLowerCase().includes(q) ||
            group.processes.some((row) => String(row.pid) === q),
        )
        .slice(0, SEARCH_LIMIT)
    : groups.slice(0, TOP_COUNT);

  const stopButton = (row: HostProcessRow) =>
    row.canKill ? (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={stopper.stoppingPid != null}
        className="h-8 px-2 text-[12px] text-destructive hover:bg-destructive/10 hover:text-destructive"
        onClick={() => {
          setNotice(null);
          stopper.request(row);
        }}
      >
        <X className="h-3.5 w-3.5" />
        {stopper.stoppingPid === row.pid ? t("stop.working") : t("stop.action")}
      </Button>
    ) : (
      <span className="px-2 text-[12px] text-text-tertiary" title={t("stop.protectedHint")}>
        {t("stop.protected")}
      </span>
    );

  return (
    <Card>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-[14px] font-medium text-text-primary">
            {t("system.proc.title")}
          </h3>
          <Input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            spellCheck={false}
            aria-label={t("system.proc.search")}
            placeholder={t("system.proc.search")}
            className="h-9 w-48 border-border bg-bg-primary text-[13px] text-text-primary placeholder:text-text-tertiary"
          />
          <ToggleGroup
            type="single"
            value={sort}
            onValueChange={(next) => {
              if (next === "memory" || next === "cpu") setSort(next);
            }}
            className="gap-1.5"
            aria-label={t("system.proc.sort")}
          >
            <ToggleGroupItem value="memory" size="sm">
              {t("system.meter.memory")}
            </ToggleGroupItem>
            <ToggleGroupItem value="cpu" size="sm">
              {t("system.meter.cpu")}
            </ToggleGroupItem>
          </ToggleGroup>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loading}
            className="h-9 px-3"
            title={t("ports.refresh")}
            aria-label={t("ports.refresh")}
            onClick={() => {
              setNotice(null);
              stopper.clearError();
              void load();
            }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "motion-safe:animate-spin" : ""}`} />
          </Button>
        </div>

        {(stopper.error ?? error) && (
          <p className="text-[13px] leading-relaxed text-destructive" role="alert">
            {stopper.error ?? error}
          </p>
        )}
        {notice && (
          <p className="text-[13px] leading-relaxed text-text-primary" role="status">
            {notice}
          </p>
        )}
        {!processes && !error && (
          <p className="text-[13px] text-text-secondary">{t("system.proc.loading")}</p>
        )}
        {processes && visible.length === 0 && (
          <p className="text-[13px] text-text-secondary">{t("system.proc.empty")}</p>
        )}

        {visible.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={headClass}>{t("ports.col.process")}</TableHead>
                <TableHead className={`${headClass} text-right`}>
                  {t("system.meter.memory")}
                </TableHead>
                <TableHead className={`${headClass} text-right`}>{t("system.meter.cpu")}</TableHead>
                <TableHead className={`${headClass} text-right`}>{t("ports.col.action")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((group) => {
                const only = group.processes.length === 1 ? group.processes[0] : undefined;
                const open = expanded === group.name && !only;
                return (
                  <Fragment key={group.name}>
                    <TableRow>
                      <TableCell className="max-w-[18rem] text-text-primary">
                        {only ? (
                          <span className="flex items-baseline gap-2 pl-5">
                            <span className="truncate font-medium">{group.name}</span>
                            <span className="shrink-0 text-[11px] text-text-tertiary">
                              pid {only.pid}
                            </span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            aria-expanded={open}
                            className="flex w-full cursor-pointer items-center gap-1.5 text-left"
                            onClick={() => {
                              setExpanded(open ? null : group.name);
                            }}
                          >
                            <ChevronRight
                              aria-hidden
                              className={`h-3.5 w-3.5 shrink-0 text-text-tertiary transition-transform ${open ? "rotate-90" : ""}`}
                            />
                            <span className="truncate font-medium">{group.name}</span>
                            <span className="shrink-0 text-[11px] text-text-tertiary">
                              × {group.processes.length}
                            </span>
                          </button>
                        )}
                        {group.name.toLowerCase().startsWith("vmmem") && (
                          <span className="block pl-5 text-[11px] text-text-tertiary">
                            {t("system.proc.wslHint")}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-text-primary">
                        {formatBytes(group.memoryBytes)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-text-primary">
                        {formatCpu(group.cpuPercent)}
                      </TableCell>
                      <TableCell className="text-right last:border-b">{only ? stopButton(only) : null}</TableCell>
                    </TableRow>
                    {open &&
                      group.processes.map((row) => (
                        <TableRow key={row.pid} className="bg-bg-secondary/40">
                          <TableCell className="pl-8 text-[12px] text-text-secondary">
                            pid {row.pid}
                          </TableCell>
                          <TableCell className="text-right text-[12px] tabular-nums text-text-secondary">
                            {formatBytes(row.memoryBytes)}
                          </TableCell>
                          <TableCell className="text-right text-[12px] tabular-nums text-text-secondary">
                            {formatCpu(row.cpuPercent)}
                          </TableCell>
                          <TableCell className="text-right last:border-b">{stopButton(row)}</TableCell>
                        </TableRow>
                      ))}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>
      {stopper.dialog}
    </Card>
  );
}
