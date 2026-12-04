/**
 * Stage, commit, push, and open a pull request for the files a change review
 * is showing. Pure: the caller supplies git and gh. No force push, no
 * `--no-verify`. A commit refuses when the index already holds other paths.
 */

export type ShipRun = {
  ok: boolean;
  stdout: string;
  stderr: string;
  missing: boolean;
};

export type ShipErrorCode =
  | "empty-message"
  | "message-too-long"
  | "invalid-path"
  | "detached"
  | "index-dirty"
  | "nothing-to-commit"
  | "gh-missing"
  | "git-failed";

export type ShipError = { ok: false; code: ShipErrorCode; error?: string };

export type ShipCommitResult = { ok: true; commit: string } | ShipError;
export type ShipPushResult = { ok: true; summary: string } | ShipError;
export type ShipPrResult = { ok: true; url: string; created: boolean } | ShipError;

const MESSAGE_MAX = 20_000;
const PATH_MAX = 2_000;

export type GitRunner = (args: string[], opts?: { allowLocks?: boolean }) => Promise<ShipRun>;

/** Trimmed commit message, or why it cannot be used. */
export function normalizeCommitMessage(value: unknown): { ok: true; message: string } | ShipError {
  if (typeof value !== "string") return { ok: false, code: "empty-message" };
  const message = value.trim();
  if (!message) return { ok: false, code: "empty-message" };
  if (message.length > MESSAGE_MAX) return { ok: false, code: "message-too-long" };
  return { ok: true, message };
}

/** Repo-relative paths safe to pass after `--`. Drops duplicates. */
export function commitPaths(paths: unknown): { ok: true; paths: string[] } | ShipError {
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > PATH_MAX) {
    return { ok: false, code: "invalid-path" };
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    if (!isSafeRepoPath(path)) return { ok: false, code: "invalid-path" };
    if (seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  if (out.length === 0) return { ok: false, code: "invalid-path" };
  return { ok: true, paths: out };
}

function isSafeRepoPath(path: unknown): path is string {
  if (typeof path !== "string" || !path || path.length > 4096) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(path)) return false;
  if (path.startsWith("-") || path.startsWith("/") || path.startsWith("\\")) return false;
  if (/^[A-Za-z]:/u.test(path)) return false;
  return path.split(/[\\/]/u).every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/** NUL-separated `git diff --cached --name-only -z` output. */
export function parseNulPaths(stdout: string): string[] {
  return stdout.split("\0").filter((p) => p.length > 0);
}

/** Staged paths that this commit must not take along. */
export function stagedOutside(staged: readonly string[], wanted: readonly string[]): string[] {
  const allow = new Set(wanted);
  return staged.filter((p) => !allow.has(p));
}

function failRun(r: ShipRun): ShipError {
  return { ok: false, code: "git-failed", error: (r.stderr || r.stdout).trim() };
}

/**
 * Stage `paths` and commit them. Other paths already staged block the commit
 * so a review cannot sweep in unrelated index state.
 */
export async function shipCommit(
  input: { message: unknown; paths: unknown },
  git: GitRunner,
): Promise<ShipCommitResult> {
  const message = normalizeCommitMessage(input.message);
  if (!message.ok) return message;
  const paths = commitPaths(input.paths);
  if (!paths.ok) return paths;

  const cached = await git(["diff", "--cached", "--name-only", "-z"]);
  if (!cached.ok) return failRun(cached);
  const outside = stagedOutside(parseNulPaths(cached.stdout), paths.paths);
  if (outside.length > 0) {
    return { ok: false, code: "index-dirty", error: outside.slice(0, 8).join("\n") };
  }

  const added = await git(["--literal-pathspecs", "add", "-A", "--", ...paths.paths], {
    allowLocks: true,
  });
  if (!added.ok) return failRun(added);

  const now = await git(["diff", "--cached", "--name-only", "-z"]);
  if (!now.ok) return failRun(now);
  if (parseNulPaths(now.stdout).length === 0) return { ok: false, code: "nothing-to-commit" };

  const committed = await git(["commit", "-m", message.message], { allowLocks: true });
  if (!committed.ok) return failRun(committed);

  const sha = await git(["rev-parse", "--short", "HEAD"]);
  if (!sha.ok) return failRun(sha);
  return { ok: true, commit: sha.stdout.trim() };
}

/** Push the current branch. Sets `origin` as upstream when the branch has none. Never forces. */
export async function shipPush(git: GitRunner): Promise<ShipPushResult> {
  const head = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!head.ok || !head.stdout.trim()) return { ok: false, code: "detached" };

  const upstream = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  const args = upstream.ok && upstream.stdout.trim() ? ["push"] : ["push", "-u", "origin", "HEAD"];
  const pushed = await git(args, { allowLocks: true });
  if (!pushed.ok) return failRun(pushed);
  const summary = (pushed.stderr || pushed.stdout).trim();
  return { ok: true, summary };
}

/** First line is the pull request title; the rest is the body. */
export function prTitleBody(message: string, branch: string): { title: string; body: string } {
  const text = message.trim();
  if (!text) return { title: branch.slice(0, 120) || "Update", body: "" };
  const nl = text.indexOf("\n");
  const first = (nl === -1 ? text : text.slice(0, nl)).trim();
  const rest = nl === -1 ? "" : text.slice(nl + 1).trim();
  return { title: (first || branch).slice(0, 120), body: rest };
}

/** A GitHub pull request URL printed by `gh`, if one is present. */
export function parsePrUrl(text: string): string | null {
  const match = text.match(/https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+/u);
  return match?.[0] ?? null;
}

function isSafeRef(ref: string): boolean {
  if (!ref || ref !== ref.trim() || ref.startsWith("-")) return false;
  // eslint-disable-next-line no-control-regex
  return !/[\s\u0000-\u001f\u007f]/u.test(ref);
}

async function chooseBase(requested: unknown, git: GitRunner): Promise<string | ShipError> {
  if (typeof requested === "string" && requested.trim()) {
    const base = requested.trim();
    if (!isSafeRef(base)) return { ok: false, code: "git-failed", error: "invalid base" };
    return base;
  }
  const develop = await git(["show-ref", "--verify", "--quiet", "refs/remotes/origin/develop"]);
  if (develop.ok) return "develop";
  return "main";
}

/**
 * Open a pull request for the current branch, or return the one that already
 * exists. `message` supplies the title (first line) and body.
 */
export async function shipPullRequest(
  input: { message?: unknown; base?: unknown },
  git: GitRunner,
  gh: GitRunner,
): Promise<ShipPrResult> {
  const head = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = head.ok ? head.stdout.trim() : "";
  if (!branch || !isSafeRef(branch)) return { ok: false, code: "detached" };

  const existing = await gh(["pr", "view", "--json", "url", "-q", ".url"]);
  if (existing.missing) return { ok: false, code: "gh-missing" };
  if (existing.ok) {
    const url = parsePrUrl(existing.stdout) ?? existing.stdout.trim();
    if (url.startsWith("https://")) return { ok: true, url, created: false };
  }

  const base = await chooseBase(input.base, git);
  if (typeof base !== "string") return base;
  const text = typeof input.message === "string" ? input.message : "";
  const { title, body } = prTitleBody(text, branch);
  const created = await gh([
    "pr",
    "create",
    "--base",
    base,
    "--head",
    branch,
    "--title",
    title,
    "--body",
    body,
  ]);
  if (created.missing) return { ok: false, code: "gh-missing" };
  if (!created.ok) return failRun(created);
  const url = parsePrUrl(`${created.stdout}\n${created.stderr}`);
  if (!url)
    return { ok: false, code: "git-failed", error: (created.stdout || created.stderr).trim() };
  return { ok: true, url, created: true };
}
