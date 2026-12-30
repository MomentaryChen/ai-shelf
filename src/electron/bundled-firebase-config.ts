import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface BundledFirebaseConfig {
  projectId?: string;
  authDomain?: string;
}

let cached: BundledFirebaseConfig | null = null;

/** Firebase values that scripts/write-firebase-config.mjs embeds at build time. */
export function bundledFirebaseConfig(): BundledFirebaseConfig {
  if (cached) return cached;
  cached = {};
  try {
    const raw = readFileSync(join(import.meta.dirname, "firebase-config.json"), "utf8");
    const data = JSON.parse(raw) as Record<string, unknown>;
    const text = (value: unknown) =>
      typeof value === "string" && value.trim() ? value.trim() : undefined;
    cached = { projectId: text(data.projectId), authDomain: text(data.authDomain) };
  } catch {
    // No build output: treat Firebase as not configured.
  }
  return cached;
}
