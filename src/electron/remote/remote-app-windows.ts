/**
 * Which windows may be told about remote access. Kept free of electron so it
 * runs in tests.
 */

/** As much of a BrowserWindow as the choice needs. */
export interface RemoteStateWindow {
  isDestroyed(): boolean;
  webContents: { isDestroyed(): boolean; getURL(): string };
}

/**
 * The windows showing one of the app's own pages. Sign-in popups load
 * third-party pages with the same preload, so a broadcast to every window
 * would hand them the paired devices and any pairing in progress.
 */
export function appPageWindows<T extends RemoteStateWindow>(
  windows: readonly T[],
  isAppPage: (url: string) => boolean,
): T[] {
  return windows.filter((win) => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return false;
    return isAppPage(win.webContents.getURL());
  });
}
