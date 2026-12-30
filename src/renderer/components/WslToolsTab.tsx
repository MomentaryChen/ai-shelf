import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  FolderOpen,
  Power,
  RefreshCw,
  SquareTerminal,
  Terminal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useLocale } from "../i18n/LocaleProvider";
import type { MessageKey } from "../i18n/messages/en";
import {
  buildWslSnippets,
  convertWslPaths,
  pickDefaultDistro,
  type WslConvertDirection,
  type WslDistroStatus,
  type WslWindowsStyle,
} from "../../shared/wsl-paths.js";
import { Card } from "./Card";
import { ConfirmDialog } from "./ConfirmDialog";
import { CopyTextButton } from "./CopyTextButton";
import { SectionHeading } from "./SectionHeading";
import { StaggerStack } from "./StaggerStack";
import { WarmTypingDots } from "./WarmTypingDots";

type PanelId = "paths" | "distros" | "snippets";

const PANELS: { id: PanelId; labelKey: MessageKey }[] = [
  { id: "distros", labelKey: "wsl.panel.distros" },
  { id: "paths", labelKey: "wsl.panel.paths" },
  { id: "snippets", labelKey: "wsl.panel.snippets" },
];

const fieldClass =
  "min-h-[140px] max-h-[240px] resize-y overflow-auto border-border bg-bg-primary font-mono text-[13px] leading-relaxed text-text-primary placeholder:text-text-tertiary";

const monoInputClass =
  "h-9 border-border bg-bg-primary font-mono text-[13px] text-text-primary placeholder:text-text-tertiary";

const headClass =
  "normal-case tracking-normal text-[12px] font-medium text-text-secondary";

/** Installed distros to choose from; free text only when the list is not available. */
function DistroField({
  id,
  value,
  distros,
  onChange,
}: {
  id: string;
  value: string;
  distros: WslDistroStatus[];
  onChange: (distro: string) => void;
}) {
  const { t } = useLocale();
  if (distros.length === 0) {
    return (
      <Input
        id={id}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        placeholder={t("wsl.distroPlaceholder")}
        className={monoInputClass}
        spellCheck={false}
      />
    );
  }
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
      className="h-9 cursor-pointer truncate rounded-lg border border-border bg-bg-primary px-3 text-[13px] text-text-primary focus:border-accent/40 focus:outline-none"
    >
      {distros.map((row) => (
        <option key={row.name} value={row.name}>
          {row.name}
          {row.isDefault ? ` (${t("wsl.default")})` : ""}
        </option>
      ))}
    </select>
  );
}

function reasonMessage(
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
  reason: string,
): string {
  if (reason === "needs-distro") return t("wsl.error.needsDistro");
  if (reason === "unknown") return t("wsl.error.unknownPath");
  if (reason === "unsupported") return t("wsl.error.unsupported");
  return t("wsl.error.unknownPath");
}

export function WslToolsTab({ active = true }: { active?: boolean }) {
  const { t } = useLocale();
  const inputId = useId();
  const outputId = useId();
  const distroId = useId();
  const snippetPathId = useId();
  const snippetDistroId = useId();

  const [panel, setPanel] = useState<PanelId>("distros");
  const [input, setInput] = useState("");
  const [direction, setDirection] = useState<WslConvertDirection>("auto");
  const [windowsStyle, setWindowsStyle] = useState<WslWindowsStyle>("drive");
  const [distro, setDistro] = useState("");
  const [snippetPath, setSnippetPath] = useState("");

  const [distros, setDistros] = useState<WslDistroStatus[]>([]);
  const [distrosLoading, setDistrosLoading] = useState(false);
  const [distrosLoaded, setDistrosLoaded] = useState(false);
  const [distrosError, setDistrosError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyDistro, setBusyDistro] = useState<string | null>(null);
  const [pendingStop, setPendingStop] = useState<WslDistroStatus | null>(null);
  const [ips, setIps] = useState<Record<string, string>>({});

  const converted = useMemo(() => {
    return convertWslPaths(input, { direction, distro, windowsStyle });
  }, [input, direction, distro, windowsStyle]);

  const output = converted.lines.join("\n");
  const convertHint =
    converted.errors.length > 0
      ? reasonMessage(t, converted.errors[0]!.reason) +
        (converted.errors.length > 1
          ? ` (${String(converted.errors.length)} ${t("wsl.error.lineCount")})`
          : "")
      : null;

  const snippets = useMemo(
    () => buildWslSnippets({ path: snippetPath, distro }),
    [snippetPath, distro],
  );

  const refreshDistros = useCallback(async (): Promise<WslDistroStatus[] | null> => {
    if (!window.api?.wslListDistros) {
      setDistrosError(t("wsl.error.unavailable"));
      return null;
    }
    setDistrosLoading(true);
    try {
      const result = await window.api.wslListDistros();
      if (!result.ok) {
        setDistros([]);
        if (result.code === "unsupported") {
          // No WSL here: path conversion is the only panel that works.
          setPanel((prev) => (prev === "distros" ? "paths" : prev));
          setDistrosError(t("wsl.error.unsupportedPlatform"));
        } else if (result.code === "missing") setDistrosError(t("wsl.error.missing"));
        else setDistrosError(t("wsl.error.listFailed"));
        return null;
      }
      setDistrosError(null);
      setDistros(result.distros);
      setDistro((prev) =>
        result.distros.some((d) => d.name === prev) ? prev : pickDefaultDistro(result.distros),
      );
      // An IP changes when the distro restarts.
      setIps((prev) =>
        Object.fromEntries(
          Object.entries(prev).filter(([name]) =>
            result.distros.some((d) => d.name === name && d.running),
          ),
        ),
      );
      return result.distros;
    } catch {
      setDistros([]);
      setDistrosError(t("wsl.error.listFailed"));
      return null;
    } finally {
      setDistrosLoaded(true);
      setDistrosLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!active) return;
    void refreshDistros();
    // Distros start and stop outside the app.
    const onFocus = () => void refreshDistros();
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [active, refreshDistros]);

  /** One action at a time; its error replaces the previous one. */
  const runAction = async (name: string, action: () => Promise<string | null>) => {
    setBusyDistro(name);
    setActionError(null);
    try {
      setActionError(await action());
    } catch {
      setActionError(t("wsl.error.actionFailed", { distro: name }));
    } finally {
      setBusyDistro(null);
    }
  };

  const openShell = (name: string) =>
    runAction(name, async () => {
      const result = await window.api.wslOpenShell(name);
      if (!result.ok) return t("wsl.error.shellFailed");
      window.setTimeout(() => void refreshDistros(), 1500);
      return null;
    });

  const fetchIp = (name: string) =>
    runAction(name, async () => {
      const result = await window.api.wslDistroIp(name);
      if (!result.ok) return t("wsl.error.ipFailed");
      setIps((prev) => ({ ...prev, [name]: result.ip }));
      return null;
    });

  /** Re-read first: the dialog states how many terminals would close. */
  const requestStop = (name: string) =>
    runAction(name, async () => {
      const row = (await refreshDistros())?.find((d) => d.name === name);
      if (row?.running) setPendingStop(row);
      return null;
    });

  const stopDistro = (name: string) =>
    runAction(name, async () => {
      const result = await window.api.wslTerminate(name);
      await refreshDistros();
      return result.ok ? null : t("wsl.error.actionFailed", { distro: name });
    });

  const swapPaths = () => {
    setInput(output);
  };

  const useConvertedInSnippets = () => {
    const first = converted.lines.find((line) => line.trim()) ?? input;
    setSnippetPath(first);
    setPanel("snippets");
  };

  return (
    <>
      <SectionHeading icon={Terminal}>{t("tools.tab.wsl")}</SectionHeading>
      <StaggerStack>
      <p className="max-w-2xl text-[13px] leading-relaxed text-text-secondary">
        {t("wsl.subtitle")}
      </p>

      <Card>
        <div className="flex flex-col gap-4">
          <ToggleGroup
            type="single"
            value={panel}
            onValueChange={(v) => {
              if (v) setPanel(v as PanelId);
            }}
            className="gap-1.5"
            aria-label={t("wsl.panels")}
          >
            {PANELS.map((item) => (
              <ToggleGroupItem key={item.id} value={item.id} size="sm">
                {t(item.labelKey)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          {panel === "paths" && (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label className="text-[12px] font-medium text-text-secondary">
                    {t("wsl.direction")}
                  </Label>
                  <ToggleGroup
                    type="single"
                    value={direction}
                    onValueChange={(v) => {
                      if (v === "auto" || v === "to-wsl" || v === "to-windows") {
                        setDirection(v);
                      }
                    }}
                    className="gap-1.5"
                  >
                    <ToggleGroupItem value="auto" size="sm">
                      {t("wsl.direction.auto")}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="to-wsl" size="sm">
                      {t("wsl.direction.toWsl")}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="to-windows" size="sm">
                      {t("wsl.direction.toWindows")}
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label className="text-[12px] font-medium text-text-secondary">
                    {t("wsl.windowsStyle")}
                  </Label>
                  <ToggleGroup
                    type="single"
                    value={windowsStyle}
                    onValueChange={(v) => {
                      if (v === "drive" || v === "unc") setWindowsStyle(v);
                    }}
                    className="gap-1.5"
                  >
                    <ToggleGroupItem value="drive" size="sm">
                      {t("wsl.windowsStyle.drive")}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="unc" size="sm">
                      {t("wsl.windowsStyle.unc")}
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>

                <div className="flex min-w-[10rem] flex-1 flex-col gap-1.5">
                  <Label htmlFor={distroId} className="text-[12px] font-medium text-text-secondary">
                    {t("wsl.distro")}
                  </Label>
                  <DistroField id={distroId} value={distro} distros={distros} onChange={setDistro} />
                </div>
              </div>

              <div className="@container grid gap-3 @lg:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor={inputId} className="text-[12px] font-medium text-text-secondary">
                      {t("wsl.input")}
                    </Label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-[12px]"
                      onClick={() => setInput("")}
                    >
                      {t("wsl.clear")}
                    </Button>
                  </div>
                  <Textarea
                    id={inputId}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={t("wsl.inputPlaceholder")}
                    className={fieldClass}
                    spellCheck={false}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor={outputId} className="text-[12px] font-medium text-text-secondary">
                      {t("wsl.output")}
                    </Label>
                    <div className="flex items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-[12px]"
                        title={t("wsl.swap")}
                        disabled={!output.trim()}
                        onClick={swapPaths}
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" />
                        <span className="hidden @sm:inline">{t("wsl.swap")}</span>
                      </Button>
                      <CopyTextButton value={output.trim()} />
                    </div>
                  </div>
                  <Textarea
                    id={outputId}
                    value={output}
                    readOnly
                    placeholder={t("wsl.outputPlaceholder")}
                    className={fieldClass}
                    spellCheck={false}
                  />
                </div>
              </div>

              {convertHint && (
                <p className="text-[13px] leading-relaxed text-text-primary" role="status">
                  {convertHint}
                </p>
              )}
              <p className="text-[12px] leading-relaxed text-text-secondary">{t("wsl.hint.paths")}</p>
              <div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-9 px-3"
                  disabled={!output.trim()}
                  onClick={useConvertedInSnippets}
                >
                  {t("wsl.useInSnippets")}
                </Button>
              </div>
            </>
          )}

          {panel === "distros" && (
            <>
              <div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-9 px-3"
                  disabled={distrosLoading}
                  onClick={() => void refreshDistros()}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${distrosLoading ? "motion-safe:animate-spin" : ""}`}
                  />
                  {t("wsl.refresh")}
                </Button>
              </div>

              {(actionError ?? distrosError) && (
                <p className="text-[13px] leading-relaxed text-destructive" role="alert">
                  {actionError ?? distrosError}
                </p>
              )}
              {!distrosLoaded && <WarmTypingDots className="px-1" />}
              {distrosLoaded && distros.length === 0 && !distrosError && (
                <p className="text-[13px] leading-relaxed text-text-secondary">
                  {t("wsl.distros.empty")}
                </p>
              )}

              {distros.length > 0 && (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className={headClass}>{t("wsl.col.name")}</TableHead>
                      <TableHead className={headClass}>{t("wsl.col.state")}</TableHead>
                      <TableHead className={headClass}>{t("wsl.ip.label")}</TableHead>
                      <TableHead className={`${headClass} text-right`}>
                        {t("wsl.col.action")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {distros.map((row) => {
                      const ip = ips[row.name];
                      const busy = busyDistro !== null;
                      return (
                        <TableRow key={row.name}>
                          <TableCell className="text-[13px] font-medium text-text-primary">
                            {row.name}
                            <span className="block text-[11px] font-normal text-text-tertiary">
                              {[
                                row.version ? `WSL ${row.version}` : null,
                                row.isDefault ? t("wsl.default") : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </TableCell>
                          <TableCell className="text-[13px]">
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                              <span
                                aria-hidden
                                className={`h-2 w-2 rounded-full ${row.running ? "bg-success" : "bg-text-tertiary/50"}`}
                              />
                              {row.running ? t("wsl.state.running") : t("wsl.state.stopped")}
                            </span>
                          </TableCell>
                          <TableCell>
                            {ip ? (
                              <span className="flex items-center">
                                <span className="font-mono text-[12px]">{ip}</span>
                                <CopyTextButton value={ip} iconOnly />
                              </span>
                            ) : row.running ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 px-2 text-[12px]"
                                disabled={busy}
                                onClick={() => void fetchIp(row.name)}
                              >
                                {t("wsl.ip.fetch")}
                              </Button>
                            ) : (
                              <span className="px-2 text-text-tertiary">—</span>
                            )}
                          </TableCell>
                          <TableCell className="last:border-b">
                            <div className="flex items-center justify-end gap-0.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 px-2 text-[12px]"
                                title={t("wsl.openShell")}
                                disabled={busy}
                                onClick={() => void openShell(row.name)}
                              >
                                <SquareTerminal className="h-3.5 w-3.5" />
                                <span className="hidden @sm:inline">{t("wsl.openShell")}</span>
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 px-2 text-[12px]"
                                title={t("wsl.openFolder")}
                                onClick={() => void window.api.openPath(`\\\\wsl$\\${row.name}\\`)}
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                                <span className="hidden @sm:inline">{t("wsl.openFolder")}</span>
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 px-2 text-[12px] text-destructive hover:bg-destructive/10 hover:text-destructive"
                                title={t("stop.action")}
                                disabled={busy || !row.running}
                                onClick={() => void requestStop(row.name)}
                              >
                                <Power className="h-3.5 w-3.5" />
                                <span className="hidden @sm:inline">{t("stop.action")}</span>
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}

              <p className="text-[12px] leading-relaxed text-text-secondary">
                {t("wsl.hint.distros")}
              </p>
            </>
          )}

          {panel === "snippets" && (
            <>
              <div className="grid gap-3 @lg:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label
                    htmlFor={snippetPathId}
                    className="text-[12px] font-medium text-text-secondary"
                  >
                    {t("wsl.snippetPath")}
                  </Label>
                  <Input
                    id={snippetPathId}
                    value={snippetPath}
                    onChange={(e) => setSnippetPath(e.target.value)}
                    placeholder={t("wsl.inputPlaceholder")}
                    className={monoInputClass}
                    spellCheck={false}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label
                    htmlFor={snippetDistroId}
                    className="text-[12px] font-medium text-text-secondary"
                  >
                    {t("wsl.distro")}
                  </Label>
                  <DistroField
                    id={snippetDistroId}
                    value={distro}
                    distros={distros}
                    onChange={setDistro}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-2">
                {snippets.map((snippet) => (
                    <div
                      key={snippet.id}
                      className="flex flex-col gap-1.5 rounded-[22px] bg-sand px-3.5 py-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-medium text-text-secondary">
                          {t(`wsl.snippet.${snippet.id}` as MessageKey)}
                        </span>
                        <CopyTextButton value={snippet.command} />
                      </div>
                      <code className="break-all font-mono text-[12px] leading-relaxed text-ink">
                        {snippet.command}
                      </code>
                    </div>
                  ))}
              </div>
              <p className="text-[12px] leading-relaxed text-text-secondary">
                {t("wsl.hint.snippets")}
              </p>
            </>
          )}
        </div>
      </Card>
      <ConfirmDialog
        open={pendingStop !== null}
        title={t("wsl.stopTitle", { distro: pendingStop?.name ?? "" })}
        description={[
          t("wsl.stopBody"),
          pendingStop && pendingStop.openPanes > 0
            ? t("wsl.stopBody.panes", { count: pendingStop.openPanes })
            : null,
        ]
          .filter(Boolean)
          .join("\n\n")}
        confirmLabel={t("stop.action")}
        confirmVariant="destructive"
        defaultFocus="cancel"
        onCancel={() => setPendingStop(null)}
        onConfirm={() => {
          const row = pendingStop;
          setPendingStop(null);
          if (row) void stopDistro(row.name);
        }}
      />
      </StaggerStack>
    </>
  );
}
