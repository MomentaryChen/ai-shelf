/**
 * Cost-page credential failures. An expired token or session is recorded on the
 * tool row. It must not navigate the app or open a login page.
 */

export class UsageAuthUnavailableError extends Error {
  readonly code = "usage_auth_unavailable" as const;

  constructor() {
    super("usage_auth_unavailable");
    this.name = "UsageAuthUnavailableError";
  }
}

export interface UsageHttpStatus {
  ok?: boolean;
  status: number;
  statusText?: string;
  url?: string;
}

/** True when a provider response URL is a login/account page rather than an API. */
export function isProviderLoginUrl(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();

  if (host === "authenticator.cursor.sh" || host.endsWith(".authenticator.cursor.sh")) return true;
  if (host.startsWith("accounts.") || host.startsWith("auth.") || host.startsWith("login."))
    return true;
  if (/^\/(login|signin|sign-in|sign_in|oauth|authorize)(\/|$)/.test(path)) return true;
  if (path === "/api/auth/login" || path.startsWith("/api/auth/login/")) return true;
  return false;
}

/** A value from a provider response as text; `fallback` when it is null or missing. */
export function responseText(value: unknown, fallback: string): string {
  const text: unknown = value ?? fallback;
  return String(text);
}

/** Text from provider errors that means the saved token or session cannot be queried. */
export function isUsageAuthUnavailableMessage(message: string): boolean {
  const text = message.trim();
  if (!text) return false;
  return (
    text.includes("usage_auth_unavailable") ||
    /\b401\b/.test(text) ||
    /unauthori[sz]ed|unauthenticated/i.test(text) ||
    /bad credentials|requires authentication|invalid authentication|authentication failed|authentication credentials|auth failed/i.test(
      text,
    ) ||
    /session expired|expired or invalid|invalid session|session may be invalid|rejected the session|token expired|invalid token|not logged in/i.test(
      text,
    ) ||
    /invalid_grant|invalid api key|incorrect api key/i.test(text)
  );
}

export function isUsageAuthUnavailable(err: unknown): boolean {
  if (err instanceof UsageAuthUnavailableError) return true;
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return isUsageAuthUnavailableMessage(message);
}

/**
 * Throw when this HTTP response is an expired token, a rejected session, or a
 * login page. Other failures return so the caller can keep its own error text.
 */
export function rejectIfUsageAuthFailed(res: UsageHttpStatus, detail = ""): void {
  if (res.url && isProviderLoginUrl(res.url)) throw new UsageAuthUnavailableError();
  if (res.ok === true) return;
  if (res.status === 401) throw new UsageAuthUnavailableError();
  if (
    isUsageAuthUnavailableMessage(detail) ||
    isUsageAuthUnavailableMessage(res.statusText ?? "")
  ) {
    throw new UsageAuthUnavailableError();
  }
}

/** Fields for a cost-page tool row. Auth failures are a note, not a navigation. */
export function usageQueryFailureFields(err: unknown): {
  status: "error";
  error: string;
  statusKey?: "usage.status.unavailable";
  messageKey?: "usage.auth.unavailable";
} {
  const error = err instanceof Error ? err.message : String(err);
  if (!isUsageAuthUnavailable(err)) return { status: "error", error };
  return {
    status: "error",
    error,
    statusKey: "usage.status.unavailable",
    messageKey: "usage.auth.unavailable",
  };
}
