// vite.render.config.ts — `npm run build:render`: bundles src/render/plates.ts
// into dist-render/label-render.js, one ESM file with no imports, plus
// label-render.d.ts, for another site to vendor and dynamic-import in the
// browser. Not the app's build (vite.config.ts): no React, Tailwind or Tauri.
//
// label-render.d.ts is copied from src/render/label-render.d.ts, which a tsc
// check in tests/render-bundle.test.ts ties to plates.ts. This config imports
// nothing from src/, which also keeps Vite's native config loader from warning.
//
// "@/i18n" is aliased to render/i18n-stub.ts so i18next and React stay out of
// the file; every other "@/..." resolves to src/ as in the app.
import { defineConfig, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = (path: string) => fileURLToPath(new URL(`./src/${path}`, import.meta.url));

const emitDeclarations: Plugin = {
  name: "emit-label-render-dts",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "label-render.d.ts", source: readFileSync(src("render/label-render.d.ts"), "utf8") });
  },
};

export default defineConfig({
  resolve: { alias: [{ find: /^@\/i18n$/, replacement: src("render/i18n-stub.ts") }, { find: /^@\//, replacement: src("") }] },
  plugins: [emitDeclarations],
  publicDir: false, // the app's 3D assets are not part of the bundle
  build: {
    outDir: "dist-render",
    emptyOutDir: true,
    lib: { entry: src("render/plates.ts"), formats: ["es"], fileName: () => "label-render.js" },
  },
});
