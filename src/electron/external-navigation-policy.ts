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
