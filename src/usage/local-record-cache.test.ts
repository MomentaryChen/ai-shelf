import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LocalRecordCache, type LocalRecordSource } from "./local-record-cache.js";

interface FakeSource extends LocalRecordSource {
  reads: number;
}

function fake(key: string, count: number, opts: { signature?: string; complete?: boolean } = {}) {
  const source: FakeSource = {
    key,
    signature: opts.signature ?? "1",
    newestMs: 0,
    reads: 0,
    read: async () => {
      source.reads += 1;
      await Promise.resolve();
      const record = { timestampMs: 1, costUsd: 0, inputTokens: 1, outputTokens: 0 };
      return {
        records: Array.from({ length: count }, () => record),
        complete: opts.complete ?? true,
      };
    },
  };
  return source;
}

async function scan(cache: LocalRecordCache, sources: FakeSource[]): Promise<void> {
  const id = cache.beginScan(sources);
  for (const source of sources) await cache.get(source, id);
}

describe("LocalRecordCache", () => {
  it("reads a source again only when its signature changes", async () => {
    const cache = new LocalRecordCache(100);
    const a = fake("a", 3);
    await scan(cache, [a]);
    await scan(cache, [a]);
    assert.equal(a.reads, 1);
    const changed = fake("a", 4, { signature: "2" });
    await scan(cache, [changed]);
    assert.equal(changed.reads, 1);
    assert.equal(cache.size, 1);
  });

  it("drops sources that are gone", async () => {
    const cache = new LocalRecordCache(100);
    await scan(cache, [fake("a", 1), fake("b", 1)]);
    assert.equal(cache.size, 2);
    cache.beginScan([fake("b", 1)]);
    assert.equal(cache.size, 1);
  });

  it("stays within its bound and keeps what the current scan used", async () => {
    const cache = new LocalRecordCache(10);
    const sources = [fake("a", 3), fake("b", 3), fake("c", 3)];
    await scan(cache, sources);
    assert.equal(cache.size, 2);
    await scan(cache, sources);
    assert.deepEqual(
      sources.map((source) => source.reads),
      [1, 1, 2],
    );
  });

  it("makes room by dropping what earlier scans used", async () => {
    const cache = new LocalRecordCache(10);
    const [a, b, c] = [fake("a", 3), fake("b", 3), fake("c", 3)];
    await scan(cache, [a, b]);
    const id = cache.beginScan([a, b, c]);
    await cache.get(c, id);
    await cache.get(b, id);
    await cache.get(a, id);
    assert.deepEqual([a.reads, b.reads, c.reads], [2, 1, 1]);
  });

  it("does not keep a read that failed", async () => {
    const cache = new LocalRecordCache(100);
    const a = fake("a", 0, { complete: false });
    await scan(cache, [a]);
    await scan(cache, [a]);
    assert.equal(a.reads, 2);
  });

  it("shares one read between overlapping scans", async () => {
    const cache = new LocalRecordCache(100);
    const a = fake("a", 2);
    const [first, second] = [cache.beginScan([a]), cache.beginScan([a])];
    const results = await Promise.all([cache.get(a, first), cache.get(a, second)]);
    assert.equal(a.reads, 1);
    assert.equal(results[0], results[1]);
  });
});
