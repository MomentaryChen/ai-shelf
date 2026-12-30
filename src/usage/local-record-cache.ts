import type { LocalUsageRecord } from "./providers/local-usage.js";

/** One transcript, chat store, or session: whatever is parsed as a unit. */
export interface LocalRecordSource {
  /** Stable id, normally the main file's path. */
  key: string;
  /** Changes whenever any file behind the source changes. */
  signature: string;
  /** Latest write to any file behind the source. */
  newestMs: number;
  read: () => Promise<LocalRecordRead>;
}

export interface LocalRecordRead {
  records: LocalUsageRecord[];
  /** False when a file could not be read. Not cached, so the next scan tries again. */
  complete: boolean;
}

interface Entry {
  signature: string;
  records: LocalUsageRecord[];
  lastScan: number;
}

/** An entry with no records still takes some memory. */
function weightOf(records: readonly LocalUsageRecord[]): number {
  return records.length + 1;
}

/**
 * Parsed records per source, kept until the source's signature changes.
 * Bounded by record count; the sources unused for longest are dropped first.
 */
export class LocalRecordCache {
  /** Least recently used first. */
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, Promise<LocalRecordRead>>();
  private weight = 0;
  private scan = 0;

  constructor(private readonly maxWeight: number) {}

  get size(): number {
    return this.entries.size;
  }

  /** Start a scan over `sources`. Entries for anything else (deleted files) are dropped. */
  beginScan(sources: readonly LocalRecordSource[]): number {
    const live = new Set(sources.map((source) => source.key));
    for (const key of [...this.entries.keys()]) {
      if (!live.has(key)) this.drop(key);
    }
    this.scan += 1;
    return this.scan;
  }

  async get(source: LocalRecordSource, scan: number): Promise<readonly LocalUsageRecord[]> {
    const hit = this.entries.get(source.key);
    if (hit?.signature === source.signature) {
      hit.lastScan = Math.max(hit.lastScan, scan);
      this.entries.delete(source.key);
      this.entries.set(source.key, hit);
      return hit.records;
    }

    // Scans for different windows can overlap; they share one parse per source.
    const pendingKey = `${source.key}\n${source.signature}`;
    const running = this.pending.get(pendingKey);
    if (running) return (await running).records;
    const reading = source.read();
    this.pending.set(pendingKey, reading);
    try {
      const { records, complete } = await reading;
      if (complete) this.store(source, records, scan);
      return records;
    } finally {
      this.pending.delete(pendingKey);
    }
  }

  private store(source: LocalRecordSource, records: LocalUsageRecord[], scan: number): void {
    this.drop(source.key);
    const weight = weightOf(records);
    for (const [key, entry] of this.entries) {
      if (this.weight + weight <= this.maxWeight) break;
      // Dropping what this scan just used would make the next scan parse everything again.
      if (entry.lastScan >= scan) return;
      this.drop(key);
    }
    if (this.weight + weight > this.maxWeight) return;
    this.entries.set(source.key, { signature: source.signature, records, lastScan: scan });
    this.weight += weight;
  }

  private drop(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.weight -= weightOf(entry.records);
  }
}
