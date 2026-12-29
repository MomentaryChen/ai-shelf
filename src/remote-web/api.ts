import { REMOTE_SESSION_PATH } from "../shared/remote-protocol.js";

// Protocol v1 pairing, kept only so this file compiles: the desktop now speaks
// v2 (docs/design/remote-e2ee.md) and refuses this request. Replaced together
// with the rest of the phone side.
const REMOTE_PAIR_PATH = "/api/pair";
type RemotePairError = "invalid_code" | "rate_limited" | "disabled" | "bad_request";
interface RemotePairRequest {
  code: string;
  deviceName?: string;
}

export type PairFailure = RemotePairError | "network";

export type PairResult = { ok: true; deviceName: string } | { ok: false; error: PairFailure };

export type SessionResult =
  | { kind: "ok"; deviceName: string }
  | { kind: "unpaired" }
  /** Network error, or the proxy answered while the app behind it is down. */
  | { kind: "unreachable" };

const PAIR_ERRORS: readonly RemotePairError[] = [
  "invalid_code",
  "rate_limited",
  "disabled",
  "bad_request",
];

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

export async function pairDevice(code: string, deviceName: string): Promise<PairResult> {
  const request: RemotePairRequest = deviceName ? { code, deviceName } : { code };
  let response: Response;
  try {
    response = await fetch(REMOTE_PAIR_PATH, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const body = await readJson(response);
  if (response.ok && isRecord(body) && body.ok === true) {
    return { ok: true, deviceName: typeof body.deviceName === "string" ? body.deviceName : "" };
  }
  if (isRecord(body) && PAIR_ERRORS.includes(body.error as RemotePairError)) {
    return { ok: false, error: body.error as RemotePairError };
  }
  if (response.status === 429) return { ok: false, error: "rate_limited" };
  // A gateway error means the app is not behind the proxy right now.
  if (response.status >= 500) return { ok: false, error: "network" };
  return { ok: false, error: "bad_request" };
}

export async function fetchSession(): Promise<SessionResult> {
  let response: Response;
  try {
    response = await fetch(REMOTE_SESSION_PATH, {
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { kind: "unreachable" };
  }
  if (response.status === 401 || response.status === 403) return { kind: "unpaired" };
  if (!response.ok) return { kind: "unreachable" };
  const body = await readJson(response);
  if (!isRecord(body)) return { kind: "unreachable" };
  if (body.ok !== true) return { kind: "unpaired" };
  return { kind: "ok", deviceName: typeof body.deviceName === "string" ? body.deviceName : "" };
}

/** Best effort: the cookie is HttpOnly, so only the server can drop the session. */
export async function signOutDevice(): Promise<boolean> {
  try {
    const response = await fetch(REMOTE_SESSION_PATH, {
      method: "DELETE",
      credentials: "same-origin",
      cache: "no-store",
    });
    return response.ok || response.status === 401;
  } catch {
    return false;
  }
}
