/**
 * Which pages belong to the app. Only these may call privileged IPC.
 * Kept free of electron so it runs in tests.
 */

/** As much of a WebFrameMain as the sender check needs. */
export interface SenderFrame {
  readonly url: string;
  readonly parent: unknown;
}

/**
 * True for the pages the app's own renderer server serves as its UI: the shell,
 * and the `/__/auth/…` paths it answers with the same shell for a sign-in redirect.
 */
export function isAppPageUrl(url: string, appOrigin: string | null): boolean {
  if (!appOrigin) return false;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== appOrigin) return false;
    const { pathname } = parsed;
    return pathname === "/" || pathname === "/index.html" || pathname.startsWith("/__/auth/");
  } catch {
    return false;
  }
}

/**
 * True when an IPC message came from the top frame of an app page. A null frame
 * has navigated away or closed, so its page can no longer be told: refuse it.
 * The app never puts its own pages in a subframe.
 */
export function isAppPageSender(
  frame: SenderFrame | null | undefined,
  isAppPage: (url: string) => boolean,
): boolean {
  return frame != null && frame.parent === null && isAppPage(frame.url);
}

/** Origin for logs. Never the full URL: a sign-in URL can carry tokens. */
export function senderOriginLabel(frame: SenderFrame | null | undefined): string {
  if (!frame) return "(frame gone)";
  let origin: string;
  try {
    origin = new URL(frame.url).origin;
  } catch {
    origin = "(unknown)";
  }
  return frame.parent === null ? origin : `${origin} (subframe)`;
}
