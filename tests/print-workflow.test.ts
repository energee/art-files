// @vitest-environment happy-dom
// Exercise the editor's real export entrypoints, then inspect the saved files
// and RIP them. Only platform I/O (font fetch, PNG decode and save) is adapted
// for Node; planning, profile storage, colour conversion and both builders run.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { PNG } from "pngjs";
import type * as AssetIO from "../src/assets/io";
import { PAGE, SHIPPED_BLEED_IN, setBleed } from "../src/layout";
import { PAGE_ART_ID, type Layer } from "../src/model/layers";
import { notify } from "../src/notify";
import { savePrinterProfile } from "../src/printerProfiles";
import { setCmykPdf } from "../src/settings";
import { useExport } from "../src/useExport";
import { contentStreamText } from "./fixtures";
import { printerProfile } from "./icc-fixture";
import { separate, type GrayPlate } from "./print-plates";

const output = vi.hoisted(() => ({ saved: [] as { bytes: Uint8Array; name: string }[] }));
vi.mock("../src/files", () => ({
  saveThrough: async (bytes: Uint8Array, options: { name: string }) => {
    output.saved.push({ bytes, name: options.name });
    return { bytes, name: options.name };
  },
  nativeExists: async () => false,
}));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(),
  // Mock factories are hoisted before static fixture imports initialize.
  loadFonts: async () => (await import("./fixtures")).assets.fonts,
}));
vi.mock("../src/assets/io", async (real) => ({
  ...await real<typeof AssetIO>(),
  rasterPixelsNatural: async (bytes: Uint8Array) => {
    const png = PNG.sync.read(Buffer.from(bytes));
    return { data: png.data, width: png.width, height: png.height };
  },
}));

const metallic = { fill: "cmyk(65,15,0,0)", layer: "metallic" } as const;
const blackKeyline = { stroke: "cmyk(0,0,0,100)", strokeWidth: 25, strokeLayer: "white" } as const;
const gold = { fill: "#d0b070", layer: "metallic", ...blackKeyline, strokeWidth: 15, letterSpacing: 3 } as const;
const emblem = '<svg viewBox="0 0 80 80"><path d="M0 0H80V80H0Z M20 20V60H60V20Z"/></svg>';

function png(width: number, height: number, pixels: number[]): Uint8Array {
  const image = new PNG({ width, height });
  image.data.set(pixels);
  return PNG.sync.write(image);
}

// White ink under the left half, bare foil on the right. A small collaborator
// raster on the foil side must still supply its own alpha-shaped white base.
const mask = png(2, 1, [0, 0, 255, 255, 255, 255, 255, 255]);
const partner = png(3, 1, [208, 176, 112, 255, 208, 176, 112, 128, 208, 176, 112, 0]);
const layers: Layer[] = [
  { id: "mask", name: "Stock / foil mask", kind: "image", enabled: true, anchor: "left", x: 0, y: 0,
    w: PAGE.w, h: PAGE.h, role: "mask", fit: "cover", asset: PAGE_ART_ID.mask, style: metallic },
  { id: "emblem", name: "Keylined metallic emblem", kind: "image", enabled: true, anchor: "left", x: 40, y: 45,
    w: 80, h: 80, asset: "emblem", style: { ...metallic, ...blackKeyline } },
  { id: "name", name: "Beer name", kind: "text", enabled: true, anchor: "left", x: 180, y: 45,
    align: "left", size: 38, faces: { base: "bold", bold: "bold" }, style: gold,
    lines: [{ text: "BOB 08", ...gold }] },
  { id: "description", name: "Description", kind: "text", enabled: true, anchor: "left", x: 180, y: 125,
    align: "left", size: 12, width: 280, style: metallic,
    lines: [{ text: "India Pale Ale · 6% alc by vol", ...metallic },
      { text: "Brewed for bright days. **Fresh hops.**", ...metallic }] },
  { id: "barcode", name: "Retail UPC", kind: "barcode", enabled: true, anchor: "left", x: 40, y: 245,
    value: "850051366040", symbology: "upc-a", moduleW: 1, h: 45, solidBackground: true,
    style: { fill: "cmyk(0,0,0,100)", layer: "metallic", stroke: "#ffffff", strokeLayer: "white", strokeWidth: 15 } },
  { id: "partner", name: "Transparent partner logo", kind: "image", enabled: true, anchor: "left", x: 400, y: 245,
    w: 90, h: 30, asset: "partner", style: metallic },
];

let api: { buildFull(): Promise<void>; exportAi(): Promise<void> };
function Probe() {
  api = useExport({
    drawLayers: layers, family: "poppins", title: "BOB 08", exportBase: "BOB-08", exportAgain: () => {},
    liveImages: { partner: { image: { kind: "png", bytes: partner }, name: "partner.png", previewUrl: "", aspect: 3 } },
    planAssets: () => ({ custom: {
      emblem: { aspect: 1, art: { kind: "svg", svg: emblem } }, partner: { aspect: 3 },
      [PAGE_ART_ID.mask]: { aspect: 2 },
    } }),
    pageArt: () => ({ maskPng: mask }),
  });
  return null;
}

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  output.saved = [];
  setCmykPdf(false);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const DPI = 600;
const SCALE = DPI / 72;
function ink(plates: Map<string, GrayPlate>, name: string, x: number, y: number): number {
  const plate = plates.get(name)!;
  return 255 - plate.data[Math.floor(y * SCALE) * plate.width + Math.floor(x * SCALE)];
}

function regionInk(plates: Map<string, GrayPlate>, name: string, x: number, y: number, width: number, height: number): number {
  const plate = plates.get(name)!;
  let total = 0;
  for (let row = Math.floor(y * SCALE); row < (y + height) * SCALE; row++)
    for (let col = Math.floor(x * SCALE); col < (x + width) * SCALE; col++)
      total += 255 - plate.data[row * plate.width + col];
  return total / (SCALE * SCALE);
}

// Count enclosed unprinted regions in the title, independently of the font
// shaper/outliner. B O B 0 8 has eight counters, which must remain open even
// after the black keyline is expanded to filled Illustrator paths.
function titleCounters(plates: Map<string, GrayPlate>): number[] {
  const x = Math.floor(175 * SCALE), y = Math.floor(40 * SCALE);
  const width = Math.ceil(240 * SCALE), height = Math.ceil(55 * SCALE);
  const visited = new Uint8Array(width * height);
  const process = ["Cyan", "Magenta", "Yellow", "Black"].map((name) => plates.get(name)!);
  const blank = (at: number) => {
    const px = x + at % width, py = y + Math.floor(at / width);
    return process.every((plate) => plate.data[py * plate.width + px] > 240);
  };
  const counters: number[] = [];
  for (let start = 0; start < visited.length; start++) {
    if (visited[start] || !blank(start)) continue;
    const queue = [start];
    visited[start] = 1;
    let edge = false;
    for (let i = 0; i < queue.length; i++) {
      const at = queue[i], col = at % width, row = Math.floor(at / width);
      if (!col || col === width - 1 || !row || row === height - 1) edge = true;
      for (const next of [col ? at - 1 : -1, col < width - 1 ? at + 1 : -1,
        row ? at - width : -1, row < height - 1 ? at + width : -1]) {
        if (next < 0 || visited[next] || !blank(next)) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }
    if (!edge && queue.length >= SCALE * SCALE) counters.push(queue.length);
  }
  return counters;
}

it("exports a profiled metallic label to PDF and outlined Illustrator without losing press plates", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  setBleed(SHIPPED_BLEED_IN);
  const profile = printerProfile();
  // An independent 1px RIP reference, not the production colour converter.
  const goldCmyk = execFileSync("gs", [
    "-q", "-dBATCH", "-dNOPAUSE", "-sDEVICE=pamcmyk32", "-g1x1", "-r72", "-sOutputFile=%stdout",
    "-dRenderIntent=1", "-dBlackPtComp=1", "-c",
    "208 255 div 176 255 div 112 255 div setrgbcolor 0 0 1 1 rectfill showpage",
  ]).subarray(-4);
  setCmykPdf(true, await savePrinterProfile(profile));
  const failed = vi.spyOn(notify, "error");
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(createElement(Probe)); });
  await act(async () => { await api.buildFull(); });
  await act(async () => { await api.exportAi(); });
  expect(failed.mock.calls).toEqual([]);
  expect(output.saved.map(({ name }) => name)).toEqual(["BOB-08.pdf", "BOB-08.ai"]);

  const dir = mkdtempSync(join(tmpdir(), "print-workflow-"));
  try {
    const rendered = [];
    for (const { bytes, name } of output.saved) {
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount(), name).toBe(1);
      const page = doc.getPage(0);
      expect(page.getTrimBox(), name).toEqual({ x: 4.56, y: 4.56, width: 576, height: 360 });
      expect(page.getBleedBox(), name).toEqual(page.getMediaBox());
      const intent = doc.catalog.lookup(PDFName.of("OutputIntents"), PDFArray).lookup(0, PDFDict);
      const embedded = intent.lookup(PDFName.of("DestOutputProfile"));
      if (!(embedded instanceof PDFRawStream)) throw new Error(`${name}: missing ICC profile stream`);
      expect(embedded.dict.get(PDFName.of("N"))?.toString(), name).toBe("4");
      expect(Buffer.from(decodePDFRawStream(embedded).decode()), name).toEqual(Buffer.from(profile.bytes));

      const resources = page.node.Resources()!;
      const space = resources.lookup(PDFName.of("ColorSpace"), PDFDict).lookup(PDFName.of("CSW"));
      expect(String(space), name).toMatch(/^\[ \/Separation \/White#20Ink \/DeviceCMYK/);
      const state = resources.lookup(PDFName.of("ExtGState"), PDFDict).lookup(PDFName.of("GSW"), PDFDict);
      expect(String(state.get(PDFName.of("OP"))), name).toBe("true");
      expect(String(state.get(PDFName.of("op"))), name).toBe("true");
      const stream = await contentStreamText(bytes);
      expect(stream, name).toContain("0.65 0.15 0 0 k");
      expect(stream, name).not.toMatch(/\b(?:rg|RG)\b/);
      const images = doc.context.enumerateIndirectObjects().flatMap(([, obj]) =>
        obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image") ? [obj] : []);
      expect(images.some((image) => image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceRGB")), name).toBe(false);
      const raster = images.find((image) => image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceCMYK"))!;
      expect(raster.dict.get(PDFName.of("Width"))?.toString(), name).toBe("3");
      expect(raster.dict.has(PDFName.of("SMask")), name).toBe(true);
      const pixels = decodePDFRawStream(raster).decode();
      const fills = [...stream.matchAll(/^([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) k$/gm)]
        .map((match) => match.slice(1).map(Number));
      for (let channel = 0; channel < 4; channel++)
        expect(Math.abs(pixels[channel] - goldCmyk[channel]), `${name}: raster channel ${channel}`).toBeLessThanOrEqual(4);
      expect(fills.some((fill) => fill.every((value, channel) =>
        Math.abs(value * 255 - goldCmyk[channel]) <= 4)), `${name}: profiled gold type`).toBe(true);
      if (name.endsWith(".ai")) {
        expect(stream).not.toMatch(/\b(?:BT|Tf|Tj|TJ|Tr)\b/);
        expect(stream).not.toMatch(/^(?:S|s|B|B\*|b|b\*)$/m);
        expect(resources.lookupMaybe(PDFName.of("Font"), PDFDict)?.keys() ?? []).toEqual([]);
      } else {
        expect(stream).toMatch(/\bBT\b/);
      }

      const plates = separate(dir, name.endsWith(".ai") ? "illustrator" : "print", bytes, DPI);
      expect([...plates.keys()].sort(), name).toEqual(["Black", "Cyan", "Magenta", "White Ink", "Yellow"]);
      // The spot must not knock out the process image or vice versa.
      expect(ink(plates, "White Ink", 20, 180), name).toBe(255);
      expect(ink(plates, "White Ink", 350, 180), name).toBe(0);
      expect(ink(plates, "Cyan", 45, 85), name).toBeCloseTo(166, 0);
      expect(ink(plates, "Magenta", 45, 85), name).toBeCloseTo(38, 0);
      expect(ink(plates, "White Ink", 45, 85), name).toBe(0); // metallic fill
      expect(ink(plates, "Black", 38, 85), name).toBe(255); // 3pt keyline
      expect(ink(plates, "White Ink", 38, 85), name).toBe(255);
      expect(ink(plates, "Black", 35, 85), name).toBe(0); // no swollen halo
      expect(ink(plates, "Cyan", 80, 85), name).toBe(0); // open emblem counter
      expect(ink(plates, "White Ink", 80, 85), name).toBe(255);
      expect([415, 445, 475].map((x) => ink(plates, "White Ink", x, 260)), name).toEqual([255, 128, 0]);
      expect(ink(plates, "Yellow", 415, 260), name).toBeGreaterThan(50); // process survives white overprint
      expect(ink(plates, "Yellow", 475, 260), name).toBe(0); // alpha is retained
      const counters = titleCounters(plates);
      expect(counters, `${name}: counter areas ${counters.join(", ")}`).toHaveLength(8);
      expect(regionInk(plates, "Black", 175, 40, 240, 55), `${name}: title keyline`).toBeGreaterThan(250 * 255);
      expect(regionInk(plates, "Black", 25, 235, 140, 80), `${name}: barcode and digits`).toBeGreaterThan(125 * 255);
      rendered.push(plates);
    }
    // Type hinting changes edge coverage slightly, not the ink dose or the
    // retail code's bars, digits and backing after Illustrator expansion.
    for (const [x, y, width, height] of [[175, 40, 240, 55], [25, 235, 140, 80]]) {
      const pdfInk = regionInk(rendered[0], "Black", x, y, width, height);
      const aiInk = regionInk(rendered[1], "Black", x, y, width, height);
      expect(aiInk / pdfInk, `outlined ink at ${x},${y}`).toBeCloseTo(1, 1);
    }
    // Unhinted outlined glyphs may move a contour by a pixel, but non-type
    // process art, alpha and White Ink remain identical in the two deliverables.
    for (const plate of ["Cyan", "Magenta", "Yellow", "Black", "White Ink"]) {
      for (const [x, y] of [[38, 85], [45, 85], [80, 85], [415, 260], [445, 260], [475, 260]])
        expect(ink(rendered[1], plate, x, y), `${plate} at ${x},${y}`).toBe(ink(rendered[0], plate, x, y));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
