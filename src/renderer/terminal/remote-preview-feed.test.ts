import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RemoteTerminalPreview } from "../../shared/remote-protocol";
import { REMOTE_PREVIEW_INTERVAL_MS, RemotePreviewFeed } from "./remote-preview-feed";

class FakeClock {
  time = 0;
  private timers: Array<{ at: number; fn: () => void }> = [];

  now = (): number => this.time;
  setTimer = (fn: () => void, ms: number): unknown => {
    const timer = { at: this.time + ms, fn };
    this.timers.push(timer);
    return timer;
  };
  clearTimer = (handle: unknown): void => {
    this.timers = this.timers.filter((t) => t !== handle);
  };
  get pending(): number {
    return this.timers.length;
  }
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const next = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers = this.timers.filter((t) => t !== next);
      this.time = next.at;
      next.fn();
    }
    this.time = end;
  }
}

function preview(text: string): RemoteTerminalPreview {
  return { cols: 80, lines: [[[text, null, null]]] };
}

function setup() {
  const clock = new FakeClock();
  const feed = new RemotePreviewFeed(clock);
  const screens = new Map<string, string>();
  const reads: string[] = [];
  let notified = 0;
  feed.subscribe(() => {
    notified += 1;
  });
  const add = (sessionId: string, text: string) => {
    screens.set(sessionId, text);
    return feed.register(sessionId, () => {
      reads.push(sessionId);
      return preview(screens.get(sessionId) ?? "");
    });
  };
  return {
    clock,
    feed,
    screens,
    reads,
    add,
    notified: () => notified,
  };
}

describe("RemotePreviewFeed", () => {
  it("reads nothing while it is off", () => {
    const { clock, feed, reads, add, notified } = setup();
    add("a", "one");
    feed.markDirty("a");
    clock.advance(10_000);
    assert.deepEqual(reads, []);
    assert.equal(clock.pending, 0);
    assert.equal(feed.get("a"), undefined);
    assert.equal(notified(), 0);
  });

  it("reads every terminal once it is switched on", () => {
    const { clock, feed, add, notified } = setup();
    add("a", "one");
    add("b", "two");
    feed.setEnabled(true);
    assert.equal(feed.get("a"), undefined, "never inside the caller");
    clock.advance(0);
    assert.deepEqual(feed.get("a"), preview("one"));
    assert.deepEqual(feed.get("b"), preview("two"));
    assert.equal(notified(), 1);
  });

  it("reads a busy terminal once per interval", () => {
    const { clock, feed, screens, reads, add, notified } = setup();
    add("a", "one");
    feed.setEnabled(true);
    clock.advance(0);
    reads.length = 0;

    for (let i = 0; i < 50; i++) {
      screens.set("a", `write ${i}`);
      feed.markDirty("a");
      clock.advance(10);
    }
    assert.deepEqual(reads, []);
    clock.advance(REMOTE_PREVIEW_INTERVAL_MS);
    assert.deepEqual(reads, ["a"]);
    assert.deepEqual(feed.get("a"), preview("write 49"));
    assert.equal(notified(), 2);
  });

  it("stays quiet when nothing is written", () => {
    const { clock, feed, reads, add } = setup();
    add("a", "one");
    feed.setEnabled(true);
    clock.advance(0);
    reads.length = 0;
    clock.advance(60_000);
    assert.deepEqual(reads, []);
    assert.equal(clock.pending, 0);
  });

  it("does not notify when a write left the screen as it was", () => {
    const { clock, feed, reads, add, notified } = setup();
    add("a", "one");
    feed.setEnabled(true);
    clock.advance(0);
    feed.markDirty("a");
    clock.advance(REMOTE_PREVIEW_INTERVAL_MS);
    assert.deepEqual(reads, ["a", "a"]);
    assert.equal(notified(), 1);
  });

  it("reads only the terminals that changed", () => {
    const { clock, feed, screens, reads, add } = setup();
    add("a", "one");
    add("b", "two");
    feed.setEnabled(true);
    clock.advance(0);
    reads.length = 0;
    screens.set("b", "three");
    feed.markDirty("b");
    clock.advance(REMOTE_PREVIEW_INTERVAL_MS);
    assert.deepEqual(reads, ["b"]);
  });

  it("picks up a terminal that mounts later", () => {
    const { clock, feed, add, notified } = setup();
    feed.setEnabled(true);
    add("a", "one");
    clock.advance(0);
    assert.deepEqual(feed.get("a"), preview("one"));
    assert.equal(notified(), 1);
  });

  it("forgets a terminal that unmounts and says so", () => {
    const { clock, feed, add, notified } = setup();
    const remove = add("a", "one");
    feed.setEnabled(true);
    clock.advance(0);
    remove();
    assert.equal(feed.get("a"), undefined);
    clock.advance(REMOTE_PREVIEW_INTERVAL_MS);
    assert.equal(notified(), 2);
    feed.markDirty("a");
    assert.equal(clock.pending, 0);
  });

  it("leaves a remounted terminal alone when the old one unregisters", () => {
    const { clock, feed, add } = setup();
    const removeOld = add("a", "old");
    feed.setEnabled(true);
    clock.advance(0);
    add("a", "new");
    removeOld();
    clock.advance(REMOTE_PREVIEW_INTERVAL_MS);
    assert.deepEqual(feed.get("a"), preview("new"));
  });

  it("drops every preview when it is switched off", () => {
    const { clock, feed, reads, add, notified } = setup();
    add("a", "one");
    feed.setEnabled(true);
    clock.advance(0);
    feed.markDirty("a");
    feed.setEnabled(false);
    assert.equal(feed.get("a"), undefined);
    assert.equal(notified(), 2);
    assert.equal(clock.pending, 0);
    reads.length = 0;
    clock.advance(10_000);
    assert.deepEqual(reads, []);
  });
});
