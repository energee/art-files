import { createRequire } from "node:module";
import { mkdtempSync, openAsBlob, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PNG } from "pngjs";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { buildPrintPdf, type Assets } from "../src/pdf/build";
import { PAGE } from "../src/layout";
import type { Face, PlacedBarcode, PlacedText } from "../src/plan";
import type { PlacedLayer } from "../src/planLayers";
import type { BarcodeLayer } from "../src/model/layers";
import { assets, lolevPlan } from "./fixtures";
import { run, separate, type GrayPlate } from "./print-plates";
import { processRaster } from "./ai-render";

const require = createRequire(import.meta.url);
const wasm = await openAsBlob(require.resolve("zxing-wasm/reader/zxing_reader.wasm"));
prepareZXingModule({ overrides: { wasmBinary: await wasm.arrayBuffer() } });

function png(width: number, pixels: number[]): Uint8Array {
  const image = new PNG({ width, height: 1 });
  image.data.set(pixels);
  return PNG.sync.write(image);
}

// An explicitly empty uploaded underlay, rather than the default White Ink
// flood: every spot-ink mark below must come from the actual foreground.
const knockout = png(1, [255, 255, 255, 255]);
const emptyMask: PlacedLayer = {
  kind: "page", id: "mask", role: "mask", asset: "mask", x: 0, y: 0, w: PAGE.w, h: PAGE.h,
};
const input: Assets = {
  ...assets, cmyk: true, images: { mask: { kind: "png", bytes: knockout } },
  maskPixels: { width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) },
};
const DPI = 150;
const SCALE = DPI / 72;

function ink(plate: GrayPlate, x: number, y: number): number {
  return 255 - plate.data[Math.floor(y * SCALE) * plate.width + Math.floor(x * SCALE)];
}

function bounds(item: PlacedBarcode) {
  return {
    x: Math.min(...item.footprint.map(r => r.x)) - 16,
    y: Math.min(...item.footprint.map(r => r.yTop)) - 16,
    right: Math.max(...item.footprint.map(r => r.x + r.w)) + 16,
    bottom: Math.max(...item.footprint.map(r => r.yTop + r.h)) + 16,
  };
}

async function decode(bytes: Uint8Array, code: PlacedBarcode): Promise<string[]> {
  // Like Separations Preview, the existing Poppler reader hides only the
  // White Ink OCG's magenta display alternate. GS separates the original
  // unmodified print PDF below, including its actual spot coverage.
  const raster = await processRaster(bytes, 300);
  const box = bounds(code), scale = 300 / 72;
  const left = Math.floor(box.x * scale), top = Math.floor(box.y * scale);
  const width = Math.ceil((box.right - box.x) * scale), height = Math.ceil((box.bottom - box.y) * scale);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const source = ((top + y) * raster.width + left + x) * 3;
    const target = (y * width + x) * 4;
    data[target] = raster.data[source];
    data[target + 1] = raster.data[source + 1];
    data[target + 2] = raster.data[source + 2];
    data[target + 3] = 255;
  }
  const codes = await readBarcodes({ data, width, height } as ImageData,
    { formats: ["UPCA", "EAN13", "Code128"], tryHarder: true });
  return codes.map(code => code.text);
}

const symbols = [
  { symbology: "upc-a", value: "850051366224", decoded: "0850051366224" },
  { symbology: "ean-13", value: "4006381333931", decoded: "4006381333931" },
  { symbology: "code-128", value: "LOT-2027-01", decoded: "LOT-2027-01" },
] as const;

async function barcode(symbology: BarcodeLayer["symbology"], value: string, rotation: 0 | 90): Promise<PlacedLayer[]> {
  return (await lolevPlan({ extra: [{
    kind: "barcode", id: "retail", name: "Retail", enabled: true, anchor: "left", x: 72, y: 185,
    symbology, value, rotation, moduleW: 1, h: 40, solidBackground: true,
    style: { fill: "cmyk(0,0,0,100)", layer: "metallic", stroke: "#ffffff", strokeLayer: "white", strokeWidth: 15 },
  }] })).filter(item => item.id === "retail");
}

it.each(symbols.flatMap(symbol => [0, 90].map(rotation => ({ ...symbol, rotation: rotation as 0 | 90 }))))(
  "reads combined-print $symbology at $rotation degrees beside alpha artwork and independent masks",
  async ({ symbology, value, decoded, rotation }) => {
    const dir = mkdtempSync(join(tmpdir(), "print-combinations-"));
    try {
      const codeItems = await barcode(symbology, value, rotation);
      const code = codeItems.find((item): item is PlacedBarcode => item.kind === "barcode");
      expect(code).toBeDefined();
      const box = bounds(code!);
      const alpha = png(3, [255, 0, 0, 0, 255, 0, 0, 128, 255, 0, 0, 255]);
      const items: PlacedLayer[] = [
        emptyMask,
        // Dark process art sits under the barcode including its quiet zone.
        // Only the production solid backing/keyline can make it scannable.
        { kind: "paths", id: "dark-art", x: box.x, y: box.y, paths: [`M0 0H${box.right - box.x}V${box.bottom - box.y}H0Z`],
          fill: "cmyk(0,0,0,100)", layer: "metallic", stroke: null },
        { kind: "paths", id: "cyan", x: 72, y: 72, paths: ["M0 0H144V48H0Z"],
          fill: "cmyk(100,0,0,0)", layer: "metallic", stroke: null },
        { kind: "image", id: "red-alpha", asset: "alpha", x: 72, y: 72, w: 144, h: 48 },
        { kind: "image", id: "alpha-knockout", asset: "alpha", x: 72, y: 72, w: 144, h: 48,
          printMask: { effect: "metallic", invert: false } },
        // A nested vector counter must remain empty on process and spot
        // plates, even when alpha masks have just changed graphics state.
        { kind: "paths", id: "ring", x: 260, y: 72, paths: ["M0 0H96V48H0Z M24 12H72V36H24Z"],
          fillRule: "evenodd", fill: "cmyk(100,0,100,0)", layer: "white", stroke: null },
        ...codeItems,
      ];
      const bytes = await buildPrintPdf(items, { ...input, images: { ...input.images, alpha: { kind: "png", bytes: alpha } } });
      expect(await decode(bytes, code!)).toEqual([decoded]);
      const plates = separate(dir, "plates", bytes, DPI);
      const row = (name: string) => [96, 144, 192].map(x => ink(plates.get(name)!, x, 96));
      // Exact source-over arithmetic, not a baseline generated by another
      // production builder: red alpha [0,128,255] over solid process cyan.
      expect(row("Cyan")).toEqual([255, 127, 0]);
      expect(row("Magenta")).toEqual([0, 128, 255]);
      expect(row("Yellow")).toEqual([0, 128, 255]);
      expect(row("Black")).toEqual([0, 0, 0]);
      // Ordinary art adds alpha-shaped white; a later metallic mask removes
      // that same coverage: a * (1-a), hence [0,64,0], not [0,128,255].
      expect(row("White Ink")).toEqual([0, 64, 0]);
      for (const name of ["Cyan", "Yellow", "White Ink"]) {
        expect(ink(plates.get(name)!, 272, 96), `${name}: ring body`).toBe(255);
        expect(ink(plates.get(name)!, 308, 96), `${name}: open counter`).toBe(0);
        expect(ink(plates.get(name)!, 368, 96), `${name}: outside ring`).toBe(0);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
);

it("does not decode caption digits when the printed Code 128 bars are obscured", async () => {
  const items = await barcode("code-128", "LOT-2027-01", 0);
  const code = items.find((item): item is PlacedBarcode => item.kind === "barcode")!;
  expect(await decode(await buildPrintPdf([emptyMask, ...items], input), code)).toEqual(["LOT-2027-01"]);
  const box = bounds(code);
  const cover: PlacedLayer = {
    kind: "paths", id: "damaged-bars", x: box.x + (box.right - box.x) / 3, y: box.y,
    paths: [`M0 0H${(box.right - box.x) / 3}V${box.bottom - box.y}H0Z`],
    fill: "cmyk(0,0,0,100)", layer: "metallic", stroke: null,
  };
  expect(await decode(await buildPrintPdf([emptyMask, ...items, cover], input), code)).toEqual([]);
});

it.each([false, true])("preserves open O counters, tracking and all three weights in printed type (rotated %s)", async rotated => {
  const dir = mkdtempSync(join(tmpdir(), "print-typography-"));
  try {
    const faces: Face[] = ["regular", "semibold", "bold"];
    const glyphs: PlacedText[] = faces.flatMap((face, row) => [0, 8].map((tracking, column) => ({
      kind: "text", id: `${face}-${tracking}`, text: "OO", face, size: 40, w: 100, tracking,
      x: rotated ? 110 + row * 100 : 70 + column * 170,
      y: rotated ? 150 + column * 170 : 85 + row * 90,
      rotated, fill: "cmyk(0,0,0,100)", layer: "white", stroke: null,
    })));
    const caption: PlacedText = {
      kind: "text", id: "unicode", text: "Café fi fl 6%", face: "regular", size: 12, w: 150, tracking: 0,
      x: 400, y: 50, rotated: false, fill: "cmyk(0,0,0,100)", layer: "white", stroke: null,
    };
    const bytes = await buildPrintPdf([emptyMask, ...glyphs, caption], input);
    writeFileSync(join(dir, "type.pdf"), bytes);
    run("pdftotext", ["-enc", "UTF-8", join(dir, "type.pdf"), join(dir, "type.txt")]);
    expect(readFileSync(join(dir, "type.txt"), "utf8")).toContain("Café fi fl 6%");
    const plates = separate(dir, "type", bytes, DPI);
    const black = plates.get("Black")!, white = plates.get("White Ink")!;
    const advances: number[] = [];
    const stemWidths: number[] = [];
    for (const glyph of glyphs) {
      // Sample midway through the cap height, along the reading direction.
      // Each O must have two solid stems separated by an unprinted counter.
      // The expected four stems are semantic glyph geometry, not a snapshot.
      for (const [name, plate] of [["Black", black], ["White Ink", white]] as const) {
        const spans: { start: number; end: number }[] = [];
        let inStem = false;
        for (let px = 0; px < Math.ceil(90 * SCALE); px++) {
          const along = px / SCALE;
          const x = rotated ? glyph.x - 14 : glyph.x + along;
          const y = rotated ? glyph.y - along : glyph.y - 14;
          const solid = ink(plate, x, y) > 240;
          if (solid && !inStem) spans.push({ start: px, end: px });
          if (solid) spans[spans.length - 1].end = px;
          inStem = solid;
        }
        // Text hinting and the outlined spot pass differ at edges. Check
        // both against glyph semantics independently, not against each other.
        expect(spans, `${name}: ${glyph.id}`).toHaveLength(4);
        for (const span of spans) expect(span.end - span.start, `${name}: ${glyph.id}: solid stem`).toBeGreaterThan(1);
        // Even the bold face's counters must exceed one third of an em.
        expect(spans[1].start - spans[0].end, `${name}: ${glyph.id}: first open counter`).toBeGreaterThan(glyph.size * SCALE / 3);
        expect(spans[3].start - spans[2].end, `${name}: ${glyph.id}: second open counter`).toBeGreaterThan(glyph.size * SCALE / 3);
        advances.push(spans[2].start - spans[0].start);
        stemWidths.push(spans.reduce((total, span) => total + span.end - span.start + 1, 0));
      }
    }
    for (let row = 0; row < faces.length; row++) for (let plate = 0; plate < 2; plate++) {
      // One internal 8pt tracking gap, in either reading direction. Allow
      // one pixel of quantization per edge, not arbitrary visual drift.
      expect(Math.abs(advances[row * 4 + 2 + plate] - advances[row * 4 + plate] - 8 * SCALE)).toBeLessThanOrEqual(2);
    }
    for (let sample = 0; sample < 4; sample++) {
      // A renderer that silently substitutes regular for every face must
      // fail even though all three strings would still have O-shaped holes.
      expect(stemWidths[4 + sample], "semibold stems exceed regular").toBeGreaterThan(stemWidths[sample]);
      expect(stemWidths[8 + sample], "bold stems exceed semibold").toBeGreaterThan(stemWidths[4 + sample]);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
