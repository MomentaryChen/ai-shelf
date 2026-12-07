/** Per-session jump into a mounted terminal, registered by EmbeddedTerminal. */

export interface OutputJumpHit {
  line: number;
  col: number;
  size: number;
  lineText: string;
  lineCount: number;
}

type JumpFn = (hit: OutputJumpHit) => boolean;

const jumps = new Map<string, JumpFn>();

export function registerOutputJump(sessionId: string, jump: JumpFn): () => void {
  jumps.set(sessionId, jump);
  return () => {
    if (jumps.get(sessionId) === jump) jumps.delete(sessionId);
  };
}

export function getOutputJump(sessionId: string): JumpFn | undefined {
  return jumps.get(sessionId);
}

/**
 * Scroll the mounted terminal onto the hit. Later attempts cover the profile
 * switch unparking the pane, xterm's refit, and a terminal that mounts late.
 */
export function scheduleOutputJump(sessionId: string, hit: OutputJumpHit): void {
  const run = () => {
    jumps.get(sessionId)?.(hit);
  };
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const ready = jumps.has(sessionId);
      run();
      // Unparking refits xterm and can move the viewport back.
      window.setTimeout(run, 80);
      if (!ready) window.setTimeout(run, 400);
    });
  });
}
