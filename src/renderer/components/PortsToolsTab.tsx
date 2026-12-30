import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ExternalLink, Network, RefreshCw, Unplug } from "lucide-react";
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
import { useLocale } from "../i18n/LocaleProvider";
import {
  groupListeners,
  isLikelyDevServer,
  listenerUrl,
  parsePortQuery,
  searchListeners,
  type PortListenerGroup,
  type PortListenerRow,
  type WslPortScan,
} from "../../shared/port-listeners.js";
import { normalizeProcessName } from "../../shared/process-guard.js";
import { Card } from "./Card";
import { CopyTextButton } from "./CopyTextButton";
import { SectionHeading } from "./SectionHeading";
import { StaggerStack } from "./StaggerStack";
import { useProcessStop } from "./useProcessStop";

const PORTS_POLL_MS = 5_000;
/** Time for the OS to release the socket, and for a watcher to respawn its server. */
const RECHECK_DELAY_MS = 800;

type View = "dev" | "all";

const headClass = "normal-case tracking-normal text-[12px] font-medium text-text-secondary";

function formatAddress(address: string, port: number): string {
  return address.includes(":") ? `[${address}]:${String(port)}` : `${address}:${String(port)}`;
}

function isLoopback(address: string): boolean {
  return address === "::1" || address.replace(/^::ffff:/u, "").startsWith("127.");
}

export function PortsToolsTab({ active = true }: { active?: boolean }) {
  const { t } = useLocale();
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("dev");
  const [listeners, setListeners] = useState<PortListenerRow[] | null>(null);
  const [wslScans, setWslScans] = useState<WslPortScan[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  /** Resolves to the new rows, or null when the list failed or a newer request replaced it. */
  const load = useCallback(
    async (fresh: boolean): Promise<PortListenerRow[] | null> => {
      if (!window.api?.portsList) {
        setError(t("ports.error.unavailable"));
        return null;
      }
      const id = ++requestIdRef.current;
      if (fresh) setRefreshing(true);
      try {
        const result = await window.api.portsList(fresh);
        if (id !== requestIdRef.current) return null;
        if (!result.ok) {
          setError(t("ports.error.listFailed"));
          return null;
        }
        setListeners(result.listeners);
        setWslScans(result.wslDistros ?? []);
        setError(null);
        return result.listeners;
      } catch {
        if (id === requestIdRef.current) setError(t("ports.error.listFailed"));
        return null;
      } finally {
        if (id === requestIdRef.current) setRefreshing(false);
      }
    },
    [t],
  );

  const busyRef = useRef(false);
  useEffect(() => {
    if (!active) return;
    const poll = async () => {
      if (busyRef.current || document.hidden) return;
      busyRef.current = true;
      try {
        await load(false);
      } finally {
        busyRef.current = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), PORTS_POLL_MS);
    const onVisibility = () => void poll();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, load]);

  const refresh = async (): Promise<PortListenerRow[] | null> => {
    // Hold off the poll: a newer request would discard this one's answer.
    busyRef.current = true;
    try {
      return await load(true);
    } finally {
      busyRef.current = false;
    }
  };

  const stopper = useProcessStop<PortListenerGroup>({
    name: (row) => row.processName,
    description: (row) =>
      t(row.wslDistro ? "ports.stopBody.wsl" : "ports.stopBody", {
        name: row.processName,
        pid: row.pid,
        port: row.port,
        distro: row.wslDistro ?? "",
      }),
    stop: (row, force) =>
      window.api.portsKill({
        pid: row.pid,
        port: row.port,
        protocol: row.protocol,
        processName: row.processName,
        force,
        ...(row.wslDistro ? { wslDistro: row.wslDistro } : {}),
      }),
    onStopped: async (row) => {
      await new Promise((resolve) => window.setTimeout(resolve, RECHECK_DELAY_MS));
      const rows = await refresh();
      if (!rows) return;
      const holder = rows.find(
        (other) =>
          other.port === row.port &&
          other.protocol === row.protocol &&
          normalizeProcessName(other.processName) !== "wslrelay",
      );
      setNotice(
        holder
          ? t("ports.notice.held", { port: row.port, name: holder.processName, pid: holder.pid })
          : t("ports.notice.freed", { port: row.port, name: row.processName }),
      );
    },
  });

  const groups = useMemo(() => groupListeners(listeners ?? []), [listeners]);
  const parsedQuery = parsePortQuery(query);
  const queriedPort = parsedQuery.ok ? parsedQuery.port : null;
  const searching = query.trim() !== "";
  const devCount = useMemo(() => groups.filter(isLikelyDevServer).length, [groups]);
  const tcpCount = useMemo(() => groups.filter((row) => row.protocol === "tcp").length, [groups]);
  const visible = useMemo(() => {
    if (searching) {
      // UDP is noise in the full list, but matters when asking about one port.
      return searchListeners(groups, query).filter(
        (row) => row.protocol === "tcp" || row.port === queriedPort,
      );
    }
    return groups.filter((row) =>
      view === "dev" ? isLikelyDevServer(row) : row.protocol === "tcp",
    );
  }, [groups, query, queriedPort, searching, view]);

  const loaded = listeners !== null;
  const portIsFree =
    loaded && queriedPort != null && !groups.some((row) => row.port === queriedPort);
  const failedScans = wslScans.filter((scan) => !scan.ok);

  const scopeLabel = (row: PortListenerGroup): string => {
    if (row.addresses.some((a) => a === "0.0.0.0" || a === "::" || a === "*")) {
      return t("ports.scope.all");
    }
    if (row.addresses.every(isLoopback)) return t("ports.scope.local");
    return row.addresses.join(", ");
  };

  return (
    <>
      <SectionHeading icon={Network}>{t("tools.tab.ports")}</SectionHeading>
      <StaggerStack>
        <p className="max-w-2xl text-[13px] leading-relaxed text-text-secondary">
          {t("ports.subtitle")}
        </p>

        <Card>
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={searchId}
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setNotice(null);
                }}
                spellCheck={false}
                autoFocus
                aria-label={t("ports.search")}
                placeholder={t("ports.searchPlaceholder")}
                className="h-10 min-w-[12rem] max-w-[22rem] flex-1 border-border bg-bg-primary text-[13px] text-text-primary placeholder:text-text-tertiary"
              />
              <ToggleGroup
                type="single"
                value={searching ? "" : view}
                onValueChange={(next) => {
                  if (next !== "dev" && next !== "all") return;
                  setView(next);
                  setQuery("");
                }}
                className="gap-1.5"
                aria-label={t("ports.view")}
              >
                <ToggleGroupItem value="dev" size="sm">
                  {t("ports.view.dev", { count: devCount })}
                </ToggleGroupItem>
                <ToggleGroupItem value="all" size="sm">
                  {t("ports.view.all", { count: tcpCount })}
                </ToggleGroupItem>
              </ToggleGroup>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={refreshing}
                className="h-10 px-3"
                title={t("ports.refresh")}
                aria-label={t("ports.refresh")}
                onClick={() => {
                  setNotice(null);
                  stopper.clearError();
                  void refresh();
                }}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshing ? "motion-safe:animate-spin" : ""}`}
                />
              </Button>
            </div>

            {(error ?? stopper.error) && (
              <p className="text-[13px] leading-relaxed text-destructive" role="alert">
                {stopper.error ?? error}
              </p>
            )}
            {notice && (
              <p className="text-[13px] leading-relaxed text-text-primary" role="status">
                {notice}
              </p>
            )}
            {!loaded && !error && (
              <p className="text-[13px] text-text-secondary">{t("ports.looking")}</p>
            )}
            {portIsFree && !notice && (
              <p className="text-[13px] leading-relaxed text-success" role="status">
                {t("ports.free", { port: queriedPort })}
              </p>
            )}
            {loaded && visible.length === 0 && !portIsFree && (
              <p className="text-[13px] leading-relaxed text-text-secondary">
                {searching
                  ? t("ports.empty.search")
                  : t(view === "dev" ? "ports.empty.dev" : "ports.empty.all")}
              </p>
            )}

            {visible.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className={headClass}>{t("ports.port")}</TableHead>
                    <TableHead className={headClass}>{t("ports.col.process")}</TableHead>
                    <TableHead className={headClass}>{t("ports.col.scope")}</TableHead>
                    <TableHead className={`${headClass} text-right`}>
                      {t("ports.col.action")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((row) => {
                    const url = listenerUrl(row);
                    const unknownOwner = row.wslDistro !== undefined && row.pid <= 0;
                    return (
                      <TableRow key={row.key}>
                        <TableCell className="font-mono text-[14px] font-medium tabular-nums text-text-primary">
                          {row.port}
                          {row.protocol === "udp" && (
                            <span className="ml-1.5 text-[11px] font-normal text-text-tertiary">
                              UDP
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="max-w-[16rem] text-text-primary">
                          <span className="block truncate font-medium">
                            {unknownOwner ? t("ports.wsl.unknownOwner") : row.processName}
                          </span>
                          <span className="block truncate text-[11px] text-text-tertiary">
                            {[
                              row.wslDistro && !unknownOwner ? `WSL · ${row.wslDistro}` : null,
                              unknownOwner ? "WSL" : null,
                              row.pid > 0 ? `pid ${String(row.pid)}` : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </TableCell>
                        <TableCell
                          className="text-[12px] text-text-secondary"
                          title={row.addresses.map((a) => formatAddress(a, row.port)).join("\n")}
                        >
                          {scopeLabel(row)}
                        </TableCell>
                        <TableCell className="last:border-b">
                          <div className="flex items-center justify-end gap-0.5">
                            {url && (
                              <>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 px-2 text-[12px]"
                                  title={url}
                                  onClick={() => void window.api.openExternal(url)}
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                  <span className="hidden @sm:inline">{t("ports.open")}</span>
                                </Button>
                                <CopyTextButton
                                  value={url}
                                  labelKey="ports.copyUrl"
                                  title={url}
                                  iconOnly
                                />
                              </>
                            )}
                            {unknownOwner ? (
                              <CopyTextButton
                                value={`wsl.exe -d ${row.wslDistro ?? ""} -u root -- ss -ltnp "sport = :${String(row.port)}"`}
                                labelKey="ports.wsl.copyFind"
                                title={t("ports.wsl.unknownOwnerHint")}
                              />
                            ) : row.canKill ? (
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
                                <Unplug className="h-3.5 w-3.5" />
                                <span className="hidden @sm:inline">
                                  {stopper.stoppingPid === row.pid
                                    ? t("stop.working")
                                    : t("stop.action")}
                                </span>
                              </Button>
                            ) : (
                              <span
                                className="px-2 text-[12px] text-text-tertiary"
                                title={t("stop.protectedHint")}
                              >
                                {t("stop.protected")}
                              </span>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}

            {failedScans.length > 0 && (
              <p
                className="text-[12px] text-text-tertiary"
                title={failedScans.map((s) => `${s.distro}: ${s.error ?? ""}`).join("\n")}
              >
                {t("ports.wsl.scanFailed", { list: failedScans.map((s) => s.distro).join(", ") })}
              </p>
            )}
          </div>
        </Card>
        {stopper.dialog}
      </StaggerStack>
    </>
  );
}
