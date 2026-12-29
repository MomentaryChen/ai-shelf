import type { RemoteTerminalPreview } from "../../shared/remote-protocol";

/** A terminal's preview is read again at most this often. */
export const REMOTE_PREVIEW_INTERVAL_MS = 2000;

export interface RemotePreviewFeedClock {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

type ReadPreview = () => RemoteTerminalPreview | null;

/**
 * Previews of the terminals this window has an xterm for. A terminal registers
 * a reader and says when its screen changed; nothing is read until the feed is
 * on, and then every changed terminal is read in one pass per interval.
 */
export class RemotePreviewFeed {
  private readonly sources = new Map<string, ReadPreview>();
  private readonly dirty = new Set<string>();
  /** Session id → the preview last read and its JSON, to tell a real change. */
  private readonly previews = new Map<string, { preview: RemoteTerminalPreview; json: string }>();
  private readonly listeners = new Set<() => void>();
  private enabled = false;
  private timer: unknown = null;
  private lastFlushAt = Number.NEGATIVE_INFINITY;
  /** A preview went away since the last pass. */
  private removed = false;

  constructor(private readonly clock: RemotePreviewFeedClock) {}

  /** An xterm exists for the session. Returns the call that takes it away again. */
  register(sessionId: string, read: ReadPreview): () => void {
    this.sources.set(sessionId, read);
    this.markDirty(sessionId);
    return () => {
      if (this.sources.get(sessionId) !== read) return;
      this.sources.delete(sessionId);
      this.dirty.delete(sessionId);
      if (!this.previews.delete(sessionId)) return;
      this.removed = true;
      this.schedule();
    };
  }

  /** The session's screen may show something else now. Cheap enough for every write. */
  markDirty(sessionId: string): void {
    if (!this.enabled || !this.sources.has(sessionId)) return;
    this.dirty.add(sessionId);
    this.schedule();
  }

  /** Off, nothing is read and no preview is kept. */
  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    if (enabled) {
      for (const sessionId of this.sources.keys()) this.dirty.add(sessionId);
      if (this.dirty.size > 0) this.schedule();
      return;
    }
    if (this.timer !== null) this.clock.clearTimer(this.timer);
    this.timer = null;
    this.dirty.clear();
    this.removed = false;
    const had = this.previews.size > 0;
    this.previews.clear();
    if (had) this.notify();
  }

  get(sessionId: string): RemoteTerminalPreview | undefined {
    return this.previews.get(sessionId)?.preview;
  }

  /** Called after a pass in which some preview changed, appeared or went away. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private schedule(): void {
    if (!this.enabled || this.timer !== null) return;
    const wait = this.lastFlushAt + REMOTE_PREVIEW_INTERVAL_MS - this.clock.now();
    // Never read inside the caller: that is xterm's own write callback.
    this.timer = this.clock.setTimer(
      () => {
        this.timer = null;
        this.flush();
      },
      Math.max(0, wait),
    );
  }

  private flush(): void {
    this.lastFlushAt = this.clock.now();
    let changed = this.removed;
    this.removed = false;
    for (const sessionId of this.dirty) {
      const preview = this.sources.get(sessionId)?.() ?? null;
      if (!preview) {
        if (this.previews.delete(sessionId)) changed = true;
        continue;
      }
      const json = JSON.stringify(preview);
      if (this.previews.get(sessionId)?.json === json) continue;
      this.previews.set(sessionId, { preview, json });
      changed = true;
    }
    this.dirty.clear();
    if (changed) this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/** The one feed of this window: EmbeddedTerminal fills it, ChatTab sends it on. */
export const remotePreviewFeed = new RemotePreviewFeed({
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});
