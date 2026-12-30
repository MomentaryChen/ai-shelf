#!/usr/bin/env node
/**
 * Embed Firebase client config for the Electron main process at build time.
 * Vite only injects VITE_* into the renderer; packaged apps have no .env at runtime.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadEnv } from "vite";

const ROOT = join(import.meta.dirname, "..");
const OUT_DIR = join(ROOT, "dist", "electron");
const OUT_FILE = join(OUT_DIR, "firebase-config.json");

// Read the env the way the renderer build does, so both sides agree on the values.
const env = loadEnv("production", ROOT, "VITE_FIREBASE_");
const projectId = (env.VITE_FIREBASE_PROJECT_ID ?? "").trim();
const authDomain = (env.VITE_FIREBASE_AUTH_DOMAIN ?? "").trim();

mkdirSync(OUT_DIR, { recursive: true });

if (!projectId) {
  writeFileSync(OUT_FILE, "{}\n", "utf8");
  console.log("write-firebase-config: no VITE_FIREBASE_PROJECT_ID — wrote empty config");
  process.exit(0);
}

const config = { projectId, ...(authDomain ? { authDomain } : {}) };
writeFileSync(OUT_FILE, `${JSON.stringify(config, null, 2)}\n`, "utf8");
console.log(`write-firebase-config: wrote ${OUT_FILE}`);
