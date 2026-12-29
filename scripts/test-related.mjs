#!/usr/bin/env node
// Runs only the unit tests a change can affect: the test files that changed, plus
// every test that imports a changed file, directly or through other modules.
//
//   node scripts/test-related.mjs                  # against origin/develop
//   node scripts/test-related.mjs --base origin/main
//   node scripts/test-related.mjs --list           # print the selection, run nothing
//   node scripts/test-related.mjs src/a.ts src/b.ts   # treat these as the change
//
// The full suite (`pnpm test`) is for releases; see .github/workflows/ci.yml.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Where `pnpm test` looks for tests; the import graph covers the same trees. */
const SOURCE_ROOTS = ["src", "packages/cli/src"];
const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const TEST_FILE = /\.test\.ts$/;
/**
 * A change here can alter how any test resolves, compiles or runs, so nothing
 * narrower than the whole suite is safe.
 */
const RUN_EVERYTHING = [
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^packages\/cli\/package\.json$/,
  /(^|\/)tsconfig[^/]*\.json$/,
  /^scripts\/test-related\.mjs$/,
  /^\.github\/workflows\/ci\.yml$/,
];
/** Above this many files the command line gets long and the saving is small. */
const MAX_SELECTED = 80;

const IMPORT_PATTERNS = [
  /\b(?:import|export)\s+(?:type\s+)?(?:[^"'`;]*?\sfrom\s+)?["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
];

function toPosix(path) {
  return path.split("\\").join("/");
}

function walk(dir, out) {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = posix.join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (CODE_FILE.test(entry.name)) out.push(path);
  }
}

function isFile(path) {
  try {
    return statSync(join(ROOT, path)).isFile();
  } catch {
    return false;
  }
}

/** The file an import path names, trying the ways TypeScript would. */
function resolveFile(base) {
  const candidates = [base];
  // ESM-style specifiers name the emitted file: `./x.js` is `./x.ts` on disk.
  const stripped = base.replace(/\.(js|jsx|mjs|cjs)$/, "");
  for (const stem of stripped === base ? [base] : [base, stripped]) {
    for (const ext of [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]) {
      candidates.push(stem + ext);
    }
    for (const index of ["index.ts", "index.tsx", "index.js"]) {
      candidates.push(posix.join(stem, index));
    }
  }
  return candidates.find(isFile) ?? null;
}

function resolveImport(from, specifier) {
  if (specifier.startsWith(".")) {
    return resolveFile(posix.normalize(posix.join(posix.dirname(from), specifier)));
  }
  if (specifier.startsWith("@/") && from.startsWith("src/renderer/")) {
    return resolveFile(posix.join("src/renderer", specifier.slice(2)));
  }
  if (specifier.startsWith("@") && from.startsWith("packages/cli/src/")) {
    // packages/cli maps `@core/x` to `src/core/x`, and so on for each folder.
    const [scope, ...rest] = specifier.slice(1).split("/");
    if (rest.length > 0 && existsSync(join(ROOT, "packages/cli/src", scope))) {
      return resolveFile(posix.join("packages/cli/src", scope, ...rest));
    }
  }
  return null;
}

/** Map of file → the files that import it. */
function buildImporters(files) {
  const importers = new Map();
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), "utf8");
    for (const pattern of IMPORT_PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        const target = resolveImport(file, match[1]);
        if (!target || target === file) continue;
        if (!importers.has(target)) importers.set(target, new Set());
        importers.get(target).add(file);
      }
    }
  }
  return importers;
}

/**
 * @returns {{ mode: "all", reason: string } | { mode: "some", tests: string[] }}
 */
export function selectTests(changed) {
  const trigger = changed.find((file) => RUN_EVERYTHING.some((rule) => rule.test(file)));
  if (trigger) return { mode: "all", reason: `${trigger} affects every test` };

  const files = [];
  for (const root of SOURCE_ROOTS) walk(root, files);
  const known = new Set(files);
  const importers = buildImporters(files);

  const selected = new Set();
  const seen = new Set();
  const queue = [];
  for (const file of changed) {
    const inSource = SOURCE_ROOTS.some((root) => file.startsWith(`${root}/`));
    if (!inSource) continue;
    if (known.has(file)) {
      queue.push(file);
      continue;
    }
    if (CODE_FILE.test(file)) continue; // deleted or renamed away
    // A fixture, stylesheet or other asset: nothing imports it by a path this
    // script follows, so run the tests that sit beside it.
    const folder = posix.dirname(file);
    for (const candidate of files) {
      if (TEST_FILE.test(candidate) && posix.dirname(candidate) === folder) selected.add(candidate);
    }
  }
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (TEST_FILE.test(file)) selected.add(file);
    for (const importer of importers.get(file) ?? []) queue.push(importer);
  }

  const tests = [...selected].sort();
  if (tests.length > MAX_SELECTED) {
    return { mode: "all", reason: `${tests.length} test files are affected` };
  }
  return { mode: "some", tests };
}

function git(args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  }
  // Not trimmed: `git status --porcelain` lines begin with a status that can be a space.
  return result.stdout
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.trim() !== "");
}

/** Committed changes since the branch left `base`, plus anything not committed yet. */
function changedSince(base) {
  const committed = git(["diff", "--name-only", `${base}...HEAD`]);
  const working = git(["status", "--porcelain", "--untracked-files=all"]).map((line) =>
    line.slice(3).split(" -> ").pop().replace(/^"|"$/g, ""),
  );
  return [...new Set([...committed, ...working])].map(toPosix);
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  return result.status ?? 1;
}

function main() {
  const args = process.argv.slice(2);
  let base = "origin/develop";
  let list = false;
  const explicit = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--base") base = args[(i += 1)];
    else if (args[i] === "--list") list = true;
    else explicit.push(toPosix(args[i]));
  }

  const changed = explicit.length > 0 ? explicit : changedSince(base);
  const selection = selectTests(changed);

  if (selection.mode === "all") {
    console.log(`Running every test: ${selection.reason}.`);
    if (list) return 0;
    return run("pnpm", ["test"]);
  }
  if (selection.tests.length === 0) {
    console.log(`No unit test is affected by the ${changed.length} changed file(s).`);
    return 0;
  }
  console.log(
    `Running ${selection.tests.length} test file(s) affected by ${changed.length} changed file(s):`,
  );
  for (const test of selection.tests) console.log(`  ${test}`);
  if (list) return 0;
  return run("pnpm", ["exec", "tsx", "--test", ...selection.tests]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
