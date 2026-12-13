// render-bundle.test.ts — the one-file ESM bundle of src/render/plates.ts
// (`npm run build:render`) that another site vendors. It builds the bundle
// itself, so it neither trusts a stale dist-render/ nor needs a prior build,
// then checks what went in and what the file exports.
//
// "Contains no React/three/Tauri/i18next" is judged on the build's own module
// list (the chunk's moduleIds), not on a text search of the output: minified
// code can hold the word "react" in an unrelated string, and a module that is
// bundled in leaves no import specifier to grep for. The text checks that
// remain are for things only text can show: an import left external, a
// `?url` asset specifier, and the export list.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { beforeAll, describe, expect, it } from "vitest";
import { FONT_FAMILIES } from "../src/fontCatalog";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = `${root}dist-render`;

let moduleIds: string[] = [];
let js = "";
let dts = "";

beforeAll(async () => {
  const result = await build({ root, configFile: `${root}vite.render.config.ts`, logLevel: "silent" });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => ("output" in r ? r.output : []));
  const chunks = outputs.filter((o) => o.type === "chunk");
  expect(chunks).toHaveLength(1);
  moduleIds = chunks[0].moduleIds;
  js = readFileSync(`${outDir}/label-render.js`, "utf8");
  dts = readFileSync(`${outDir}/label-render.d.ts`, "utf8");
}, 120_000);

describe("dist-render/label-render.js", () => {
  it.each(["react", "react-dom", "react-i18next", "i18next", "three", "@tauri-apps"])(
    "bundles no module from node_modules/%s",
    (pkg) => {
      expect(moduleIds.filter((id) => id.includes(`/node_modules/${pkg}/`))).toEqual([]);
    },
  );

  it("bundles no ?url asset and no i18n.ts (the stub stands in)", () => {
    expect(moduleIds.filter((id) => id.includes("?url"))).toEqual([]);
    expect(moduleIds.some((id) => id.endsWith("/src/i18n.ts"))).toBe(false);
    expect(moduleIds.some((id) => id.endsWith("/src/render/i18n-stub.ts"))).toBe(true);
    expect(js).not.toContain("?url");
  });

  it("is self-contained: no import or export-from left pointing at another module", () => {
    expect(js).not.toMatch(/\bfrom\s*["'`]/);
    expect(js).not.toMatch(/\bimport\s*\(/);
    expect(js).not.toMatch(/\bimport\s*["'`]/);
  });

  it("exports renderLabelPlates and labelMasterId", () => {
    const exported = /\bexport\s*\{([^}]*)\}/.exec(js)?.[1] ?? "";
    const names = exported.split(",").map((s) => s.trim().split(/\s+as\s+/).pop());
    expect(names.sort()).toEqual(["labelMasterId", "renderLabelPlates"]);
  });
});

describe("dist-render/label-render.d.ts", () => {
  it("declares both functions and FontBytes, with every bundled family", () => {
    expect(dts).toMatch(/export declare function renderLabelPlates\(/);
    expect(dts).toMatch(/export declare function labelMasterId\(/);
    expect(dts).toMatch(/export type FontBytes\b/);
    for (const id of Object.keys(FONT_FAMILIES)) expect(dts).toContain(`"${id}"`);
  });
});
