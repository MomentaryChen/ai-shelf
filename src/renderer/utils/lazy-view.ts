import { createElement, lazy, type ComponentType } from "react";

/** Puts a fresh `lazy()` in place of each one whose import was rejected. */
const renewals = new Set<() => void>();

/** Chromium's message for an `import()` whose file, or one it needs, could not be fetched. */
const FAILED_IMPORT = /Failed to fetch dynamically imported module: (\S+)/;

export function isFailedImport(error: unknown): boolean {
  return error instanceof Error && FAILED_IMPORT.test(error.message);
}

/**
 * Where to import a chunk from after `error`. The browser remembers a failed import
 * for each URL as long as the page lives, so only another URL is fetched again.
 * Null when the error names no file of this app.
 */
export function retryImportUrl(error: unknown, attempt: number, origin: string): string | null {
  const failed = error instanceof Error ? FAILED_IMPORT.exec(error.message)?.[1] : undefined;
  if (!failed || !URL.canParse(failed)) return null;
  const url = new URL(failed);
  if (url.origin !== origin) return null;
  url.search = `?retry=${String(attempt)}`;
  return url.href;
}

/**
 * `lazy()` whose failed import can be tried again. React keeps the rejection of a
 * lazy component for good, so rendering it again would only repeat the old error:
 * `renewFailedViews` swaps in a new one, which imports again.
 *
 * It is not swapped on failure by itself, as React renders a second time before it
 * gives up and would then load, fail and swap forever.
 */
export function lazyView<M, P extends object>(
  load: () => Promise<M>,
  pick: (module: M) => ComponentType<P>,
): ComponentType<P> {
  let failures = 0;
  let lastError: unknown;
  const loadAgain = (): Promise<M> => {
    const url =
      failures > 0 ? retryImportUrl(lastError, failures, globalThis.location?.origin ?? "") : null;
    return url ? (import(/* @vite-ignore */ url) as Promise<M>) : load();
  };
  const create = () =>
    lazy(async () => {
      try {
        return { default: pick(await loadAgain()) };
      } catch (error) {
        failures += 1;
        lastError = error;
        renewals.add(renew);
        throw error;
      }
    }) as unknown as ComponentType<P>;
  const renew = () => {
    View = create();
  };
  let View = create();
  return function LazyView(props: P) {
    return createElement(View, props);
  };
}

/** Views that loaded are left alone, so nothing on screen is mounted again. */
export function renewFailedViews(): void {
  for (const renew of renewals) renew();
  renewals.clear();
}
