import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Phone page for remote access. A separate bundle from the desktop renderer:
 * the main process serves it from dist/remote, and it must not pull in
 * anything that expects Electron's `window.api`.
 */
export default defineConfig({
  root: fileURLToPath(new URL("./src/remote-web", import.meta.url)),
  base: "./",
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL("./dist/remote", import.meta.url)),
    emptyOutDir: true,
    // Keep assets as real files rather than inlining them as `data:` URLs.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    // xterm.js is one module of about 400 kB; there is nothing to split it into.
    chunkSizeWarningLimit: 700,
  },
});
