/** Hidden Chromium partition used only to read claude.ai usage. */
export const USAGE_PROBE_PARTITION = "persist:claude-usage-bridge";

export type ExternalNavigationDecision = "allow" | "stay" | "open-external";

/**
 * Where a window navigation should go.
 * The usage probe stays inside its hidden window: an expired session redirects
 * to a login page, and opening that in the system browser pulls the user off
 * the cost page. The cost page records the miss instead.
 */
export function externalNavigationDecision(input: {
  usageProbe: boolean;
  oauthAllowed: boolean;
}): ExternalNavigationDecision {
  if (input.usageProbe) return "stay";
  if (input.oauthAllowed) return "allow";
  return "open-external";
}

/**
 * Hosts a sign-in popup or redirect may visit inside the app: the app's own
 * pages, this project's Firebase auth domain, and Google.
 */
export function isOAuthNavigationUrl(
  url: string,
  hosts: { appOrigin: string | null; firebaseAuthDomain: string | undefined },
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (hosts.appOrigin && parsed.origin === hosts.appOrigin) return true;
  if (parsed.protocol !== "https:") return false;
  const { host, hostname } = parsed;
  if (hosts.firebaseAuthDomain && host === hosts.firebaseAuthDomain.toLowerCase()) return true;
  return (
    hostname === "google.com" ||
    hostname.endsWith(".google.com") ||
    hostname.endsWith(".googleapis.com") ||
    hostname.endsWith(".gstatic.com")
  );
}
