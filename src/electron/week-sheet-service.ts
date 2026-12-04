/**
 * Profile-group week sheet. Conversations come from the registered providers.
 * Claude rows get a list-price estimate from the local transcript. Codex and
 * Cursor stay unpriced. The supplier line is the cost page's UTC daily totals
 * for the same calendar dates.
 */
import { readdirSync, readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { claudeConfigDirForEnv, findClaudeTranscript } from "./agent-session.js";
import { conversationProviders } from "./conversation-history-providers.js";
import { getTasksDir } from "./task-service.js";
import { getWorkspaceContext } from "./workspace-host.js";
import { summarizeClaudeTranscriptUsage } from "../shared/claude-transcript-usage.js";
import { isSafeTaskId } from "../shared/task-file.js";
import { isSafeTaskRunId } from "../shared/task-run-types.js";
import {
  buildWeekSheet,
  calendarWeek,
  type WeekCwdRoot,
  type WeekSheet,
  type WeekSheetSession,
} from "../shared/week-sheet.js";
import { fetchUsageDashboard } from "../usage/fetch-dashboard.js";

const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const PRICE_CONCURRENCY = 4;

async function mapLimit<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      const item = items[i];
      if (item !== undefined) await fn(item);
    }
  });
  await Promise.all(workers);
}

async function readCapped(file: string): Promise<string | null> {
  try {
    const text = await readFile(file, "utf8");
    return text.length > MAX_TRANSCRIPT_BYTES ? text.slice(-MAX_TRANSCRIPT_BYTES) : text;
  } catch {
    return null;
  }
}

async function readClaudeTranscripts(file: string): Promise<string[] | null> {
  const main = await readCapped(file);
  if (main === null) return null;
  const subDir = join(file.slice(0, -".jsonl".length), "subagents");
  let names: string[] = [];
  try {
    names = (await readdir(subDir)).filter((name) => name.endsWith(".jsonl"));
  } catch {
    names = [];
  }
  const subs = await Promise.all(names.map((name) => readCapped(join(subDir, name))));
  return [main, ...subs.filter((text): text is string => text !== null)];
}

function profileRoots(): WeekCwdRoot[] {
  const forest = getWorkspaceContext().profileService.getForest();
  const roots: WeekCwdRoot[] = [];
  for (const group of forest.groups) {
    for (const profile of group.profiles) {
      if (profile.remote) continue;
      if (profile.defaultCwd.trim()) roots.push({ groupId: group.id, cwd: profile.defaultCwd });
      for (const pane of profile.terminals) {
        if (pane.cwd.trim()) roots.push({ groupId: group.id, cwd: pane.cwd });
      }
    }
  }
  return roots;
}

/** Task name for a Claude session that ran as a saved task during the week. */
function taskNamesInWeek(startMs: number, endMs: number): Map<string, string> {
  const best = new Map<string, { at: string; name: string }>();
  let taskIds: string[] = [];
  try {
    taskIds = readdirSync(join(getTasksDir(), "runs")).filter(isSafeTaskId);
  } catch {
    return new Map();
  }
  for (const taskId of taskIds) {
    let files: string[] = [];
    try {
      files = readdirSync(join(getTasksDir(), "runs", taskId));
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const runId = file.slice(0, -".json".length);
      if (!isSafeTaskRunId(runId)) continue;
      let rec: { agentSessionId?: unknown; taskName?: unknown; startedAt?: unknown };
      try {
        rec = JSON.parse(
          readFileSync(join(getTasksDir(), "runs", taskId, file), "utf8"),
        ) as typeof rec;
      } catch {
        continue;
      }
      if (typeof rec.agentSessionId !== "string" || typeof rec.taskName !== "string") continue;
      if (typeof rec.startedAt !== "string") continue;
      const ms = Date.parse(rec.startedAt);
      if (!Number.isFinite(ms) || ms < startMs || ms >= endMs) continue;
      const prev = best.get(rec.agentSessionId);
      if (!prev || rec.startedAt > prev.at) {
        best.set(rec.agentSessionId, { at: rec.startedAt, name: rec.taskName });
      }
    }
  }
  return new Map([...best].map(([id, row]) => [id, row.name]));
}

async function supplierCostUsd(startLabel: string, endLabel: string): Promise<number | null> {
  try {
    const dash = await fetchUsageDashboard({ days: 14 });
    const ok = dash.tools.some((tool) => tool.status === "ok");
    if (!ok) return null;
    let usd = 0;
    for (const tool of dash.tools) {
      if (tool.status !== "ok" || tool.costScope === "billingCycle") continue;
      for (const day of tool.daily) {
        if (day.date >= startLabel && day.date <= endLabel) usd += day.costUsd;
      }
    }
    return usd;
  } catch {
    return null;
  }
}

/** The current local week for one profile group, or null when the group is gone. */
export async function buildGroupWeekSheet(groupId: string): Promise<WeekSheet | null> {
  const forest = getWorkspaceContext().profileService.getForest();
  const group = forest.groups.find((item) => item.id === groupId);
  if (!group) return null;

  const week = calendarWeek(new Date());
  const [lists, supplier] = await Promise.all([
    Promise.all(conversationProviders().map((provider) => provider.listSessions())),
    supplierCostUsd(week.startLabel, week.endLabel),
  ]);
  const sessions = lists.flat();
  const inWeek = sessions.filter(
    (session) => session.updatedAt >= week.startMs && session.updatedAt < week.endMs,
  );
  const prices = new Map<string, { costUsd: number | null; partial: boolean }>();
  const configDir = claudeConfigDirForEnv(process.env);
  await mapLimit(
    inWeek.filter(
      (session): session is (typeof inWeek)[number] & { cwd: string } =>
        session.provider === "claude" && typeof session.cwd === "string" && session.cwd.length > 0,
    ),
    PRICE_CONCURRENCY,
    async (session) => {
      const file = findClaudeTranscript(configDir, session.cwd, session.sessionId);
      if (!file) return;
      const texts = await readClaudeTranscripts(file);
      if (!texts) return;
      const usage = summarizeClaudeTranscriptUsage(texts);
      if (!usage) return;
      prices.set(session.sessionId, {
        costUsd: usage.costUsd ?? null,
        partial: usage.costUsd == null,
      });
    },
  );
  const names = taskNamesInWeek(week.startMs, week.endMs);
  const sheetSessions: WeekSheetSession[] = inWeek.map((session) => {
    const price = session.provider === "claude" ? prices.get(session.sessionId) : undefined;
    return {
      provider: session.provider,
      tool: session.tool,
      sessionId: session.sessionId,
      cwd: session.cwd,
      title: session.title,
      updatedAt: session.updatedAt,
      gitBranch: session.gitBranch,
      costUsd: price?.costUsd ?? null,
      costPartial: price?.partial ?? false,
      taskName: names.get(session.sessionId) ?? null,
    };
  });

  return buildWeekSheet({
    groupId: group.id,
    groupName: group.name,
    week,
    roots: profileRoots(),
    sessions: sheetSessions,
    caseInsensitive: process.platform === "win32" || process.platform === "darwin",
    homeDir: homedir(),
    supplierCostUsd: supplier,
  });
}
