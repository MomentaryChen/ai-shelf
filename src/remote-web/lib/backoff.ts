export const RECONNECT_BASE_MS = 500;
export const RECONNECT_CAP_MS = 15_000;

/**
 * Delay before reconnect attempt number `attempt` (0 for the first retry).
 * Exponential up to the cap, with the upper half randomised so several phones
 * do not all hit the desktop in the same instant after it wakes.
 */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const step = Math.max(0, Math.floor(Number.isFinite(attempt) ? attempt : 0));
  // 2 ** 30 already exceeds the cap by far; keep the exponent bounded anyway.
  const ceiling = Math.min(RECONNECT_CAP_MS, RECONNECT_BASE_MS * 2 ** Math.min(step, 30));
  const jitter = Math.min(1, Math.max(0, random()));
  return Math.round(ceiling / 2 + (ceiling / 2) * jitter);
}
