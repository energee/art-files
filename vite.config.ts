// vite.config.ts — React + Tailwind v4; "@" aliases src/ (shadcn convention).
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { verifyCanModel } from "./scripts/can-model.mjs";
import { verifyStudioEnvironment } from "./scripts/studio-environment.mjs";

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: "verify-preview-assets",
    apply: "build",
    buildStart() {
      verifyCanModel();
      verifyStudioEnvironment();
    },
  }],
  // Pinned to tauri.conf.json's devUrl port. strictPort makes a busy 5173 an
  // error instead of a silent hop to 5174, which would leave the Tauri window
  // loading whatever other Vite app holds 5173. `vitest run` opens no server,
  // and an explicit `--port` flag still overrides this for a browser-only copy.
  server: { port: 5173, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  // Every worker is a module worker ({ type: "module" }); ES output lets the
  // export workers leave i18n's on-demand catalogs in chunks they never fetch
  // (the worker realm always runs in English), where the default iife format
  // inlines every dynamic import.
  worker: { format: "es" },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Scoped here rather than in the npm script's flags so EVERY entry point to
  // vitest (watch mode, IDE runners, bare `npx vitest`) skips suites in nested
  // git worktrees instead of failing against another tree's source.
  // fakeTimers: vitest 3+ also fakes requestAnimationFrame/performance by
  // default, which freezes Base UI's dialog exit animation under
  // vi.useFakeTimers(); keep the vitest 2 set the timer tests were written for.
  test: {
    dir: "tests",
    // Marks every suite as a React act() environment (see tests/setup.ts).
    setupFiles: ["tests/setup.ts"],
    fakeTimers: { toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "Date"] },
  },
});
