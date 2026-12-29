import { REMOTE_PROTOCOL_VERSION, REMOTE_SESSION_PATH } from "../shared/remote-protocol.js";
import type { PairHttpResult, PairTransport } from "./pairing.js";

/**
 * What `GET /api/session` says. It answers only whether the cookie is known
 * (R6): being "ok" here does not mean this browser still holds its key.
 */
export type SessionResult =
  | { kind: "ok" }
  | { kind: "unpaired" }
  /** The desktop speaks another protocol version than this page. */
  | { kind: "outdated" }
  /** Network error, or the proxy answered while the app behind it is down. */
  | { kind: "unreachable" };

type Fetch = typeof fetch;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function fetchSession(fetchImpl: Fetch = fetch): Promise<SessionResult> {
  let response: Response;
  try {
    response = await fetchImpl(REMOTE_SESSION_PATH, {
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { kind: "unreachable" };
  }
  if (response.status !== 200 && response.status !== 401) return { kind: "unreachable" };
  const body = await readJson(response);
  // Both answers carry the version; anything else did not come from the app.
  if (!isRecord(body) || typeof body.v !== "number") return { kind: "unreachable" };
  if (body.v !== REMOTE_PROTOCOL_VERSION) return { kind: "outdated" };
  return response.status === 200 && body.ok === true ? { kind: "ok" } : { kind: "unpaired" };
}

/** The pairing endpoints over `fetch`. The poll's answer sets the session cookie. */
export function createPairTransport(fetchImpl: Fetch = fetch): PairTransport {
  return {
    async post(path: string, body: unknown): Promise<PairHttpResult> {
      try {
        const response = await fetchImpl(path, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: await readJson(response) };
      } catch {
        return null;
      }
    },
  };
}
