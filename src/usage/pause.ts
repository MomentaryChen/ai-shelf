import { setImmediate as nextTurn } from "node:timers/promises";

/**
 * For long work on the Electron main process: call the returned function between
 * small steps. It gives the event loop a turn once a slice has run long enough.
 */
export function createPauser(sliceMs = 8): () => Promise<void> {
  let sliceStart = performance.now();
  return async () => {
    if (performance.now() - sliceStart < sliceMs) return;
    await nextTurn();
    sliceStart = performance.now();
  };
}
