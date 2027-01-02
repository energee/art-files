import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PNG } from "pngjs";
import { buildPrintPdf } from "../src/pdf/build";
import { MASK_BLUE_HEX } from "../src/layout";
import type { Raster } from "../scripts/golden-diff.mjs";
import { parsePrintSpec, verifyPrint } from "../scripts/verify-print-lib";
import { approvedReference, assertReference, compareReference, resizeReference } from "./approved-reference";
import { processRaster } from "./ai-render";
import { assets, lolevPlan, onePxPng } from "./fixtures";
import { separate, type GrayPlate } from "./print-plates";
import { lolevMaster } from "./fixtures/lolevMaster";

// Press intent is literal, not derived from the candidate's model/geometry.
// The historical approval contains RGB process artwork, not approved CMYK
// plate rasters. Presence/overprint checks below do not certify colorimetry.
const pressIntent = parsePrintSpec({
  trim: { width: 576, height: 360 }, bleed: 4.56,
  plates: [
    { name: "Cyan", minCoverage: 0.001 }, { name: "Magenta", minCoverage: 0.001 },
    { name: "Yellow", minCoverage: 0.001 }, { name: "Black", minCoverage: 0.001 },
    { name: "White Ink", minCoverage: 0.9 },
  ],
  barcodes: [
    { format: "UPCA", value: "850051366224", rotation: 270,
      region: { x: 500, y: 215, width: 58, height: 125 } },
    // The original master resolves a blank name through its "Name"
    // placeholder; its approved QR therefore encodes /name, not an empty slug.
    { format: "QRCode", value: "https://lolev.beer/beer/name", rotation: 0,
      region: { x: 14, y: 271, width: 80, height: 80 } },
  ],
}, "combined");

async function processArt(pdf: Uint8Array): Promise<Raster> {
  const process = await processRaster(pdf, 600);
  const art: Raster = { width: process.width, height: process.height, data: new Uint8Array(process.width * process.height * 4) };
  for (let i = 0; i < process.width * process.height; i++) {
    art.data[i * 4] = process.data[i * 3];
    art.data[i * 4 + 1] = process.data[i * 3 + 1];
    art.data[i * 4 + 2] = process.data[i * 3 + 2];
    art.data[i * 4 + 3] = 255;
  }
  return art;
}

function whiteInkRaster(plate: GrayPlate): Raster {
  // GS's zero = full spot ink. Map that coverage to the product's blue
  // mask convention, not RGB's pure blue or the PDF spot alternate.
  const blue = [1, 3, 5].map(at => Number.parseInt(MASK_BLUE_HEX.slice(at, at + 2), 16));
  const data = new Uint8Array(plate.width * plate.height * 4);
  for (let i = 0; i < plate.data.length; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(blue[c] + (255 - blue[c]) * plate.data[i] / 255);
    data[i * 4 + 3] = 255;
  }
  return { width: plate.width, height: plate.height, data };
}

it.each([false, true])("exports approved process art and actual White Ink, Collab %s", async collab => {
  const png = { kind: "png" as const, bytes: onePxPng };
  const items = await lolevPlan({
    variants: collab ? ["collab"] : [],
    overrides: { collabLeft: { asset: "left" }, collabCenter: { asset: "center" } },
    custom: { left: { aspect: 1 }, center: { aspect: 1 } },
  });
  const pdf = await buildPrintPdf(items, { ...assets, images: { left: png, center: png } });
  const art = await processArt(pdf);
  const processComparison = assertReference(`print-${collab ? "on" : "off"}-art`, approvedReference(collab, "art"), art, { radius: 2, delta: 1 });
  const evidenceRoot = process.env.PRINT_REFERENCE_EVIDENCE;
  if (evidenceRoot) mkdirSync(evidenceRoot, { recursive: true });
  const directory = mkdtempSync(join(evidenceRoot ?? tmpdir(), `approved-print-${collab ? "on" : "off"}-`));
  try {
    // GS separates at 150 DPI: this avoids treating its binary 600-DPI
    // glyph/curve samples as different ink from Poppler's antialiasing.
    // Process art and the legacy mask gate remain at the full 600 DPI.
    const plates = separate(directory, "print", pdf, 150, true);
    expect([...plates.keys()].sort()).toEqual(["Black", "Cyan", "Magenta", "White Ink", "Yellow"]);
    const actual = whiteInkRaster(plates.get("White Ink")!);
    const reference = resizeReference(approvedReference(collab, "mask"), 1219, 769);
    const whiteComparison = assertReference(`print-${collab ? "on" : "off"}-white-ink`, reference, actual, { radius: 2, delta: 1, partialCoverage: 32 });
    writeFileSync(join(directory, "press-intent.json"), JSON.stringify(pressIntent, null, 2));
    const report = await verifyPrint({ input: { combined: join(directory, "print.pdf") },
      spec: pressIntent, out: join(directory, "independent"), dpi: 300 });
    const references = (["art", "mask"] as const).map(plate => {
      const suffix = collab && plate === "mask" ? "unused-art" : "tracked-faces";
      const source = `goldens/collab-${collab ? "on" : "off"}-${plate}-${suffix}.diff.png`;
      return { source: `tests/${source}`,
        sha256: createHash("sha256").update(readFileSync(new URL(source, import.meta.url))).digest("hex") };
    });
    writeFileSync(join(directory, "reference-comparison.json"), JSON.stringify({
      candidate: report.inputs[0], references,
      process: { dpi: 600, radius: 2, delta: 1, maxOutside: 0, ...processComparison },
      whiteInk: { dpi: 150, radius: 2, delta: 1, partialCoverage: 32, maxOutside: 0, ...whiteComparison },
      limitations: [
        "Historical approval is quarter-ink RGB art/mask raster evidence, not approved production CMYK PDFs or plate rasters.",
        "Collab image slots are transparent fixture pixels; no customer texture or uploaded production mask is present.",
        "No physical stock, scanner, press, profile or printer approval is established by this comparison.",
      ],
    }, null, 2));
    const failures = report.checks.filter(check => !check.ok);
    expect(report.ok, JSON.stringify(failures)).toBe(true);
    expect(report.checks.find(check => check.name === "expected barcode decoding")?.ok).toBe(true);
    expect(report.checks.find(check => check.name === "combined: embedded fonts")?.detail).toMatchObject({
      names: expect.arrayContaining([
        expect.stringMatching(/^Poppins-Regular-/), expect.stringMatching(/^Poppins-SemiBold-/), expect.stringMatching(/^Poppins-Bold-/),
      ]),
    });
  } finally { if (!evidenceRoot) rmSync(directory, { recursive: true, force: true }); }
}, 30_000);

it.each(["move-type", "recolor-type", "remove-logo"] as const)("rejects visible changes in the emitted print PDF: %s", async alteration => {
  const master = lolevMaster();
  const wordmark = master.layers.find(layer => layer.id === "wordmark")!;
  if (alteration === "move-type") wordmark.x += 2;
  if (alteration === "recolor-type" && wordmark.kind === "text") {
    wordmark.style.fill = "#FF0000";
    wordmark.lines = wordmark.lines.map(line => ({ ...line, fill: "#FF0000" }));
  }
  if (alteration === "remove-logo") master.layers.find(layer => layer.id === "logo")!.enabled = false;
  const pdf = await buildPrintPdf(await lolevPlan({ master }), assets);
  const actual = await processArt(pdf);
  const comparison = compareReference(approvedReference(false, "art"), actual, { radius: 2, delta: 1 });
  expect(comparison.outside, `${alteration} must be rejected well beyond the contour allowance`).toBeGreaterThan(1_000);
  expect(comparison.bbox).not.toBeNull();
}, 30_000);

it("rejects an exported White Ink plate with a missing flood", async () => {
  // A mistakenly all-white mask knocks out the real exported flood. The
  // alteration enters the planner/builder, never the rendered test pixels.
  const mask = new PNG({ width: 2, height: 2 });
  mask.data.fill(255);
  const items = await lolevPlan({ overrides: { mask: { asset: "knockout" } }, custom: { knockout: { aspect: 1 } } });
  const pdf = await buildPrintPdf(items, {
    ...assets,
    images: { knockout: { kind: "png", bytes: PNG.sync.write(mask) } },
    maskPixels: { data: new Uint8ClampedArray(mask.data), width: 2, height: 2 },
  });
  const directory = mkdtempSync(join(tmpdir(), "approved-print-negative-"));
  try {
    const plate = separate(directory, "missing-flood", pdf, 150, true).get("White Ink");
    expect(plate, "Export must still contain the White Ink separation").toBeDefined();
    const actual = whiteInkRaster(plate!);
    const reference = resizeReference(approvedReference(false, "mask"), 1219, 769);
    const result = compareReference(reference, actual, { radius: 2, delta: 1, partialCoverage: 32 });
    expect(result.outside, "A lost white-ink flood must fail the reference gate").toBeGreaterThan(100_000);
    expect(result.bbox).not.toBeNull();
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 30_000);
