import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { LocalUsageNotFoundError } from "../local-sqlite.js";
import { createCodexUsageAccumulator } from "../codex-session-usage.js";
import { createCursorUsageAccumulator } from "../cursor-session-usage.js";
import { listedMessageCostUsd, type TokenCounts } from "../listed-model-price.js";
import { fetchCodexConversationUsage, fetchCursorConversationUsage } from "./conversation-local.js";
import { summarizeLocalUsage, windowStartMs, type LocalUsageRecord } from "./local-usage.js";

const root = mkdtempSync(join(tmpdir(), "aishelf-conv-usage-"));
after(() => rmSync(root, { recursive: true, force: true }));

const CODEX_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CURSOR_ID = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";

describe("fetchCodexConversationUsage", () => {
  it("turns a rollout into a local cost snapshot", async () => {
    const home = join(root, "codex");
    const dir = join(home, "sessions", "2026", "12", "07");
    mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 1000,
            cached_input_tokens: 0,
            output_tokens: 100,
            total_tokens: 1100,
          },
        },
      },
    });
    const meta = JSON.stringify({ type: "session_meta", payload: { model: "gpt-5.3-codex" } });
    writeFileSync(join(dir, `rollout-2026-12-07T00-00-00-${CODEX_ID}.jsonl`), `${meta}\n${line}\n`);
    const result = await fetchCodexConversationUsage(30, home);
    assert.ok((result.totalCostUsd ?? 0) > 0);
    assert.equal(result.totalInputTokens, 1000);
    assert.equal(result.totalOutputTokens, 100);
  });

  it("throws when the home has no rollouts", async () => {
    await assert.rejects(
      () => fetchCodexConversationUsage(7, join(root, "empty-codex")),
      LocalUsageNotFoundError,
    );
  });
});

describe("fetchCursorConversationUsage", () => {
  it("prices a chat store when the transcript has no usage", async () => {
    const cursorRoot = join(root, "cursor");
    const storeDir = join(cursorRoot, "chats", "bucket", CURSOR_ID);
    mkdirSync(storeDir, { recursive: true });
    const db = new DatabaseSync(join(storeDir, "store.db"));
    db.exec("CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB)");
    db.prepare("INSERT INTO blobs (id, data) VALUES (?, ?)").run(
      "a",
      Buffer.from(
        JSON.stringify({
          id: "gen-1",
          model: "composer-2.5",
          usage: { inputTokens: 1000, outputTokens: 100 },
        }),
      ),
    );
    db.close();
    const result = await fetchCursorConversationUsage(30, cursorRoot);
    assert.equal(result.totalCostUsd, 0.00075);
    assert.equal(result.totalInputTokens, 1000);
    assert.equal(result.totalOutputTokens, 100);
  });
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function uuid(n: number): string {
  return `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
}

function writeAt(path: string, text: string, mtimeMs: number): void {
  writeFileSync(path, text);
  utimesSync(path, mtimeMs / 1000, mtimeMs / 1000);
}

/** A rollout whose cumulative total grows by an odd amount at each time. */
function rollout(times: readonly (number | null)[], model = "gpt-5.3-codex", from = 0): string {
  const lines = [JSON.stringify({ type: "session_meta", payload: { model } })];
  times.forEach((time, i) => {
    const n = from + i + 1;
    lines.push(
      JSON.stringify({
        ...(time === null ? {} : { timestamp: new Date(time).toISOString() }),
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 1013 * n,
              cached_input_tokens: 307 * n,
              output_tokens: 101 * n,
              total_tokens: 1114 * n,
            },
          },
        },
      }),
      JSON.stringify({ type: "response_item", payload: { text: 'said "token_count" 天氣' } }),
    );
  });
  return `${lines.join("\n")}\n`;
}

function record(usage: TokenCounts, model: string, timestampMs: number): LocalUsageRecord {
  return {
    timestampMs,
    costUsd: listedMessageCostUsd(model, usage) ?? 0,
    inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
    model,
  };
}

/** The straightforward way: parse every file in full, then apply the window. */
function fullParse(dir: string, days: number) {
  const records: LocalUsageRecord[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const acc = createCodexUsageAccumulator();
    acc.addText(readFileSync(path, "utf8"));
    for (const event of acc.events()) {
      records.push(record(event.usage, event.model, event.timestampMs || statSync(path).mtimeMs));
    }
  }
  return summarizeLocalUsage(records, days);
}

function codexDir(name: string): { home: string; dir: string; file: (n: number) => string } {
  const home = join(root, name);
  const dir = join(home, "sessions", "2026", "12", "07");
  mkdirSync(dir, { recursive: true });
  return {
    home,
    dir,
    file: (n) => join(dir, `rollout-2026-12-07T00-00-00-${uuid(n)}.jsonl`),
  };
}

describe("fetchCodexConversationUsage over many files", () => {
  it("equals a full parse across day boundaries, for every window", async () => {
    const { home, dir, file } = codexDir("codex-equal");
    const start = windowStartMs(7);
    const now = Date.now();
    // Straddles the window start; the earlier totals decide the later deltas.
    const straddling = [start - 2 * DAY, start - 1, start, start + 1, start + DAY - 1, start + DAY];
    writeAt(file(1), rollout(straddling), start + DAY);
    // Ends just before the window, just inside it, and long before it.
    writeAt(file(2), rollout([start - HOUR, start - 1], "gpt-5.5"), start - 1);
    writeAt(file(3), rollout([start - 40 * DAY, now - 1000], "gpt-5.4"), now);
    writeAt(file(4), rollout([start - 40 * DAY, start - 39 * DAY]), start - 39 * DAY);
    // No timestamps: these events count at the file's mtime.
    writeAt(file(5), rollout([null, null], "gpt-5.5"), start + 5);
    writeAt(file(6), rollout([null, null], "gpt-5.5"), start - 5);
    writeAt(file(7), "not json\n{\n", now);
    for (const days of [1, 2, 7, 8, 9, 30, 90]) {
      assert.deepEqual(await fetchCodexConversationUsage(days, home), fullParse(dir, days));
    }
    assert.ok((await fetchCodexConversationUsage(7, home)).totalCostUsd);
  });

  it("follows an append, a truncation, and a deletion", async () => {
    const { home, dir, file } = codexDir("codex-changes");
    const now = Date.now();
    writeAt(file(1), rollout([now - 3 * HOUR, now - 2 * HOUR]), now - 2 * HOUR);
    writeAt(file(2), rollout([now - 5 * HOUR], "gpt-5.5"), now - 5 * HOUR);
    const check = async (): Promise<number> => {
      const result = await fetchCodexConversationUsage(7, home);
      assert.deepEqual(result, fullParse(dir, 7));
      return result.totalInputTokens ?? 0;
    };
    assert.equal(await check(), 3 * 1013);
    appendFileSync(file(1), rollout([now - HOUR], "gpt-5.3-codex", 2));
    assert.equal(await check(), 4 * 1013);
    // Half-written last line, then the rest of it.
    const next = rollout([now], "gpt-5.3-codex", 3);
    appendFileSync(file(1), next.slice(0, 250));
    assert.equal(await check(), 4 * 1013);
    appendFileSync(file(1), next.slice(250));
    assert.equal(await check(), 5 * 1013);
    writeFileSync(file(1), rollout([now]));
    assert.equal(await check(), 2 * 1013);
    rmSync(file(1));
    assert.equal(await check(), 1013);
    rmSync(file(2));
    await assert.rejects(fetchCodexConversationUsage(7, home), LocalUsageNotFoundError);
  });

  it("tells an empty period from no usage at all", async () => {
    const { home, file } = codexDir("codex-old");
    const old = Date.now() - 60 * DAY;
    writeAt(file(1), `${JSON.stringify({ type: "session_meta", payload: {} })}\n`, old);
    await assert.rejects(fetchCodexConversationUsage(7, home), LocalUsageNotFoundError);
    writeAt(file(2), rollout([old]), old - DAY);
    const result = await fetchCodexConversationUsage(7, home);
    assert.deepEqual(result, summarizeLocalUsage([], 7));
  });

  it("shares one scan between identical requests", async () => {
    const { home, dir, file } = codexDir("codex-shared");
    const now = Date.now();
    for (let n = 1; n <= 20; n++) writeAt(file(n), rollout([now - n * HOUR]), now);
    const first = fetchCodexConversationUsage(7, home);
    const other = fetchCodexConversationUsage(30, home);
    assert.equal(fetchCodexConversationUsage(7, home), first);
    assert.deepEqual(await first, fullParse(dir, 7));
    assert.deepEqual(await other, fullParse(dir, 30));
  });
});

describe("fetchCursorConversationUsage over many files", () => {
  const usageLine = (id: string, time: number | null, input: number): string =>
    `${JSON.stringify({
      id,
      model: "composer-2.5",
      ...(time === null ? {} : { timestamp: new Date(time).toISOString() }),
      usage: { input_tokens: input, output_tokens: 7 },
    })}\n`;

  function cursorDirs(name: string) {
    const base = join(root, name);
    return {
      base,
      session: (n: number) => {
        const dir = join(base, "projects", "slug", "agent-transcripts", uuid(n));
        mkdirSync(join(dir, "subagents"), { recursive: true });
        return { main: join(dir, `${uuid(n)}.jsonl`), sub: join(dir, "subagents", "a.jsonl") };
      },
      store: (n: number, lines: string[], mtimeMs: number) => {
        const dir = join(base, "chats", "bucket", uuid(n));
        mkdirSync(dir, { recursive: true });
        const path = join(dir, "store.db");
        const db = new DatabaseSync(path);
        db.exec("CREATE TABLE IF NOT EXISTS blobs (id TEXT PRIMARY KEY, data BLOB)");
        for (const line of lines) {
          db.prepare("INSERT INTO blobs VALUES (?, ?)").run(line, Buffer.from(line));
        }
        db.close();
        utimesSync(path, mtimeMs / 1000, mtimeMs / 1000);
        return path;
      },
    };
  }

  function expected(sessions: { texts: string[]; mtimeMs: number }[], days: number) {
    const records = sessions.flatMap(({ texts, mtimeMs }) => {
      const acc = createCursorUsageAccumulator();
      for (const text of texts) acc.addText(text);
      const hits = acc.hits();
      if (hits.every((hit) => hit.timestampMs > 0)) {
        return hits.map((hit) => record(hit.usage, hit.model, hit.timestampMs));
      }
      // One event without a time puts the whole conversation at the file's mtime.
      const total = acc.summary();
      const all = record(total, total.models[0] ?? "", mtimeMs);
      return [{ ...all, costUsd: total.costUsd ?? 0 }];
    });
    return summarizeLocalUsage(records, days);
  }

  it("reads transcripts, subagents, and stores that can reach the window", async () => {
    const { base, session, store } = cursorDirs("cursor-many");
    const now = Date.now();
    const old = now - 40 * DAY;
    const one = session(1);
    writeAt(one.main, usageLine("a", now - 2 * DAY, 1000), now - 2 * DAY);
    writeAt(one.sub, usageLine("b", now - DAY, 200), now - DAY);
    // Only the subagent, or only the store, was written lately.
    const two = session(2);
    writeAt(two.main, usageLine("c", old, 5000), old);
    writeAt(two.sub, usageLine("d", now - HOUR, 30), now - HOUR);
    writeAt(session(3).main, '{"role":"user"}\n', old);
    store(3, [usageLine("e", now - HOUR, 4)], now - HOUR);
    writeAt(session(4).main, usageLine("f", null, 9000), old);
    store(5, [usageLine("g", null, 60)], now - 3 * DAY);
    const sessions = [
      {
        texts: [usageLine("a", now - 2 * DAY, 1000), usageLine("b", now - DAY, 200)],
        mtimeMs: now,
      },
      { texts: [usageLine("c", old, 5000), usageLine("d", now - HOUR, 30)], mtimeMs: old },
      { texts: [usageLine("e", now - HOUR, 4)], mtimeMs: old },
      { texts: [usageLine("f", null, 9000)], mtimeMs: old },
      { texts: [usageLine("g", null, 60)], mtimeMs: now - 3 * DAY },
    ];
    for (const days of [2, 7, 90]) {
      assert.deepEqual(await fetchCursorConversationUsage(days, base), expected(sessions, days));
    }
    assert.equal((await fetchCursorConversationUsage(7, base)).totalInputTokens, 1294);
  });

  it("sees a write that only touched the store's WAL", async () => {
    const { base, store } = cursorDirs("cursor-wal");
    const now = Date.now();
    const old = now - 40 * DAY;
    const path = store(1, [usageLine("a", old, 10)], old);
    assert.equal((await fetchCursorConversationUsage(7, base)).totalInputTokens, 0);
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA wal_autocheckpoint = 0");
    utimesSync(path, old / 1000, old / 1000);
    const line = usageLine("b", now, 20);
    db.prepare("INSERT INTO blobs VALUES (?, ?)").run("b", Buffer.from(line));
    try {
      assert.equal((await fetchCursorConversationUsage(7, base)).totalInputTokens, 20);
    } finally {
      db.close();
    }
  });
});
