import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { sqliteSkipReason } from "../../../../tests/helpers/sqlite-skip.mjs";
import { openDatabase, type SqliteDatabase } from "../database/db.js";
import { bootstrap, type AppContext } from "../infra/bootstrap.js";
import { withoutLegacyCopies } from "./legacy-profile-copies.js";
import type { ProfileForest, ProfileGroupNode, ProfileInfo } from "./profile-service.js";

const skip = sqliteSkipReason();

let dir: string;
let previousDir: string | undefined;
let ctx: AppContext;
let db: SqliteDatabase;

beforeEach(() => {
  if (skip) return;
  previousDir = process.env.AISHELF_APP_DATA_DIR;
  dir = mkdtempSync(join(tmpdir(), "aishelf-copies-"));
  process.env.AISHELF_APP_DATA_DIR = dir;
  ctx = bootstrap();
  db = openDatabase();
});

afterEach(() => {
  if (skip) return;
  db.close();
  ctx.close();
  if (previousDir === undefined) delete process.env.AISHELF_APP_DATA_DIR;
  else process.env.AISHELF_APP_DATA_DIR = previousDir;
  rmSync(dir, { recursive: true, force: true });
});

/** Every stored row as "group: profile", copies included. */
function stored(): string[] {
  const rows = db
    .prepare(
      `SELECT w.name AS g, p.name AS p FROM groups p JOIN workspaces w ON w.id = p.workspace_id`,
    )
    .all() as { g: string; p: string }[];
  return rows.map((r) => `${r.g}: ${r.p}`).sort();
}

/** What the sidebar, the tray, the CLI and the TUI list. */
function listed(): string[] {
  return ctx.profileService
    .getForest()
    .groups.flatMap((g) => g.profiles.map((p) => `${g.name}: ${p.name}`))
    .sort();
}

function idOf(group: string, profile: string): string {
  const row = db
    .prepare(
      `SELECT p.id FROM groups p JOIN workspaces w ON w.id = p.workspace_id
       WHERE w.name = ? AND p.name = ?`,
    )
    .get(group, profile) as { id: string } | undefined;
  assert.ok(row, `no row ${group}: ${profile}`);
  return row.id;
}

function workspaceIdOf(profileId: string): string {
  const row = db.prepare(`SELECT workspace_id AS w FROM groups WHERE id = ?`).get(profileId);
  return (row as { w: string }).w;
}

/** Save the profile's terminals the way the desktop app does while it is open. */
function openTerminalIn(profileId: string, cwd: string): void {
  const workspaceId = workspaceIdOf(profileId);
  const layout = ctx.groupLayoutService.get(workspaceId, profileId);
  assert.ok(layout);
  ctx.groupLayoutService.save(workspaceId, profileId, {
    ...layout,
    panes: [{ tool: "claude", cwd }],
    // Never the same millisecond as the write before it.
    updatedAt: new Date(Date.now() + 5).toISOString(),
  });
}

function terminalsOf(profileId: string): string[] {
  const layout = ctx.groupLayoutService.get(workspaceIdOf(profileId), profileId);
  return (layout?.panes ?? []).map((p) => p.cwd);
}

/** Forget which rows are copies, as in data from a build that did not record it. */
function asOlderBuild(): void {
  db.prepare(`DELETE FROM app_preferences WHERE key = 'legacy_profile_copies'`).run();
}

/** Date a profile (and its copy) back so that nothing shows they were created together. */
function createdAt(profileId: string, iso: string): void {
  db.prepare(`UPDATE groups SET created_at = ? WHERE id = ?`).run(iso, profileId);
}

function createWork(...profiles: string[]): void {
  ctx.profileGroupService.create("Work");
  for (const name of profiles) ctx.profileService.create("Work", name);
}

describe("compatibility copies follow their profile", { skip }, () => {
  it("renames them with the group, keeping the same rows", () => {
    createWork("Api", "Web");
    const copy = idOf("Profiles", "Work / Api");
    ctx.profileGroupService.rename("Work", "Job");
    assert.deepEqual(stored(), [
      "Job: Api",
      "Job: Web",
      "Profiles: Job / Api",
      "Profiles: Job / Web",
    ]);
    assert.equal(idOf("Profiles", "Job / Api"), copy);
    assert.deepEqual(listed(), ["Job: Api", "Job: Web"]);
  });

  it("removes them with the group, also when it is the only one listed", () => {
    createWork("Api", "Web");
    openTerminalIn(idOf("Work", "Api"), "/src");
    ctx.profileGroupService.delete("Work");
    assert.deepEqual(stored(), []);
    assert.deepEqual(
      ctx.profileGroupService.list().map((g) => g.name),
      ["Profiles"],
    );
  });

  it("follows a profile rename, a move and a delete", () => {
    createWork("Api");
    ctx.profileGroupService.create("Home");
    const id = idOf("Work", "Api");
    const copy = idOf("Profiles", "Work / Api");
    ctx.profileService.update(id, { name: "Backend" });
    assert.deepEqual(stored(), ["Profiles: Work / Backend", "Work: Backend"]);
    ctx.profileService.move(id, "Home");
    assert.deepEqual(stored(), ["Home: Backend", "Profiles: Home / Backend"]);
    ctx.profileService.update(id, {
      name: "Api",
      groupId: ctx.profileGroupService.resolve("Work").id,
    });
    assert.deepEqual(stored(), ["Profiles: Work / Api", "Work: Api"]);
    assert.equal(idOf("Profiles", "Work / Api"), copy);
    ctx.profileService.delete(id);
    assert.deepEqual(stored(), []);
  });

  it("drops the copy when the profile moves into the Profiles group, and writes one when it leaves", () => {
    createWork("Api");
    const id = idOf("Work", "Api");
    ctx.profileService.move(id, "Profiles");
    assert.deepEqual(stored(), ["Profiles: Api"]);
    ctx.profileService.move(id, "Work");
    assert.deepEqual(stored(), ["Profiles: Work / Api", "Work: Api"]);
    assert.deepEqual(listed(), ["Work: Api"]);
  });

  it("follows the CLI's workspace and group commands", () => {
    createWork("Api", "Web");
    ctx.groupService.delete("Work", "Api");
    assert.deepEqual(stored(), ["Profiles: Work / Web", "Work: Web"]);
    ctx.workspaceService.delete("Work");
    assert.deepEqual(stored(), []);
  });

  it("writes setting changes to the copy", () => {
    createWork("Api");
    ctx.profileService.update(idOf("Work", "Api"), { defaultCwd: "/new" });
    const copy = idOf("Profiles", "Work / Api");
    assert.equal(ctx.groupLayoutService.get(workspaceIdOf(copy), copy)?.defaultCwd, "/new");
  });

  it("changes nothing when the group change fails", () => {
    createWork("Api");
    ctx.profileGroupService.create("Home");
    const before = stored();
    assert.throws(() => ctx.profileGroupService.rename("Work", "Home"), /already exists/);
    assert.throws(() => ctx.profileGroupService.rename("Work", "x".repeat(200)));
    db.exec(
      `CREATE TRIGGER fail BEFORE UPDATE OF name ON groups BEGIN SELECT RAISE(ABORT, 'no'); END`,
    );
    assert.throws(() => ctx.profileGroupService.rename("Work", "Job"), /no/);
    assert.deepEqual(stored(), before);
    assert.deepEqual(
      ctx.profileGroupService.list().map((g) => g.name),
      ["Work", "Home"],
    );
  });

  it("moves them to a new Profiles group when that group is renamed", () => {
    ctx.profileService.create(ctx.profileGroupService.ensureDefaultGroup().id, "Notes");
    createWork("Api");
    ctx.profileGroupService.rename("Profiles", "Old");
    assert.deepEqual(stored(), ["Old: Notes", "Profiles: Work / Api", "Work: Api"]);
    assert.deepEqual(listed(), ["Old: Notes", "Work: Api"]);
  });

  it("reorders the listed profiles and groups without the hidden ones", () => {
    ctx.profileService.create(ctx.profileGroupService.ensureDefaultGroup().id, "A");
    createWork("Api");
    ctx.profileService.create("Profiles", "B");
    const [a, b] = [idOf("Profiles", "A"), idOf("Profiles", "B")];
    const forest = ctx.profileService.reorder("Profiles", [b, a]);
    assert.deepEqual(
      forest.groups[0]?.profiles.map((p) => p.name),
      ["B", "A"],
    );
    assert.throws(() => ctx.profileService.reorder("Profiles", [b]), /every profile/);
    ctx.profileService.delete(a);
    ctx.profileService.delete(b);
    ctx.profileGroupService.create("Home");
    const ids = ["Home", "Work"].map((name) => ctx.profileGroupService.resolve(name).id);
    assert.deepEqual(
      ctx.profileGroupService.reorder(ids).map((g) => g.name),
      ["Home", "Work"],
    );
  });
});

describe("names that contain the separator or collide", { skip }, () => {
  it("keeps two profiles with the same copy name apart", () => {
    ctx.profileGroupService.create("A");
    ctx.profileGroupService.create("A / B");
    ctx.profileService.create("A", "B / C", { defaultCwd: "/first" });
    ctx.profileService.create("A / B", "C", { defaultCwd: "/second" });
    const copy = idOf("Profiles", "A / B / C");
    ctx.profileService.update(idOf("A / B", "C"), { defaultCwd: "/third" });
    assert.equal(ctx.groupLayoutService.get(workspaceIdOf(copy), copy)?.defaultCwd, "/first");
    ctx.profileGroupService.delete("A / B");
    assert.deepEqual(stored(), ["A: B / C", "Profiles: A / B / C"]);
    assert.deepEqual(listed(), ["A: B / C"]);
  });

  it("renames copies whose new and old names overlap", () => {
    ctx.profileGroupService.create("A");
    ctx.profileService.create("A", "B / C");
    ctx.profileService.create("A", "C");
    ctx.profileGroupService.rename("A", "A / B");
    assert.deepEqual(stored(), [
      "A / B: B / C",
      "A / B: C",
      "Profiles: A / B / B / C",
      "Profiles: A / B / C",
    ]);
    assert.deepEqual(listed(), ["A / B: B / C", "A / B: C"]);
  });

  it("removes a copy whose new name would be too long to read back", () => {
    createWork("p".repeat(100));
    ctx.profileGroupService.rename("Work", "g".repeat(60));
    assert.equal(stored().length, 1);
    assert.equal(listed().length, 1);
  });

  it("creates a profile whose copy name would be too long", () => {
    createWork("p".repeat(125));
    assert.equal(stored().length, 1);
  });
});

describe("real profiles named like a copy", { skip }, () => {
  /** A real "Job / Api" the user keeps in the Profiles group. */
  function createReal(): string {
    const id = ctx.profileService.create(
      ctx.profileGroupService.ensureDefaultGroup().id,
      "Job / Api",
      { defaultCwd: "/mine" },
    ).id;
    openTerminalIn(id, "/mine/open");
    return id;
  }

  function assertUntouched(id: string): void {
    assert.equal(idOf("Profiles", "Job / Api"), id);
    assert.deepEqual(terminalsOf(id), ["/mine/open"]);
    assert.ok(listed().includes("Profiles: Job / Api"));
  }

  it("keeps it listed and unchanged when a group rename gives it a match", () => {
    const real = createReal();
    createWork("Api");
    ctx.profileGroupService.rename("Work", "Job");
    assertUntouched(real);
    assert.deepEqual(stored(), ["Job: Api", "Profiles: Job / Api"]);
    ctx.profileService.update(idOf("Job", "Api"), { defaultCwd: "/other" });
    assertUntouched(real);
    ctx.profileGroupService.delete("Job");
    assertUntouched(real);
  });

  it("keeps it when a matching profile is created, renamed, moved and deleted", () => {
    const real = createReal();
    ctx.profileGroupService.create("Job");
    const id = ctx.profileService.create("Job", "Api").id;
    assertUntouched(real);
    ctx.profileService.update(id, { name: "Web" });
    ctx.profileService.update(id, { name: "Api" });
    assertUntouched(real);
    ctx.profileGroupService.create("Home");
    ctx.profileService.move(id, "Home");
    ctx.profileService.move(id, "Job");
    assertUntouched(real);
    ctx.profileService.delete(id);
    assertUntouched(real);
    assert.deepEqual(stored(), ["Profiles: Job / Api"]);
  });

  it("keeps a profile listed that the user creates next to its match", () => {
    createWork("Api");
    db.prepare(`DELETE FROM groups WHERE id = ?`).run(idOf("Profiles", "Work / Api"));
    ctx.profileService.create("Profiles", "Work / Api");
    assert.deepEqual(listed(), ["Profiles: Work / Api", "Work: Api"]);
  });

  it("treats a copy the user renames as theirs", () => {
    createWork("Api");
    ctx.profileService.update(idOf("Profiles", "Work / Api"), { name: "Mine" });
    ctx.profileGroupService.delete("Work");
    assert.deepEqual(listed(), ["Profiles: Mine"]);
  });

  it("keeps a copy somebody worked in, and lists it once the group is gone", async () => {
    createWork("Api", "Web");
    openTerminalIn(idOf("Profiles", "Work / Api"), "/in-copy");
    await ctx.sessionService.create("Profiles", "Work / Web", "s", { cwd: dir, start: false });
    ctx.profileGroupService.delete("Work");
    assert.deepEqual(listed(), ["Profiles: Work / Api", "Profiles: Work / Web"]);
    assert.deepEqual(terminalsOf(idOf("Profiles", "Work / Api")), ["/in-copy"]);
  });
});

describe("copies from builds that did not record them", { skip }, () => {
  const LONG_AGO = "2026-01-01T00:00:00.000Z";

  it("recognises a copy created together with its profile", () => {
    createWork("Api", "Web");
    // Settings that changed since then do not matter.
    openTerminalIn(idOf("Work", "Api"), "/src");
    asOlderBuild();
    ctx.profileGroupService.rename("Work", "Job");
    assert.deepEqual(listed(), ["Job: Api", "Job: Web"]);
    asOlderBuild();
    ctx.profileGroupService.delete("Job");
    assert.deepEqual(stored(), []);
  });

  it("recognises a later copy when its content is identical", () => {
    createWork("Api");
    createdAt(idOf("Work", "Api"), LONG_AGO);
    asOlderBuild();
    ctx.profileGroupService.delete("Work");
    assert.deepEqual(stored(), []);
  });

  it("leaves a row alone when only its name matches", () => {
    createWork("Api");
    createdAt(idOf("Work", "Api"), LONG_AGO);
    openTerminalIn(idOf("Profiles", "Work / Api"), "/maybe-mine");
    asOlderBuild();
    // Hidden as before while the pair exists, but not written to.
    assert.deepEqual(listed(), ["Work: Api"]);
    ctx.profileService.update(idOf("Work", "Api"), { defaultCwd: "/new" });
    assert.deepEqual(terminalsOf(idOf("Profiles", "Work / Api")), ["/maybe-mine"]);
    ctx.profileGroupService.rename("Work", "Job");
    assert.deepEqual(listed(), ["Job: Api", "Profiles: Work / Api"]);
  });

  it("does not take a row older than the profile for its copy", () => {
    createWork("Api");
    createdAt(idOf("Profiles", "Work / Api"), LONG_AGO);
    asOlderBuild();
    ctx.profileGroupService.delete("Work");
    assert.deepEqual(listed(), ["Profiles: Work / Api"]);
  });

  it("never hides or removes an orphan that is already listed", () => {
    createWork("Api");
    // An older build renamed the group and left the copy behind.
    db.prepare(`UPDATE workspaces SET name = 'Job' WHERE name = 'Work'`).run();
    const orphan = idOf("Profiles", "Work / Api");
    assert.deepEqual(listed(), ["Job: Api", "Profiles: Work / Api"]);
    ctx.profileGroupService.rename("Job", "Work");
    assert.deepEqual(listed(), ["Profiles: Work / Api", "Work: Api"]);
    ctx.profileGroupService.delete("Work");
    assert.equal(idOf("Profiles", "Work / Api"), orphan);
    ctx.profileService.delete(orphan);
    assert.deepEqual(stored(), []);
  });
});

describe("profile lists", { skip }, () => {
  it("leave out copies and the group that only holds them", () => {
    createWork("Api");
    assert.deepEqual(
      ctx.profileGroupService.list().map((g) => [g.name, g.profileCount]),
      [["Work", 1]],
    );
    ctx.profileService.create("Profiles", "Notes");
    assert.deepEqual(
      ctx.profileGroupService.list().map((g) => [g.name, g.profileCount]),
      [
        ["Work", 1],
        ["Profiles", 1],
      ],
    );
  });

  it("create new profiles in a listed group", () => {
    createWork("Api");
    const copy = idOf("Profiles", "Work / Api");
    ctx.groupLayoutService.setLastActiveGroup(workspaceIdOf(copy), copy);
    assert.equal(
      ctx.profileService.defaultGroupIdOrName(),
      ctx.profileGroupService.resolve("Work").id,
    );
  });
});

describe("withoutLegacyCopies", () => {
  function group(id: string, name: string, profiles: [string, string][]): ProfileGroupNode {
    return {
      id,
      name,
      profileCount: profiles.length,
      updatedAt: null,
      profiles: profiles.map(([profileId, profileName]) => ({
        id: profileId,
        name: profileName,
        workspaceId: id,
      })) as ProfileInfo[],
    };
  }

  function forest(
    groups: ProfileGroupNode[],
    lastActiveGroupId: string | null,
    lastActiveProfileId: string | null,
    lastActiveByGroup: Record<string, string> = {},
  ): ProfileForest {
    return { groups, lastActiveGroupId, lastActiveProfileId, lastActiveByGroup };
  }

  const names = (f: ProfileForest) => f.groups.map((g) => g.name);

  it("keeps the Profiles group when it is the only one", () => {
    const input = forest([group("p", "Profiles", [["p1", "Notes"]])], "p", "p1");
    assert.equal(withoutLegacyCopies(input, new Map()), input);
  });

  it("drops the group when it only holds copies and opens the source instead", () => {
    const input = forest(
      [
        group("w", "Work", [
          ["r1", "Api"],
          ["r2", "Web"],
        ]),
        group("p", "Profiles", [
          ["c1", "Work / Api"],
          ["c2", "Work / Web"],
        ]),
      ],
      "p",
      "c2",
      { p: "c2", w: "r1" },
    );
    const visible = withoutLegacyCopies(
      input,
      new Map([
        ["c1", "r1"],
        ["c2", "r2"],
      ]),
    );
    assert.deepEqual(names(visible), ["Work"]);
    assert.equal(visible.lastActiveGroupId, "w");
    assert.equal(visible.lastActiveProfileId, "r2");
    assert.deepEqual(visible.lastActiveByGroup, { w: "r1" });
    assert.deepEqual(visible.copySources, { c1: "r1", c2: "r2" });
  });

  it("keeps profiles that live only in the Profiles group", () => {
    const visible = withoutLegacyCopies(
      forest(
        [
          group("w", "Work", [["r1", "Api"]]),
          group("p", "Profiles", [
            ["c1", "Work / Api"],
            ["n", "Notes"],
          ]),
        ],
        "p",
        "n",
        { p: "c1" },
      ),
      new Map([["c1", "r1"]]),
    );
    assert.deepEqual(
      visible.groups[1]?.profiles.map((p) => p.name),
      ["Notes"],
    );
    assert.equal(visible.groups[1].profileCount, 1);
    assert.equal(visible.lastActiveProfileId, "n");
    assert.deepEqual(visible.lastActiveByGroup, { p: "n" });
  });

  it("hides an empty Profiles group once another group exists", () => {
    const visible = withoutLegacyCopies(
      forest([group("p", "Profiles", []), group("w", "Work", [["r1", "Api"]])], "p", null),
      new Map(),
    );
    assert.deepEqual(names(visible), ["Work"]);
    assert.equal(visible.lastActiveGroupId, "w");
    assert.equal(visible.lastActiveProfileId, "r1");
  });
});
