/** Pure helpers for the remote access settings section. No DOM, no Electron. */

/** `m:ss` left on a pairing code. Rounds up so the last second reads 0:01, not 0:00. */
export function formatPairingCountdown(msLeft: number): string {
  const total = Math.max(0, Math.ceil(msLeft / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export type RelativeTimeUnit = "second" | "minute" | "hour" | "day";

/**
 * Value and unit for `Intl.RelativeTimeFormat`, negative for the past.
 * Null once the gap reaches 30 days: show a date instead.
 */
export function relativeTimeParts(
  timestamp: number,
  now: number,
): { value: number; unit: RelativeTimeUnit } | null {
  const diff = (timestamp - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return { value: Math.round(diff), unit: "second" };
  if (abs < 3600) return { value: Math.round(diff / 60), unit: "minute" };
  if (abs < 86400) return { value: Math.round(diff / 3600), unit: "hour" };
  if (abs < 86400 * 30) return { value: Math.round(diff / 86400), unit: "day" };
  return null;
}

/**
 * The HTTPS origin in what the user typed, or null when it is not one.
 * A path, query or trailing slash is dropped: the pairing URL is built from the origin.
 */
export function parseHttpsOrigin(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !url.hostname) return null;
  if (url.username || url.password) return null;
  return url.origin;
}

/** First device that was not in the list when the pairing dialog opened. */
export function findNewDevice<T extends { id: string }>(
  knownIds: ReadonlySet<string>,
  devices: readonly T[],
): T | null {
  return devices.find((d) => !knownIds.has(d.id)) ?? null;
}
