import { encode } from "jpeg-js";
import { PNG } from "pngjs";
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { rasterInventory } from "../src/ai/rasterInventory";
import { buildAiFile, type Assets } from "../src/pdf/build";
import type { ImageLayer } from "../src/model/layers";
import type { PlacedImage } from "../src/plan";
import { planLayers, type PlacedLayer } from "../src/planLayers";
import * as L from "../src/layout";
import { assets, contentStreamText, measure } from "./fixtures";

const png = (width: number, height: number, pixel = (x: number, y: number) => [x % 256, y % 256, 127, 255]) => {
  const image = new PNG({ width, height });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) image.data.set(pixel(x, y), (y * width + x) * 4);
  return new Uint8Array(PNG.sync.write(image));
};
const image = (asset: string, w: number, h: number): PlacedImage => ({ kind: "image", id: asset, asset, x: 10, y: 20, w, h });
const job = (bytes: Uint8Array, kind: "png" | "jpg" = "png"): Assets => ({ ...assets, images: { art: { kind, bytes } } });
const layer = (extra: Partial<ImageLayer> = {}): ImageLayer => ({
  kind: "image", id: "art", name: "Art", asset: "art", enabled: true, anchor: "left", x: 0, y: 0,
  w: 288, h: 288, style: { fill: "#000000", layer: "white" }, ...extra,
});
const encoded = png(1200, 600);

it("reports each shared placement at its actual horizontal and vertical PPI", () => {
  const result = rasterInventory([image("art", 288, 144), image("art", 576, 288), image("art", 288, 288)], job(encoded));
  expect(result).toEqual([
    { asset: "art", px: [1200, 600], placedPt: [288, 144], ppi: [300, 300], embedded: true },
    { asset: "art", px: [1200, 600], placedPt: [576, 288], ppi: [150, 150], embedded: true },
    { asset: "art", px: [1200, 600], placedPt: [288, 288], ppi: [300, 150], embedded: true },
  ]);
});

it("uses the full real cover fit and contain fit, not the cropped page or image envelope", async () => {
  const geometry = { bleedIn: 0.125, dpi: 1200 };
  const items = L.withGeometry(geometry, () => planLayers([
    layer({ id: "cover", role: "background", fit: "cover" }), layer({ id: "contain", fit: "contain", y: 60 }),
  ], measure, { custom: { art: { aspect: 2, art: { kind: "raster", w: 1200, h: 600 } } } }));
  const inventory = rasterInventory(items, { ...job(encoded), geometry });
  expect(inventory[0]).toEqual({ asset: "art", px: [1200, 600], placedPt: [756, 378], ppi: [800 / 7, 800 / 7], embedded: true });
  expect(inventory[1]).toEqual({ asset: "art", px: [1200, 600], placedPt: [288, 144], ppi: [300, 300], embedded: true });
  const bytes = await buildAiFile(items, { ...job(encoded), geometry });
  const stream = await contentStreamText(bytes);
  for (const row of inventory) expect(stream).toContain(`${row.placedPt[0]} 0 0 ${row.placedPt[1]} 0 0 cm`);
  const doc = await PDFDocument.load(bytes);
  const rgb = imageStreams(doc).filter((o) => String(o.dict.get(PDFName.of("ColorSpace"))) === "/DeviceRGB");
  expect(rgb).toHaveLength(1);
  expect(String(rgb[0].dict.get(PDFName.of("Width")))).toBe("1200");
  expect(String(rgb[0].dict.get(PDFName.of("Height")))).toBe("600");
});

it("reads JPEG pixels and embeds the original DCT bytes", async () => {
  const source = new Uint8Array(encode({ width: 12, height: 8, data: new Uint8Array(12 * 8 * 4).fill(255) }, 90).data);
  expect(rasterInventory([image("art", 144, 72)], job(source, "jpg"))).toEqual([
    { asset: "art", px: [12, 8], placedPt: [144, 72], ppi: [6, 8], embedded: true },
  ]);
  const doc = await PDFDocument.load(await buildAiFile([image("art", 144, 72)], job(source, "jpg")));
  const jpeg = imageStreams(doc).find((o) => String(o.dict.get(PDFName.of("Filter"))) === "/DCTDecode")!;
  expect(jpeg.getContents()).toEqual(source);
});

it("inventories uploaded page-mask pixels and independent print masks at their own placements", async () => {
  const maskBytes = png(8, 4, (x, y) => [x * 30, 156, 215, y * 60]);
  const decoded = PNG.sync.read(Buffer.from(maskBytes));
  const maskPixels = { width: 8, height: 4, data: new Uint8ClampedArray(decoded.data) };
  const items: PlacedLayer[] = [
    { kind: "page", id: "mask", role: "mask", asset: "upload", x: -20, y: -10, w: 576, h: 288 },
    { ...image("art", 144, 72), printMask: { effect: "metallic", invert: true } },
    { ...image("art", 72, 36), printMask: { effect: "white", invert: false } },
  ];
  // The uploaded mask is built from decoded pixels, not this stored PNG's size.
  const inputs: Assets = { ...assets, maskPixels, images: { art: { kind: "png", bytes: maskBytes }, upload: { kind: "png", bytes: encoded } } };
  expect(rasterInventory(items, inputs)).toEqual([
    { asset: "upload", px: [8, 4], placedPt: [576, 288], ppi: [1, 1], embedded: true },
    { asset: "art", px: [8, 4], placedPt: [144, 72], ppi: [4, 4], embedded: true },
    { asset: "art", px: [8, 4], placedPt: [72, 36], ppi: [8, 8], embedded: true },
  ]);
  const doc = await PDFDocument.load(await buildAiFile(items, inputs));
  const spot = imageStreams(doc).filter((o) => String(o.dict.lookup(PDFName.of("ColorSpace"))).startsWith("[ /Separation /White#20Ink"));
  const uploaded = spot.find((o) => {
    const samples = decodePDFRawStream(o).decode();
    return samples[0] === 255 && samples[1] === 225;
  })!;
  expect(uploaded).toBeDefined();
  expect(Array.from(decodePDFRawStream(uploaded).decode())).toEqual(Array.from({ length: 32 }, (_, i) => 255 - maskPixels.data[i * 4]));
  const alpha = uploaded.dict.lookup(PDFName.of("SMask"));
  if (!(alpha instanceof PDFRawStream)) throw new Error("Expected embedded mask alpha");
  expect(decodePDFRawStream(alpha).decode())
    .toEqual(new Uint8Array(Array.from({ length: 32 }, (_, i) => maskPixels.data[i * 4 + 3])));
});

it("skips absent, empty, null and SVG art just as the builder does", async () => {
  const items: PlacedLayer[] = [image("missing", 72, 72), image("", 72, 72), image("null", 72, 72), image("svg", 72, 72),
    { kind: "page", id: "absent-mask", role: "mask", asset: "missing", x: 0, y: 0, w: 72, h: 72 },
    { kind: "page", id: "svg-background", role: "background", asset: "svg", x: 0, y: 0, w: 72, h: 72 }];
  const inputs = { ...assets, images: { null: null, svg: { kind: "svg" as const, svg: "<svg/>" }, unused: { kind: "png" as const, bytes: new Uint8Array() } } };
  expect(rasterInventory(items, inputs)).toEqual([]);
  expect(imageStreams(await PDFDocument.load(await buildAiFile(items, inputs)))).toEqual([]);
});

it.each([0, -1, NaN, Infinity])("rejects invalid placed dimensions (%s) instead of reporting misleading PPI", (value) => {
  for (const field of ["w", "h"] as const) expect(() => rasterInventory([{ ...image("art", 72, 72), [field]: value }], job(encoded))).toThrow(/art.*(placement|dimension)/i);
});

it("rejects a zero-pixel PNG and non-finite placement coordinates", () => {
  const emptyWidth = encoded.slice();
  new DataView(emptyWidth.buffer).setUint32(16, 0);
  expect(() => rasterInventory([image("art", 72, 72)], job(emptyWidth))).toThrow(/art.*PNG/i);
  for (const field of ["x", "y"] as const)
    expect(() => rasterInventory([{ ...image("art", 72, 72), [field]: NaN }], job(encoded))).toThrow(/art.*placement/i);
});

it.each(["png", "jpg"] as const)("rejects invalid %s metadata with the asset id", (kind) => {
  expect(() => rasterInventory([image("art", 72, 72)], job(new Uint8Array([1, 2, 3]), kind))).toThrow(/art/);
  const truncated = kind === "png" ? encoded.subarray(0, 20) : new Uint8Array([255, 216, 255, 224, 255, 255]);
  expect(() => rasterInventory([image("art", 72, 72)], job(truncated, kind))).toThrow(/art/);
});

it("rejects missing, invalid or mismatched decoded uploaded masks", () => {
  const items: PlacedLayer[] = [{ kind: "page", role: "mask", id: "mask", asset: "art", x: 0, y: 0, w: 72, h: 72 }];
  expect(() => rasterInventory(items, job(encoded))).toThrow(/mask.*pixels/i);
  // The combined builder uses the decoded mask whenever its page asset is
  // present, even if the original source was vector art.
  expect(rasterInventory(items, {
    ...assets, images: { art: { kind: "svg", svg: "<svg/>" } },
    maskPixels: { width: 1, height: 1, data: new Uint8ClampedArray(4) },
  })).toEqual([{ asset: "art", px: [1, 1], placedPt: [72, 72], ppi: [1, 1], embedded: true }]);
  for (const maskPixels of [
    { width: 0, height: 1, data: new Uint8ClampedArray() },
    { width: 1.5, height: 1, data: new Uint8ClampedArray(6) },
    { width: 2, height: 1, data: new Uint8ClampedArray(4) },
  ]) expect(() => rasterInventory(items, { ...job(encoded), maskPixels })).toThrow(/mask/i);
});

function imageStreams(doc: PDFDocument): PDFRawStream[] {
  return doc.context.enumerateIndirectObjects().map(([, o]) => o)
    .filter((o): o is PDFRawStream => o instanceof PDFRawStream && String(o.dict.get(PDFName.of("Subtype"))) === "/Image");
}

describe("lossless AI embedding", () => {
  it.each([
    ["checkerboard", 64, 48, (x: number, y: number) => ((x >> 2) + (y >> 2)) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255]],
    ["alpha edges", 32, 16, (x: number, y: number) => [x * 8, y * 16, 255 - x * 8, Math.min(255, Math.min(x, 31 - x, y, 15 - y) * 40)]],
  ] as const)("preserves every source pixel and alpha sample for %s", async (_, width, height, pixel) => {
    const bytes = png(width, height, pixel);
    const source = PNG.sync.read(Buffer.from(bytes));
    const items = [image("art", 288, 144), image("art", 576, 288)];
    const inventory = rasterInventory(items, job(bytes));
    const doc = await PDFDocument.load(await buildAiFile(items, job(bytes)));
    const art = imageStreams(doc).filter((o) => String(o.dict.get(PDFName.of("ColorSpace"))) === "/DeviceRGB");
    expect(art).toHaveLength(1);
    expect(inventory.map((r) => r.px)).toEqual([[width, height], [width, height]]);
    const embedded = art[0];
    expect(String(embedded.dict.get(PDFName.of("Filter")))).toBe("/FlateDecode");
    expect(Number(String(embedded.dict.get(PDFName.of("Width"))))).toBe(width);
    expect(Number(String(embedded.dict.get(PDFName.of("Height"))))).toBe(height);
    const rgb = decodePDFRawStream(embedded).decode();
    const smask = embedded.dict.lookup(PDFName.of("SMask"));
    if (smask && !(smask instanceof PDFRawStream)) throw new Error("Expected an alpha stream");
    const alpha = smask ? decodePDFRawStream(smask).decode() : new Uint8Array(width * height).fill(255);
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
      rgba[i * 4 + 3] = alpha[i];
    }
    expect(rgba).toEqual(new Uint8Array(source.data));
  });
});
