import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  attributeCwd,
  buildWeekSheet,
  calendarWeek,
  formatWeekCost,
  weekSheetCsv,
  weekSheetMarkdown,
  type WeekSheetLabels,
  type WeekSheetSession,
} from "./week-sheet.js";

const labels: WeekSheetLabels = {
  byFolder: "By folder.",
  repo: "Repository",
  what: "What ran",
  tool: "Tool",
  when: "Updated",
  tokens: "Tokens",
  cost: "Cost",
  empty: "Empty",
  estimated: "Estimated",
  partial: "Partial",
  supplier: "Supplier",
  supplierMissing: "No supplier",
  gap: "Gap",
  unplaced: "Unplaced",
  home: "Home",
  truncated: "Truncated",
};

function session(
  partial: Partial<WeekSheetSession> & Pick<WeekSheetSession, "cwd" | "updatedAt">,
): WeekSheetSession {
  return {
    provider: "claude",
    tool: "claude",
    sessionId: partial.sessionId ?? "aaaaaaaa-0000-4000-8000-000000000001",
    title: partial.title ?? "Fix the export",
    gitBranch: null,
    costUsd: partial.costUsd ?? null,
    costPartial: partial.costPartial ?? false,
    totalTokens: partial.totalTokens ?? null,
    ...partial,
  };
}

describe("calendar week", () => {
  it("starts on Monday and covers seven local days, including Sunday", () => {
    const friday = new Date(2026, 11, 4, 16, 0, 0);
    const week = calendarWeek(friday);
    const start = new Date(week.startMs);
    assert.equal(start.getDay(), 1);
    assert.equal(start.getHours(), 0);
    assert.equal(week.endMs - week.startMs, 7 * 24 * 60 * 60 * 1000);
    assert.ok(week.startMs <= friday.getTime() && friday.getTime() < week.endMs);

    const sunday = new Date(2026, 11, 6, 23, 30, 0);
    const sunWeek = calendarWeek(sunday);
    assert.equal(sunWeek.startMs, week.startMs);
    assert.equal(new Date(sunWeek.startMs).getDate(), 30);
    assert.equal(new Date(sunWeek.startMs).getMonth(), 10);
  });
});

describe("attributeCwd", () => {
  const roots = [
    { groupId: "work", cwd: "/work" },
    { groupId: "acme", cwd: "/work/acme" },
    { groupId: "other", cwd: "/work/acme-extra" },
  ];

  it("picks the longest folder and does not treat a sibling prefix as a child", () => {
    assert.equal(attributeCwd("/work/acme/app", roots, false)?.groupId, "acme");
    assert.equal(attributeCwd("/work/acme-extra/web", roots, false)?.groupId, "other");
    assert.equal(attributeCwd("/work/notes", roots, false)?.groupId, "work");
    assert.equal(attributeCwd("/elsewhere", roots, false), null);
    assert.equal(attributeCwd(null, roots, false), null);
  });

  it("matches Windows paths without caring about slash or case", () => {
    const hit = attributeCwd(
      "D:\\Clients\\Acme\\repo",
      [{ groupId: "acme", cwd: "d:/clients/acme" }],
      true,
    );
    assert.equal(hit?.groupId, "acme");
  });
});

describe("buildWeekSheet", () => {
  it("keeps this group's week, prices Claude, and leaves Codex blank", () => {
    const week = calendarWeek(new Date(2026, 11, 4, 12, 0, 0));
    const inside = week.startMs + 60_000;
    const sheet = buildWeekSheet({
      groupId: "acme",
      groupName: "Acme",
      week,
      roots: [
        { groupId: "acme", cwd: "/work/acme" },
        { groupId: "beta", cwd: "/work/beta" },
      ],
      caseInsensitive: false,
      homeDir: "/home/me",
      supplierCostUsd: 10,
      sessions: [
        session({
          cwd: "/work/acme/app",
          updatedAt: inside,
          costUsd: 1.5,
          title: "Fix the export",
          taskName: "Weekly export",
        }),
        session({
          provider: "codex",
          tool: "codex",
          sessionId: "bbbbbbbb-0000-4000-8000-000000000002",
          cwd: "/work/acme/app",
          updatedAt: inside + 1000,
          title: "Review the diff",
          costUsd: null,
        }),
        session({
          cwd: "/work/beta/api",
          updatedAt: inside,
          sessionId: "cccccccc-0000-4000-8000-000000000003",
        }),
        session({
          cwd: "/tmp/scratch",
          updatedAt: inside,
          sessionId: "dddddddd-0000-4000-8000-000000000004",
        }),
        session({
          cwd: "/work/acme",
          updatedAt: week.startMs - 1000,
          sessionId: "eeeeeeee-0000-4000-8000-000000000005",
        }),
      ],
    });

    assert.equal(sheet.rows.length, 2);
    assert.equal(sheet.rows[0]?.tool, "codex");
    assert.equal(sheet.rows[0]?.costUsd, null);
    assert.equal(sheet.rows[1]?.what, "Weekly export");
    assert.equal(sheet.rows[1]?.repo, "app");
    assert.equal(sheet.estimatedCostUsd, 1.5);
    assert.equal(sheet.pricedCount, 1);
    assert.equal(sheet.unpricedCount, 1);
    assert.equal(sheet.unplacedCount, 1);
    assert.equal(sheet.supplierCostUsd, 10);
    assert.equal(sheet.homeFolderUsed, false);

    const md = weekSheetMarkdown(sheet, labels);
    assert.match(md, /# Acme · /);
    assert.match(md, /Weekly export/);
    assert.match(md, /\| — \|/);
    const csv = weekSheetCsv(sheet, labels);
    assert.match(csv, /Repository,What ran/);
    assert.match(csv, /\/work\/acme\/app/);
  });

  it("flags a home-directory profile folder", () => {
    const week = calendarWeek(new Date(2026, 11, 4, 12, 0, 0));
    const sheet = buildWeekSheet({
      groupId: "home",
      groupName: "Home",
      week,
      roots: [{ groupId: "home", cwd: "/home/me" }],
      caseInsensitive: false,
      homeDir: "/home/me",
      supplierCostUsd: null,
      sessions: [session({ cwd: "/home/me/notes", updatedAt: week.startMs + 1 })],
    });
    assert.equal(sheet.homeFolderUsed, true);
    assert.equal(formatWeekCost(null), "—");
    assert.equal(formatWeekCost(1.2, true), "≥$1.20");
    assert.equal(formatWeekCost(-2), "-$2.00");
  });
});
