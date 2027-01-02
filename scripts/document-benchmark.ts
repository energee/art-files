// Run: npx tsx scripts/document-benchmark.ts --layers 1200 --iterations 5
// Synthetic, isolated documents only. Times the real DOM-free app operations,
// not browser rendering, native dialogs, worker transfer, or filesystem IO.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus, platform, arch } from "node:os";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { PNG } from "pngjs";
import { checkLabelBindings, setContentIn } from "../src/model/editLabel";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import type { LabelFile, Layer, Master, TextLayer } from "../src/model/layers";
import { resolveLayers } from "../src/model/resolveLayers";
import { pushed, redone, resetTo, undone } from "../src/history";
import { buildPrintPdf, pdfMeasureFace, type Assets } from "../src/pdf/build";
import { planLayers } from "../src/planLayers";
import { PAGE } from "../src/layout";

const { values: args } = parseArgs({ options: {
  layers: { type: "string", default: "600" },
  iterations: { type: "string", default: "5" },
  steps: { type: "string", default: "8" },
  "image-edge": { type: "string", default: "256" },
  output: { type: "string" },
} });
function positive(name: "layers" | "iterations" | "steps" | "image-edge"): number {
  const value = Number(args[name]);
  assert(Number.isSafeInteger(value) && value > 0, `--${name} must be a positive integer`);
  return value;
}
const layerCount = positive("layers");
const iterations = positive("iterations");
const steps = positive("steps");
const imageEdge = positive("image-edge");
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const style = { fill: "#112233", layer: "white" } as const;
function textLayer(id: string, i: number): TextLayer {
  return { id, name: id, kind: "text", enabled: true, anchor: "left", align: "left",
    x: 12 + (i % 20) * 27, y: 12 + Math.floor(i / 20) % 40 * 8,
    size: 4, style, lines: [{ text: "Base", ...style }] };
}
// Seeded raster noise exercises actual ZIP copies and PNG embedding; no user files.
const png = new PNG({ width: imageEdge, height: imageEdge });
let seed = 0x51f15e;
for (let i = 0; i < png.data.length; i += 4) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  png.data.set([seed & 255, (seed >>> 8) & 255, (seed >>> 16) & 255, 255], i);
}
const texture = { name: "generated.png", bytes: new Uint8Array(PNG.sync.write(png)) };
const archiveAssets = { texture };
const master: Master = {
  formatVersion: 3, id: "document-benchmark", name: "Generated benchmark",
  physical: { labelWidthIn: 8, labelHeightIn: 5, bleedIn: 0.125, canDiameterIn: 2.6 },
  guides: { left: 12, center: "auto", right: 12, top: 12, bottom: 12 },
  layers: [
    { id: "background", name: "Art", kind: "image", enabled: true, role: "background", asset: "texture",
      x: 0, y: 0, anchor: "left", w: PAGE.w, h: PAGE.h, fit: "cover", style },
    ...Array.from({ length: layerCount }, (_, i) => textLayer(`text-${i}`, i)),
  ],
  variants: [0, 1].map((v) => ({ id: `variant-${v}`, name: `Variant ${v}`,
    layers: Object.fromEntries(Array.from({ length: Math.ceil(layerCount / 8) }, (_, i) =>
      [`text-${i * 8}`, { size: 4 + v }])),
  })),
};
const labels: LabelFile[] = [0, 1, 2].map((tab) => ({
  formatVersion: 3, masterId: master.id, enabledVariants: [`variant-${tab % 2}`],
  values: { ...Object.fromEntries(Array.from({ length: layerCount }, (_, i) =>
    [`text-${i}`, `T${tab}-${i}`])), local: `Local ${tab}`, retired: "Dormant" },
  overrides: {
    ...Object.fromEntries(Array.from({ length: Math.ceil(layerCount / 10) }, (_, i) =>
      [`text-${i * 10}`, { x: 15 + i % 20 * 27 }])),
    // A complete promoted snapshot moves a template layer to the end; values
    // must still find it, and the local addition, after this reorder.
    "text-0": textLayer("text-0", 0), local: textLayer("local", layerCount),
  },
}));
const masterBytes = packMaster(master, {});
const labelBytes = labels.map((label) => packLabel(label, archiveAssets));
const fontDir = new URL("../src/assets/fonts/", import.meta.url);
const fonts = Object.fromEntries([
  ["regular", "Poppins-Regular.ttf"], ["semibold", "Poppins-SemiBold.ttf"], ["bold", "Poppins-Bold.ttf"],
].map(([face, file]) => [face, new Uint8Array(readFileSync(new URL(file, fontDir)))])) as Assets["fonts"];
const measure = await pdfMeasureFace({ poppins: fonts }, "poppins");
const exportAssets: Assets = { fonts, images: { texture: { kind: "png", bytes: texture.bytes } }, title: "Benchmark" };

type Doc = { master: Master; label: LabelFile };
function resolved(doc: Doc) {
  return resolveLayers(doc.master, doc.label.enabledVariants, doc.label.values, doc.label.overrides);
}
function verifyResolved(doc: Doc, result: { layers: Layer[]; warnings: string[]; errors: Record<string, string> }) {
  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.warnings, []);
  assert.equal(result.layers.length, layerCount + 2);
  const texts = result.layers.filter((l): l is TextLayer => l.kind === "text");
  for (const layer of texts) assert.equal(layer.lines[0].text, doc.label.values[layer.id]);
  assert.deepEqual(texts.slice(-2).map((l) => l.id), ["text-0", "local"]);
}
const samples: Record<string, number[]> = {};
function timed<T>(phase: string, run: () => T): T {
  const start = performance.now();
  const value = run();
  (samples[phase] ??= []).push(performance.now() - start);
  return value;
}
async function timedAsync<T>(phase: string, run: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const value = await run();
  (samples[phase] ??= []).push(performance.now() - start);
  return value;
}
async function verifyPdf(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 1);
  const page = pdf.getPage(0);
  assert.equal(page.getWidth(), PAGE.w);
  assert.equal(page.getHeight(), PAGE.h);
  let streams = "";
  const contents = page.node.Contents();
  assert(contents);
  const refs = "asArray" in contents ? contents.asArray() : [contents];
  for (const ref of refs) {
    const stream = pdf.context.lookup(ref);
    assert(stream instanceof PDFRawStream);
    streams += new TextDecoder().decode(decodePDFRawStream(stream).decode());
  }
  assert.equal((streams.match(/\bTj\b/g) ?? []).length, layerCount + 1, "PDF must draw every text layer");
  const spaces = page.node.Resources()!.lookup(PDFName.of("ColorSpace"), PDFDict);
  const white = spaces.lookup(PDFName.of("CSW"), PDFArray);
  assert.equal(white.lookup(0, PDFName).decodeText(), "Separation");
  assert.equal(white.lookup(1, PDFName).decodeText(), "White Ink");
  assert(streams.includes("/CSW cs\n1 scn"), "PDF must paint white ink");
  const images = pdf.context.enumerateIndirectObjects().filter(([, obj]) =>
    obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"));
  assert.equal(images.length, 1, "background image must be embedded exactly once");
}
let expectedPdfHash: string | undefined;
let expectedResolvedHash: string | undefined;
let exportedBytes = 0;
// One unrecorded warm-up iteration excludes font/parser/module startup. Every
// sample is still verified; all timings exclude assertions and fixture setup.
for (let iteration = -1; iteration < iterations; iteration++) {
  const docs = labelBytes.map((bytes, tab) => {
    const { doc, result, assets } = timed("open", () => {
      const { master: openedMaster } = unpackMaster(masterBytes);
      const { label, assets } = unpackLabel(bytes);
      if (!label) throw new Error("Generated label did not open as v3");
      const doc = checkLabelBindings({ master: openedMaster, label });
      return { doc, result: resolved(doc), assets };
    });
    assert.deepEqual(doc.master, master);
    assert.deepEqual(doc.label, labels[tab]);
    assert.deepEqual(assets, archiveAssets);
    verifyResolved(doc, result);
    return doc;
  });
  let history = resetTo(docs[0]);
  for (let step = 0; step < steps; step++) {
    const id = `text-${(layerCount - 1 - step % layerCount)}`;
    const result = timed("edit", () => {
      const next = checkLabelBindings(setContentIn(history.present, id, `Edit ${step}`, false), history.present);
      history = pushed(history, next, false);
      return resolved(next);
    });
    verifyResolved(history.present, result);
  }
  const edited = history.present;
  for (let step = 0; step < Math.min(steps, 100); step++) {
    const result = timed("undo", () => { history = undone(history); return resolved(history.present); });
    verifyResolved(history.present, result);
  }
  if (steps <= 100) assert.equal(history.present, docs[0]);
  for (let step = 0; step < Math.min(steps, 100); step++) {
    const result = timed("redo", () => { history = redone(history); return resolved(history.present); });
    verifyResolved(history.present, result);
  }
  assert.equal(history.present, edited);
  docs[0] = edited;
  for (let step = 0; step < steps; step++) {
    const doc = docs[step % docs.length];
    const result = timed("switch", () => resolved(doc));
    verifyResolved(doc, result);
  }
  const source = docs[0];
  const saved = timed("save", () => packLabel(source.label, archiveAssets));
  assert.deepEqual(unpackLabel(saved), { label: source.label, assets: archiveAssets });
  const result = timed("resolve", () => resolved(source));
  verifyResolved(source, result);
  const resolvedHash = hash(JSON.stringify(result));
  expectedResolvedHash ??= resolvedHash;
  assert.equal(resolvedHash, expectedResolvedHash);
  const items = timed("plan", () => planLayers(result.layers, measure, { custom: { texture: { aspect: 1 } } }));
  assert.equal(items.filter((item) => item.kind === "text").length, layerCount + 1);
  const pdf = await timedAsync("export", () => buildPrintPdf(items, exportAssets));
  await verifyPdf(pdf);
  const pdfHash = hash(pdf);
  expectedPdfHash ??= pdfHash;
  assert.equal(pdfHash, expectedPdfHash, "identical documents must export byte-identical PDFs");
  exportedBytes = pdf.length;
  if (iteration === -1) for (const phase of Object.keys(samples)) samples[phase] = [];
}
const report = {
  schema: 1,
  runtime: { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model },
  fixture: { textLayers: layerCount, tabs: labels.length, imageEdge, imageBytes: texture.bytes.length,
    masterBytes: masterBytes.length, labelBytes: labelBytes.map((bytes) => bytes.length), steps, iterations },
  scope: "DOM-free app operations; each sample is one operation. No UI, GPU, native IO, or worker-transfer timings.",
  phases: Object.fromEntries(Object.entries(samples).map(([phase, values]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return [phase, { samples: sorted.length, medianMs: sorted[Math.floor(sorted.length / 2)],
      p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1], minMs: sorted[0], maxMs: sorted.at(-1) }];
  })),
  verified: { archiveRoundTrips: true, editUndoRedo: true, tabValues: true,
    drawOrder: true, pdfTextAndWhiteInk: true, embeddedImageCount: 1,
    resolvedSha256: expectedResolvedHash, pdfSha256: expectedPdfHash, exportedBytes },
};
const json = `${JSON.stringify(report, null, 2)}\n`;
if (args.output) writeFileSync(args.output, json, { flag: "wx" });
process.stdout.write(json);
