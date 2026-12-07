/**
 * One profile group's calendar week: which folder, what ran, and the cost a
 * local transcript can price. Supplier totals stay a separate line. This is
 * the Friday sheet, not a bill.
 */
import type { ConversationProviderId } from "./conversation-history.js";
import { projectLabel } from "./conversation-history.js";

export interface WeekBounds {
  /** Local Monday 00:00 inclusive. */
  startMs: number;
  /** The following Monday 00:00 exclusive. */
  endMs: number;
  /** Local Monday, `YYYY-MM-DD`. */
  startLabel: string;
  /** Local Sunday, `YYYY-MM-DD`. */
  endLabel: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function localDateLabel(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Monday-start week that contains `now`, in the machine's local timezone. */
export function calendarWeek(now = new Date()): WeekBounds {
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = dayStart.getDay();
  const delta = weekday === 0 ? -6 : 1 - weekday;
  dayStart.setDate(dayStart.getDate() + delta);
  const startMs = dayStart.getTime();
  const end = new Date(dayStart);
  end.setDate(end.getDate() + 7);
  const endMs = end.getTime();
  return {
    startMs,
    endMs,
    startLabel: localDateLabel(startMs),
    endLabel: localDateLabel(endMs - 1),
  };
}

export function formatWeekStamp(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export interface WeekCwdRoot {
  groupId: string;
  cwd: string;
}

function normPath(cwd: string, caseInsensitive: boolean): string {
  let s = cwd.replace(/[\\/]+/g, "/").replace(/\/+$/, "");
  if (caseInsensitive) s = s.toLowerCase();
  return s;
}

/**
 * Group whose profile folder contains `cwd`. The longest folder wins.
 * A folder matches itself and its children, not a sibling that shares a prefix
 * (`/work/acme` does not own `/work/acme-extra`).
 */
export function attributeCwd(
  cwd: string | null,
  roots: readonly WeekCwdRoot[],
  caseInsensitive: boolean,
): { groupId: string; root: string } | null {
  if (!cwd || !cwd.trim()) return null;
  const n = normPath(cwd, caseInsensitive);
  let best: { groupId: string; root: string; len: number } | null = null;
  for (const root of roots) {
    const rn = normPath(root.cwd, caseInsensitive);
    if (!rn) continue;
    if (n !== rn && !n.startsWith(`${rn}/`)) continue;
    if (!best || rn.length > best.len)
      best = { groupId: root.groupId, root: root.cwd, len: rn.length };
  }
  return best ? { groupId: best.groupId, root: best.root } : null;
}

export interface WeekSheetSession {
  provider: ConversationProviderId;
  tool: string;
  sessionId: string;
  cwd: string | null;
  title: string;
  updatedAt: number;
  gitBranch: string | null;
  /** List-price estimate. Null when this tool has no local price. */
  costUsd: number | null;
  costPartial: boolean;
  /** Tokens in the local transcript. Null when this tool recorded none. */
  totalTokens: number | null;
  /** Task name when this session was a saved task run. */
  taskName?: string | null;
}

export interface WeekSheetRow {
  provider: ConversationProviderId;
  tool: string;
  sessionId: string;
  cwd: string;
  repo: string;
  what: string;
  updatedAt: number;
  gitBranch: string | null;
  costUsd: number | null;
  costPartial: boolean;
  totalTokens: number | null;
}

export interface WeekSheet {
  groupId: string;
  groupName: string;
  weekStart: string;
  weekEnd: string;
  rows: WeekSheetRow[];
  /** True when older rows were dropped past the cap. */
  truncated: boolean;
  estimatedCostUsd: number;
  /** True when at least one priced row is a lower bound. */
  estimatePartial: boolean;
  pricedCount: number;
  unpricedCount: number;
  /** Conversations this week whose folder matches no profile in any group. */
  unplacedCount: number;
  /** A row was attributed through the user's home directory. */
  homeFolderUsed: boolean;
  /** UTC daily supplier total for the same calendar dates, when the cost page can read it. */
  supplierCostUsd: number | null;
}

const MAX_ROWS = 500;

export function buildWeekSheet(input: {
  groupId: string;
  groupName: string;
  week: WeekBounds;
  roots: readonly WeekCwdRoot[];
  sessions: readonly WeekSheetSession[];
  caseInsensitive: boolean;
  homeDir: string | null;
  supplierCostUsd: number | null;
}): WeekSheet {
  const home = input.homeDir ? normPath(input.homeDir, input.caseInsensitive) : null;
  let unplacedCount = 0;
  let homeFolderUsed = false;
  const matched: WeekSheetRow[] = [];

  for (const session of input.sessions) {
    if (session.updatedAt < input.week.startMs || session.updatedAt >= input.week.endMs) continue;
    const hit = attributeCwd(session.cwd, input.roots, input.caseInsensitive);
    if (!hit) {
      unplacedCount += 1;
      continue;
    }
    if (hit.groupId !== input.groupId) continue;
    if (home && normPath(hit.root, input.caseInsensitive) === home) homeFolderUsed = true;
    const what = session.taskName?.trim() || session.title;
    matched.push({
      provider: session.provider,
      tool: session.tool,
      sessionId: session.sessionId,
      cwd: session.cwd ?? hit.root,
      repo: projectLabel(session.cwd) || projectLabel(hit.root),
      what,
      updatedAt: session.updatedAt,
      gitBranch: session.gitBranch,
      costUsd: session.costUsd,
      costPartial: session.costPartial && session.costUsd != null,
      totalTokens: session.totalTokens,
    });
  }

  matched.sort(
    (a, b) =>
      b.updatedAt - a.updatedAt || a.repo.localeCompare(b.repo) || a.what.localeCompare(b.what),
  );
  const truncated = matched.length > MAX_ROWS;
  const rows = truncated ? matched.slice(0, MAX_ROWS) : matched;
  let estimatedCostUsd = 0;
  let pricedCount = 0;
  let unpricedCount = 0;
  let estimatePartial = false;
  for (const row of rows) {
    if (row.costUsd == null) {
      unpricedCount += 1;
      continue;
    }
    pricedCount += 1;
    estimatedCostUsd += row.costUsd;
    if (row.costPartial) estimatePartial = true;
  }

  return {
    groupId: input.groupId,
    groupName: input.groupName,
    weekStart: input.week.startLabel,
    weekEnd: input.week.endLabel,
    rows,
    truncated,
    estimatedCostUsd,
    estimatePartial,
    pricedCount,
    unpricedCount,
    unplacedCount,
    homeFolderUsed,
    supplierCostUsd: input.supplierCostUsd,
  };
}

/** Compact token count, or an em dash when the transcript had no usage. */
export function formatWeekTokens(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k < 100 ? k.toFixed(1) : Math.round(k)}k`;
  }
  const m = n / 1_000_000;
  return `${m < 100 ? m.toFixed(2) : Math.round(m)}M`;
}

/** `$1.23`, `<$0.01`, `-$2.00`, or an em dash when there is no local price. */
export function formatWeekCost(usd: number | null, partial = false): string {
  if (usd == null || !Number.isFinite(usd)) return "—";
  const sign = usd < 0 ? "-" : "";
  const abs = Math.abs(usd);
  const body =
    abs > 0 && abs < 0.01
      ? "<$0.01"
      : abs < 100
        ? `$${abs.toFixed(2)}`
        : `$${String(Math.round(abs))}`;
  const text = `${sign}${body}`;
  return partial ? `≥${text}` : text;
}

export function weekToolLabel(tool: string): string {
  if (tool === "claude") return "Claude";
  if (tool === "codex") return "Codex";
  if (tool === "cursor" || tool === "agent" || tool === "cursor-agent") return "Cursor";
  return tool;
}

export interface WeekSheetLabels {
  byFolder: string;
  repo: string;
  what: string;
  tool: string;
  when: string;
  tokens: string;
  cost: string;
  empty: string;
  estimated: string;
  partial: string;
  supplier: string;
  supplierMissing: string;
  gap: string;
  unplaced: string;
  home: string;
  truncated: string;
}

function cell(value: string): string {
  return value.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
}

function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function weekSheetMarkdown(sheet: WeekSheet, labels: WeekSheetLabels): string {
  const lines = [
    `# ${sheet.groupName} · ${sheet.weekStart} – ${sheet.weekEnd}`,
    "",
    labels.byFolder,
    "",
  ];
  if (sheet.rows.length === 0) {
    lines.push(labels.empty, "");
  } else {
    lines.push(
      `| ${labels.repo} | ${labels.what} | ${labels.tool} | ${labels.when} | ${labels.tokens} | ${labels.cost} |`,
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const row of sheet.rows) {
      lines.push(
        `| ${cell(row.repo)} | ${cell(row.what)} | ${weekToolLabel(row.tool)} | ${formatWeekStamp(row.updatedAt)} | ${formatWeekTokens(row.totalTokens)} | ${formatWeekCost(row.costUsd, row.costPartial)} |`,
      );
    }
    lines.push("");
  }
  lines.push(labels.estimated, labels.supplier);
  if (sheet.supplierCostUsd != null) lines.push(labels.gap);
  if (sheet.estimatePartial) lines.push(labels.partial);
  if (sheet.unplacedCount > 0) lines.push(labels.unplaced);
  if (sheet.homeFolderUsed) lines.push(labels.home);
  if (sheet.truncated) lines.push(labels.truncated);
  lines.push("");
  return lines.join("\n");
}

export function weekSheetCsv(sheet: WeekSheet, labels: WeekSheetLabels): string {
  const header = [
    labels.repo,
    labels.what,
    labels.tool,
    labels.when,
    labels.tokens,
    labels.cost,
    "cwd",
  ].map(csvCell);
  const rows = sheet.rows.map((row) =>
    [
      row.repo,
      row.what,
      weekToolLabel(row.tool),
      formatWeekStamp(row.updatedAt),
      formatWeekTokens(row.totalTokens),
      formatWeekCost(row.costUsd, row.costPartial),
      row.cwd,
    ]
      .map(csvCell)
      .join(","),
  );
  return [header.join(","), ...rows].join("\n");
}
