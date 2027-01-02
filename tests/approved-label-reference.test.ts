import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { PNG } from "pngjs";
import { approvedReference, assertReference, compareReference, resizeReference } from "./approved-reference";
import { lolevAssets } from "./fixtures";
import type { ReferenceInput } from "./reference-browser";

let server: ViteDevServer | undefined;
let browser: Browser | undefined;
let page: Page;
let cacheDirectory: string | undefined;

// A tiny outlier ceiling for backend-specific hinting at 1600px, in
// addition to the contour rule. Historical PDF/PSD gates stay exact.
const labelTolerance = { radius: 2, delta: 1, partialCoverage: 32, maxOutside: 160 };
const transparent = new PNG({ width: 1, height: 1 });
transparent.data.fill(0);
// The historical byte fixture is malformed in Chromium. Use a valid PNG
// with the same zero visible/White Ink coverage, without changing its bytes.
const browserPixel = Array.from(PNG.sync.write(transparent));

beforeAll(async () => {
  cacheDirectory = mkdtempSync(join(tmpdir(), "captiva-reference-vite-"));
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    cacheDir: cacheDirectory,
    resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    optimizeDeps: { entries: ["tests/reference-browser.ts"] },
    plugins: [{ name: "reference-test-page", configureServer(vite) {
      vite.middlewares.use("/__references__", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end("<!doctype html><html><head></head><body></body></html>");
      });
    } }],
  });
  await server.listen();
  // playwright-core's pinned Chromium, never a user's running browser/profile.
  // The override permits a preinstalled browser on local developer machines.
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${server.resolvedUrls!.local[0]}__references__`);
  await page.addScriptTag({ type: "module", url: `${server.resolvedUrls!.local[0]}tests/reference-browser.ts` });
  try { await page.waitForFunction(() => typeof window.renderLabelReference === "function"); }
  catch (error) { throw new Error(`Reference browser module failed: ${errors.join("; ")}`, { cause: error }); }
}, 30_000);

afterAll(async () => {
  try { await browser?.close(); }
  finally {
    try { await server?.close(); }
    finally { if (cacheDirectory) rmSync(cacheDirectory, { recursive: true, force: true }); }
  }
}, 30_000);

async function render(collab: boolean, mode: "label" | "mask", alteration: ReferenceInput["alteration"] = "none"): Promise<PNG> {
  const sources = Object.fromEntries(Object.entries(lolevAssets().customImages!).map(([id, asset]) =>
    [id, { name: asset.name, bytes: Array.from(asset.bytes) }]));
  const png = await page.evaluate((input: ReferenceInput) => window.renderLabelReference(input), {
    collab, mode, alteration, sources, pixel: browserPixel,
  });
  return PNG.sync.read(Buffer.from(png, "base64"));
}

it.each([false, true])("draws approved Label and Mask pixels, Collab %s", async collab => {
  for (const mode of ["label", "mask"] as const) {
    const actual = await render(collab, mode);
    const reference = resizeReference(approvedReference(collab, mode === "label" ? "art" : "mask"), 1600, 1009);
    expect.soft(() => assertReference(`label-${collab ? "on" : "off"}-${mode}`, reference, actual, labelTolerance)).not.toThrow();
  }
}, 30_000);

it.each(["remove-logo", "move-type", "recolor-type"] as const)("rejects actually drawn visible changes: %s", async alteration => {
  const actual = await render(false, "label", alteration);
  const reference = resizeReference(approvedReference(false, "art"), 1600, 1009);
  const result = compareReference(reference, actual, labelTolerance);
  expect(result.outside, `${alteration} must exceed the AA outlier ceiling by a clear margin`).toBeGreaterThan(labelTolerance.maxOutside * 3);
  expect(result.bbox).not.toBeNull();
}, 30_000);
