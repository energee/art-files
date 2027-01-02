// pdf-cmyk.test.ts — CMYK PDF output: process vectors, printer profiles,
// embedded source profiles and raster conversion (src/pdf/cmyk.ts).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import engine from "jscolorengine";
import { describe, expect, it } from "vitest";
import { decode, encode } from "jpeg-js";
import { PNG } from "pngjs";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream } from "pdf-lib";
import { buildArtPdf, buildMaskPdf, buildPrintPdf, type Assets, type CollabImage } from "../src/pdf/build";
import type { PlacedLayer } from "../src/planLayers";
import { assets, contentStreamText, lolevPlan } from "./fixtures";
import { createPrinterTransform } from "../src/icc";
import { printerProfile } from "./icc-fixture";

const builders = { art: buildArtPdf, mask: buildMaskPdf, print: buildPrintPdf };
const path: PlacedLayer = {
  kind: "paths", id: "path", paths: ["M0 0 L10 0 L10 10 Z"], x: 100, y: 100,
  fill: "cmyk(15.5,25,70,5)", layer: "metallic",
  stroke: { fill: "cmyk(3,4,5,67.5)", layer: "white", w: 1 },
};
const raster = (kind: "image" | "background" | "mask", asset = "raster"): PlacedLayer => kind === "image"
  ? { kind, id: asset, asset, x: 10, y: 10, w: 100, h: 20 }
  : { kind: "page", role: kind, id: asset, asset, x: 0, y: 0, w: 100, h: 20 };

async function imagesIn(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const images = doc.context.enumerateIndirectObjects().flatMap(([, obj]) =>
    obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image") ? [obj] : []);
  return { doc, images };
}

/** An image's CMYK samples. A DCTDecode stream (a re-encoded JPEG) goes
 *  through Ghostscript with the image's own Decode array, so an independent
 *  decoder, not ours, checks the encoder's sample polarity. */
function inksOf(image: PDFRawStream): Uint8Array {
  if (image.dict.get(PDFName.of("Filter")) !== PDFName.of("DCTDecode")) return decodePDFRawStream(image).decode();
  const number = (key: string) => (image.dict.get(PDFName.of(key)) as unknown as { asNumber(): number }).asNumber();
  const [w, h] = [number("Width"), number("Height")];
  const file = join(mkdtempSync(join(tmpdir(), "cmyk-jpeg-")), "image.jpg");
  writeFileSync(file, image.contents);
  const decodeArray = image.dict.lookup(PDFName.of("Decode"), PDFArray).asArray().join(" ");
  const pam = execFileSync("gs", [
    "-q", "-dBATCH", "-dNOPAUSE", "-dSAFER", `--permit-file-read=${file}`, "-sDEVICE=pamcmyk32",
    `-g${w}x${h}`, "-r72", "-sOutputFile=%stdout", "-c", `${w} ${h} scale /DeviceCMYK setcolorspace
    << /ImageType 1 /Width ${w} /Height ${h} /BitsPerComponent 8 /Decode [${decodeArray}]
       /ImageMatrix [${w} 0 0 -${h} 0 ${h}] /DataSource (${file}) (r) file /DCTDecode filter >> image showpage`,
  ], { maxBuffer: 1 << 28 });
  return new Uint8Array(pam.subarray(-w * h * 4));
}

/** Unprofiled inks for RGB samples, read back from a PNG export, which keeps Flate. */
async function unprofiledInks(rgb: Uint8Array): Promise<Uint8Array> {
  const image = new PNG({ width: rgb.length / 3, height: 1 });
  for (let i = 0; i < rgb.length / 3; i++) image.data.set([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 255], i * 4);
  const { images } = await imagesIn(await buildArtPdf([raster("image")], {
    ...assets, cmyk: true, images: { raster: { kind: "png", bytes: new Uint8Array(PNG.sync.write(image)) } },
  }));
  return decodePDFRawStream(images.find((i) => i.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceCMYK"))!).decode();
}

/** JPEG re-encoding moves samples a few levels, never more than `tolerance`. */
function expectClose(actual: Uint8Array, expected: Uint8Array, tolerance: number) {
  expect(actual.length).toBe(expected.length);
  const worst = actual.reduce((max, value, i) => Math.max(max, Math.abs(value - expected[i])), 0);
  expect(worst).toBeLessThanOrEqual(tolerance);
}

function softMask(doc: PDFDocument, image: PDFRawStream) {
  const mask = doc.context.lookup(image.dict.get(PDFName.of("SMask")));
  if (!(mask instanceof PDFRawStream)) throw new Error("Missing image soft mask");
  return mask;
}

const pixels = [
  0, 0, 0, 255,       // black
  255, 255, 255, 255, // white
  128, 128, 128, 127, // neutral, partially transparent
  255, 0, 0, 0,       // transparent red retains unassociated colour
  0, 156, 215, 255,   // mask blue
  208, 176, 112, 255, // mixed colour
];
const png = new PNG({ width: 6, height: 1 });
png.data.set(pixels);
const pngBytes = new Uint8Array(PNG.sync.write(png));
const expectedInks = [
  0, 0, 0, 255,
  0, 0, 0, 0,
  0, 0, 0, 127,
  0, 255, 255, 0,
  255, 70, 0, 40,
  0, 39, 118, 47,
];
const rasterCases = [
  ["art", "image"], ["art", "background"], ["mask", "mask"],
  ["print", "image"], ["print", "background"],
] as const;

describe("CMYK process vector output", () => {
  it("prints a near-black HEX vector on black alone without a profile", async () => {
    const stream = await contentStreamText(await buildArtPdf([{ ...path, fill: "#010000", stroke: null }], { ...assets, cmyk: true }));
    expect(stream).toMatch(/^0 0 0 0\.996\d* k$/m);
  });

  it.each(["art", "mask", "print"] as const)("uses only CMYK process fills and strokes in %s", async (mode) => {
    // Exercises text, QR/logo paths and barcode bars/digits, including halos.
    const items = [...await lolevPlan({ overrides: {
      name: { style: { fill: "#000000", stroke: "#333333" } },
      qr: { style: { fill: "#ff0000", stroke: "#000000" } },
    } }), path];
    const bytes = await builders[mode](items, { ...assets, cmyk: true });
    const stream = await contentStreamText(bytes);
    expect(stream).not.toMatch(/\b(?:rg|RG|g|G)\b/);
    expect(stream).toMatch(/ k$/m);
    expect(stream).toMatch(/ K$/m);
    if (mode !== "mask") {
      expect(stream).toContain("0.155 0.25 0.7 0.05 k");
      expect(stream).toContain("0.03 0.04 0.05 0.675 K");
      expect(stream).toContain("0 0 0 1 k");
      expect(stream).toContain("0 0 0 0.8 K");
      expect(stream).toContain("0 1 1 0 k");
    } else {
      const fills = [...stream.matchAll(/^([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) k$/gm)]
        .map((match) => match.slice(1).map(Number));
      expect(fills[0]).toEqual([0, 0, 0, 0]);
      expect(fills[1][0]).toBe(1);
      expect(fills[1][1]).toBeCloseTo(59 / 215);
      expect(fills[1][2]).toBe(0);
      expect(fills[1][3]).toBeCloseTo(40 / 255);
      expect(fills.at(-1)).toEqual([0, 0, 0, 0]); // metallic path knocks out
    }
  });

  it.each(["art", "mask", "print"] as const)("leaves the default %s bytes unchanged when explicitly off", async (mode) => {
    const input: Assets = { ...assets, images: { raster: { kind: "png", bytes: pngBytes } } };
    const items = [path, raster(mode === "mask" ? "mask" : "image")];
    const bytes = await builders[mode](items, input);
    expect(await builders[mode](items, { ...input, cmyk: false })).toEqual(bytes);
    expect((await imagesIn(bytes)).images.some((image) =>
      image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceRGB"))).toBe(true);
  });
});

describe("printer ICC output", () => {
  it.each(["art", "print"] as const)("profiles RGB vectors in %s while preserving CMYK recipes and K-only neutrals", async (mode) => {
    const profile = printerProfile();
    const transform = createPrinterTransform(profile);
    const items = await lolevPlan();
    const vectors: PlacedLayer[] = [];
    for (const kind of ["text", "paths", "barcode"] as const) {
      const item = items.find((item) => item.kind === kind)!;
      if (item.kind === "barcode") {
        vectors.push(
          { ...item, fill: "#d0b070", stroke: "#d0b070", S: 1 },
          { ...item, fill: "#000000", stroke: "#333333", S: 1 },
        );
      } else if (item.kind === "text" || item.kind === "paths") {
        vectors.push(
          { ...item, fill: "#d0b070", stroke: { fill: "#d0b070", layer: "white", w: 1 } },
          { ...item, fill: "#000000", stroke: { fill: "#333333", layer: "white", w: 1 } },
        );
      }
    }
    const bytes = await builders[mode]([...vectors, path], { ...assets, cmyk: true, printerProfile: profile });
    const stream = (await contentStreamText(bytes)).split("/OC /OCW BDC")[0];
    const expected = transform.convert({ r: 208 / 255, g: 176 / 255, b: 112 / 255 });
    const paints = [...stream.matchAll(/^([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) [kK]$/gm)]
      .map((match) => match.slice(1).map(Number));
    const allowed = [
      expected, [0, 0, 0, 1], [0, 0, 0, 0.8],
      [0.155, 0.25, 0.7, 0.05], [0.03, 0.04, 0.05, 0.675],
    ];
    for (const paint of paints)
      expect(allowed.some((ink) => ink.every((channel, i) => Math.abs(channel - paint[i]) < 1e-8))).toBe(true);
    expect(paints).toContainEqual(expected.map((channel) => expect.closeTo(channel, 8)));
    expect(stream).toContain("0 0 0 1 k");
    expect(stream).toContain("0 0 0 0.8 K");
    expect(stream).toContain("0.155 0.25 0.7 0.05 k");
    expect(stream).toContain("0.03 0.04 0.05 0.675 K");
    expect(stream).not.toMatch(/\b(?:rg|RG|g|G)\b/);

    const doc = await PDFDocument.load(bytes);
    const intents = doc.catalog.lookup(PDFName.of("OutputIntents"), PDFArray);
    expect(intents.size()).toBe(1);
    const intent = intents.lookup(0, PDFDict);
    expect(intent.get(PDFName.of("Type"))).toBe(PDFName.of("OutputIntent"));
    expect(intent.get(PDFName.of("S"))).toBe(PDFName.of("GTS_PDFX"));
    expect(intent.lookup(PDFName.of("OutputConditionIdentifier"), PDFHexString).decodeText()).toBe(profile.name);
    const embedded = intent.lookup(PDFName.of("DestOutputProfile"));
    if (!(embedded instanceof PDFRawStream)) throw new Error("Missing output profile stream");
    expect(embedded.dict.get(PDFName.of("N"))?.toString()).toBe("4");
    expect(Buffer.from(decodePDFRawStream(embedded).decode()).equals(profile.bytes)).toBe(true);
    const info = doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
    expect(info.has(PDFName.of("GTS_PDFXVersion"))).toBe(false);
    expect(info.has(PDFName.of("GTS_PDFXConformance"))).toBe(false);
    expect(await builders[mode]([...vectors, path], { ...assets, cmyk: true, printerProfile: profile })).toEqual(bytes);
  });

  it.each(["art", "print"] as const)("profiles all PNG and RGB JPEG pixels in %s, retaining alpha", async (mode) => {
    const profile = printerProfile();
    const transform = createPrinterTransform(profile);
    const jpgBytes = new Uint8Array(encode({ width: 6, height: 1, data: new Uint8Array(pixels) }, 100).data);
    const expectedPng = transform.pixels(new Uint8Array(pixels.filter((_, i) => i % 4 !== 3)));
    const expectedJpg = transform.pixels(decode(jpgBytes, { useTArray: true, formatAsRGBA: false }).data);
    const { doc, images } = await imagesIn(await builders[mode]([
      raster("background"), raster("image", "jpeg"),
    ], {
      ...assets, cmyk: true, printerProfile: profile,
      images: { raster: { kind: "png", bytes: pngBytes }, jpeg: { kind: "jpg", bytes: jpgBytes } },
    }));
    const process = images.filter((image) => image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceCMYK"));
    const pngImage = process.find((image) => image.dict.has(PDFName.of("SMask")))!;
    const jpgImage = process.find((image) => !image.dict.has(PDFName.of("SMask")))!;
    expect(decodePDFRawStream(pngImage).decode()).toEqual(expectedPng);
    expect(jpgImage.dict.get(PDFName.of("Filter"))).toBe(PDFName.of("DCTDecode"));
    expectClose(inksOf(jpgImage), expectedJpg, 4);
    expect([...decodePDFRawStream(softMask(doc, pngImage)).decode()]).toEqual([255, 255, 127, 0, 255, 255]);
    expect([...expectedPng]).not.toEqual(expectedInks);
  });

  it.each(["art", "print"] as const)("retains native CMYK JPEG samples and Decode in %s", async (mode) => {
    const jpgBytes = new Uint8Array(execFileSync("gs", [
      "-q", "-dBATCH", "-dNOPAUSE", "-sDEVICE=jpegcmyk", "-g1x1", "-r72", "-sOutputFile=%stdout",
      "-c", "0.2 0.4 0.6 0.1 setcmykcolor 0 0 1 1 rectfill showpage",
    ]));
    const input: Assets = { ...assets, cmyk: true, images: { raster: { kind: "jpg", bytes: jpgBytes } } };
    const baseline = await imagesIn(await builders[mode]([raster("image")], input));
    const profiled = await imagesIn(await builders[mode]([raster("image")], { ...input, printerProfile: printerProfile() }));
    const original = baseline.images.find((image) => image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceCMYK"))!;
    const image = profiled.images.find((image) => image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceCMYK"))!;
    expect(image.getContents()).toEqual(jpgBytes);
    expect(image.dict.get(PDFName.of("Filter"))).toBe(PDFName.of("DCTDecode"));
    expect(image.dict.get(PDFName.of("Decode"))?.toString()).toBe(original.dict.get(PDFName.of("Decode"))?.toString());
  });

  it.each([
    ["art", false], ["print", false], ["mask", false], ["mask", true],
  ] as const)("ignores profiles for %s with CMYK %s", async (mode, cmyk) => {
    const items = [path, raster(mode === "mask" ? "mask" : "image")];
    const input: Assets = { ...assets, cmyk, images: { raster: { kind: "png", bytes: pngBytes } } };
    const bytes = await builders[mode](items, input);
    expect(await builders[mode](items, { ...input, printerProfile: printerProfile() })).toEqual(bytes);
    const doc = await PDFDocument.load(bytes);
    expect(doc.catalog.has(PDFName.of("OutputIntents"))).toBe(false);
  });
});

// Review #858: browsers colour-manage tagged art for the preview and the
// proof, so the export must separate it from its own profile, not as sRGB.
describe("mask PDF rasters", () => {
  it.each([false, true])("carries no unused copy of image-layer art with CMYK %s", async (cmyk) => {
    const jpgBytes = new Uint8Array(encode({ width: 6, height: 1, data: new Uint8Array(pixels) }, 100).data);
    const { doc, images } = await imagesIn(await buildMaskPdf([raster("image"), raster("image", "jpeg")], {
      ...assets, cmyk, images: { raster: { kind: "png", bytes: pngBytes }, jpeg: { kind: "jpg", bytes: jpgBytes } },
    }));
    // Only the PNG's alpha footprint (one ink sample, repeated) and its soft mask remain.
    const colour = images.filter((image) => image.dict.get(PDFName.of("ColorSpace")) !== PDFName.of("DeviceGray"));
    expect(colour).toHaveLength(1);
    const ink = cmyk ? [255, 70, 0, 40] : [0, 156, 215];
    expect([...decodePDFRawStream(colour[0]).decode()]).toEqual(Array.from({ length: 6 }, () => ink).flat());
    expect([...decodePDFRawStream(softMask(doc, colour[0])).decode()]).toEqual([255, 255, 127, 0, 255, 255]);
  });
});

describe("embedded source profiles", () => {
  const gsDir = execFileSync("gs", ["-q", "-dNODISPLAY", "-c", "currentuserparams /ICCProfilesDir get print quit"], { encoding: "utf8" }).trim();
  const adobeRgb = new Uint8Array(readFileSync(join(gsDir, "a98.icc")));
  const rgb = new Uint8Array(pixels.filter((_, i) => i % 4 !== 3));
  function fromProfile(source: Uint8Array, samples: Uint8Array) {
    const input = new engine.Profile();
    input.loadBinary(source);
    const output = new engine.Profile();
    output.loadBinary(printerProfile().bytes);
    const transform = new engine.Transform({ dataFormat: "int8", buildLut: true, lutMode: "int", BPC: true });
    transform.create(input, output, engine.eIntent.relative);
    return new Uint8Array(transform.array<Uint8ClampedArray>(samples, false, false));
  }
  function pngChunk(type: string, data: Uint8Array) {
    const body = new Uint8Array([...Buffer.from(type, "latin1"), ...data]);
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(body, 4);
    view.setUint32(8 + data.length, crc32(body));
    return out;
  }
  function jpegSegment(marker: number, data: Uint8Array) {
    return new Uint8Array([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data]);
  }
  // After SOI (and pngjs's IHDR), before the image data.
  const insert = (bytes: Uint8Array, at: number, extra: Uint8Array) =>
    new Uint8Array([...bytes.subarray(0, at), ...extra, ...bytes.subarray(at)]);
  const taggedPng = insert(pngBytes, 33, pngChunk("iCCP", new Uint8Array([
    ...Buffer.from("Adobe RGB\0\0", "latin1"), ...deflateSync(adobeRgb),
  ])));
  const jpgBytes = new Uint8Array(encode({ width: 6, height: 1, data: new Uint8Array(pixels) }, 100).data);
  const half = 300;
  const iccSegment = (seq: number, chunk: Uint8Array) =>
    jpegSegment(0xe2, new Uint8Array([...Buffer.from("ICC_PROFILE\0", "latin1"), seq, 2, ...chunk]));
  // Split in two APP2 segments, stored out of order, to exercise reassembly.
  const taggedJpg = insert(jpgBytes, 2, new Uint8Array([
    ...iccSegment(2, adobeRgb.subarray(half)), ...iccSegment(1, adobeRgb.subarray(0, half)),
  ]));

  async function cmykSamples(mode: "art" | "print", image: CollabImage) {
    const { images } = await imagesIn(await builders[mode]([raster("image")], {
      ...assets, cmyk: true, printerProfile: printerProfile(), images: { raster: image },
    }));
    return inksOf(images.find((i) => i.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceCMYK"))!);
  }

  it.each(["art", "print"] as const)("separates a PNG from its iCCP profile in %s", async (mode) => {
    const expected = fromProfile(adobeRgb, rgb);
    expect([...expected]).not.toEqual([...createPrinterTransform(printerProfile()).pixels(rgb)]);
    expect(await cmykSamples(mode, { kind: "png", bytes: taggedPng })).toEqual(expected);
  });

  it.each(["art", "print"] as const)("separates a JPEG from its APP2 ICC profile in %s", async (mode) => {
    const samples = decode(jpgBytes, { useTArray: true, formatAsRGBA: false }).data;
    expectClose(await cmykSamples(mode, { kind: "jpg", bytes: taggedJpg }), fromProfile(adobeRgb, samples), 4);
  });

  it("reads an Adobe APP14 transform 0 JPEG as stored RGB, not YCbCr", async () => {
    const adobe = jpegSegment(0xee, new Uint8Array([...Buffer.from("Adobe", "latin1"), 0, 100, 0, 0, 0, 0, 0]));
    const bytes = insert(jpgBytes, 2, adobe);
    const stored = decode(jpgBytes, { useTArray: true, formatAsRGBA: false, colorTransform: false }).data;
    expectClose(await cmykSamples("print", { kind: "jpg", bytes }), createPrinterTransform(printerProfile()).pixels(stored), 4);
  });

  it.each([
    ["truncated", adobeRgb.subarray(0, 300)],
    ["garbage-bodied", (() => { const junk = new Uint8Array(adobeRgb); junk.fill(0xff, 128); return junk; })()],
    ["oversized-declaration", (() => { const big = new Uint8Array(adobeRgb); new DataView(big.buffer).setUint32(0, 0x7fffffff); return big; })()],
  ])("falls back to sRGB for a %s embedded profile instead of failing the export", async (_, icc) => {
    const bytes = insert(pngBytes, 33, pngChunk("iCCP", new Uint8Array([
      ...Buffer.from("Bad\0\0", "latin1"), ...deflateSync(icc),
    ])));
    expect(await cmykSamples("print", { kind: "png", bytes })).toEqual(createPrinterTransform(printerProfile()).pixels(rgb));
  });

  it("falls back to sRGB for a profile that is not RGB", async () => {
    const gray = new Uint8Array(readFileSync(join(gsDir, "sgray.icc")));
    const bytes = insert(pngBytes, 33, pngChunk("iCCP", new Uint8Array([
      ...Buffer.from("Gray\0\0", "latin1"), ...deflateSync(gray),
    ])));
    expect(await cmykSamples("print", { kind: "png", bytes })).toEqual(createPrinterTransform(printerProfile()).pixels(rgb));
  });
});

describe("CMYK raster output", () => {
  it.each(rasterCases)("converts PNG samples and preserves alpha in %s %s", async (mode, kind) => {
    const input: Assets = { ...assets, cmyk: true, images: { raster: { kind: "png", bytes: pngBytes } } };
    const bytes = await builders[mode]([raster(kind)], input);
    const { doc, images } = await imagesIn(bytes);
    expect(images.some((image) => image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceRGB"))).toBe(false);
    const converted = images.find((image) => image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceCMYK"));
    expect(converted).toBeDefined();
    expect(converted!.dict.get(PDFName.of("Width"))?.toString()).toBe("6");
    expect(converted!.dict.get(PDFName.of("Height"))?.toString()).toBe("1");
    expect(converted!.dict.get(PDFName.of("BitsPerComponent"))?.toString()).toBe("8");
    expect([...decodePDFRawStream(converted!).decode()]).toEqual(expectedInks);
    const alpha = softMask(doc, converted!);
    expect(alpha.dict.get(PDFName.of("ColorSpace"))).toBe(PDFName.of("DeviceGray"));
    expect([...decodePDFRawStream(alpha).decode()]).toEqual([255, 255, 127, 0, 255, 255]);
    expect(await builders[mode]([raster(kind)], input)).toEqual(bytes);
  });

  it("keeps opaque PNGs opaque and paints their mask footprint with CMYK vectors", async () => {
    const opaque = new PNG({ width: 1, height: 1 });
    opaque.data.set([255, 255, 0, 255]);
    const bytes = await buildMaskPdf([raster("image")], {
      ...assets, cmyk: true,
      images: { raster: { kind: "png", bytes: new Uint8Array(PNG.sync.write(opaque)) } },
    });
    // The mask draws only the footprint; the art raster is not in the file (review #858).
    const { images } = await imagesIn(bytes);
    expect(images).toEqual([]);
    const stream = await contentStreamText(bytes);
    expect(stream).not.toMatch(/\b(?:rg|RG|g|G)\b/);
    const paints = [...stream.matchAll(/^[\d.]+ [\d.]+ [\d.]+ [\d.]+ k$/gm)].map((match) => match[0]);
    expect(paints[0]).toBe("0 0 0 0 k");
    expect(paints[2]).toBe(paints[1]); // footprint matches the blue flood
  });

  it("keeps alpha-shaped mask footprints in CMYK, including fully transparent pixels", async () => {
    const { doc, images } = await imagesIn(await buildMaskPdf([raster("image")], {
      ...assets, cmyk: true, images: { raster: { kind: "png", bytes: pngBytes } },
    }));
    const footprint = images.find((image) => {
      if (image.dict.get(PDFName.of("ColorSpace")) !== PDFName.of("DeviceCMYK")) return false;
      const samples = decodePDFRawStream(image).decode();
      return samples.every((sample, i) => sample === [255, 70, 0, 40][i % 4]);
    });
    expect(footprint).toBeDefined();
    const alpha = softMask(doc, footprint!);
    expect([...decodePDFRawStream(alpha).decode()]).toEqual([255, 255, 127, 0, 255, 255]);
  });

  it.each(rasterCases)("converts JPEGs to CMYK without browser APIs in %s %s", async (mode, kind) => {
    // Separate 8-pixel blocks avoid JPEG colour bleeding between the samples.
    const data = new Uint8Array(32 * 8 * 4);
    const colours = [[0, 0, 0], [255, 255, 255], [128, 128, 128], [255, 0, 0]];
    for (let y = 0; y < 8; y++) for (let x = 0; x < 32; x++)
      data.set([...colours[Math.floor(x / 8)], 255], (y * 32 + x) * 4);
    const bytes = new Uint8Array(encode({ width: 32, height: 8, data }, 100).data);
    const { images } = await imagesIn(await builders[mode]([raster(kind)], {
      ...assets, cmyk: true, images: { raster: { kind: "jpg", bytes } },
    }));
    const image = images.find((image) => image.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceCMYK"));
    expect(image).toBeDefined();
    expect(image!.dict.has(PDFName.of("SMask"))).toBe(false);
    const samples = inksOf(image!);
    const at = (x: number) => samples.subarray(x * 4, x * 4 + 4);
    expectClose(at(0), new Uint8Array([0, 0, 0, 255]), 2);
    expectClose(at(8), new Uint8Array([0, 0, 0, 0]), 2);
    expectClose(at(16), new Uint8Array([0, 0, 0, 127]), 2);
    expectClose(at(24), new Uint8Array([0, 255, 255, 0]), 2);
  });

  // Review #858 cmyk.ts:43 (user decision): near-black RGB noise printed a
  // colour cast, rgb(1,0,0) becoming M100 Y100 K99.6.
  it("drops C, M and Y under near-solid black and keeps total ink within 300% without a profile", async () => {
    const rgb = new Uint8Array([1, 0, 0, 2, 1, 0, 3, 0, 0, 255, 0, 0, 0, 0, 255, 40, 0, 200]);
    const inks = await unprofiledInks(rgb);
    expect([...inks.subarray(0, 4)]).toEqual([0, 0, 0, 254]);
    expect([...inks.subarray(4, 8)]).toEqual([0, 0, 0, 253]);
    expect([...inks.subarray(8, 12)]).toEqual([0, 255, 255, 252]); // K 98.8%: colour kept
    for (let i = 0; i < inks.length; i += 4) {
      expect(inks[i] + inks[i + 1] + inks[i + 2] + inks[i + 3]).toBeLessThanOrEqual(255 * 3);
    }
  });

  // Approved deferral from review #858: Flate CMYK samples grew a JPEG-heavy
  // label PDF several-fold over Original. Ghostscript writes a textured photo
  // with camera-style 4:2:0 chroma, so the repo carries no fixture.
  it.each([false, true])("keeps a JPEG compressed in CMYK, near Original's size (profile %s)", async (profiled) => {
    const [w, h] = [481, 321]; // odd, so edge MCUs are partial
    const rgb = new Uint8Array(w * h * 3);
    let seed = 7;
    for (let i = 0; i < rgb.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const x = (i / 3) % w, y = Math.floor(i / 3 / w);
      const base = [255 * x / w, 255 * y / h, 128 + 100 * Math.sin(x / 20) * Math.cos(y / 15)][i % 3];
      rgb[i] = Math.max(0, Math.min(255, base + (seed / 0x7fffffff - 0.5) * 40));
    }
    const raw = join(mkdtempSync(join(tmpdir(), "cmyk-photo-")), "photo.rgb");
    writeFileSync(raw, rgb);
    const bytes = new Uint8Array(execFileSync("gs", [
      "-q", "-dBATCH", "-dNOPAUSE", "-dSAFER", `--permit-file-read=${raw}`, "-sDEVICE=jpeg", "-dJPEGQ=90",
      `-g${w}x${h}`, "-r72", "-sOutputFile=%stdout", "-c", `${w} ${h} scale /DeviceRGB setcolorspace
      << /ImageType 1 /Width ${w} /Height ${h} /BitsPerComponent 8 /Decode [0 1 0 1 0 1]
         /ImageMatrix [${w} 0 0 -${h} 0 ${h}] /DataSource (${raw}) (r) file >> image showpage`,
    ]));
    const input: Assets = { ...assets, images: { raster: { kind: "jpg", bytes } } };
    const layers = [raster("image")];
    const imageOf = async (pdf: Uint8Array) => (await imagesIn(pdf)).images[0];
    const original = await imageOf(await buildArtPdf(layers, input));
    const cmyk = await imageOf(await buildArtPdf(layers, {
      ...input, cmyk: true, ...(profiled && { printerProfile: printerProfile() }),
    }));
    // Image streams, not whole files: a printer profile adds its own bytes as
    // the OutputIntent, whatever the art. Measured about 1.25x profiled and
    // 1.6x unprofiled, where maximum-black generation gives every plane the
    // photo's full detail and noise; Flate samples were about 8x.
    expect(cmyk.contents.length / original.contents.length).toBeLessThan(profiled ? 1.5 : 1.7);

    // The same inks the Flate samples carried, within JPEG tolerance.
    const decoded = decode(bytes, { useTArray: true, formatAsRGBA: false }).data;
    const transform = profiled ? createPrinterTransform(printerProfile()) : undefined;
    const flate = transform ? transform.pixels(decoded) : await unprofiledInks(decoded);
    const inks = inksOf(cmyk);
    const meanError = inks.reduce((sum, value, i) => sum + Math.abs(value - flate[i]), 0) / inks.length;
    expect(meanError).toBeLessThan(4);
  });

  it("retains the JPEG decoder's resolution limit for untrusted uploads", async () => {
    const bytes = new Uint8Array(encode({ width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }).data);
    const frame = bytes.findIndex((value, i) => value === 0xff && bytes[i + 1] === 0xc0);
    expect(frame).toBeGreaterThan(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint16(frame + 5, 20000);
    view.setUint16(frame + 7, 20000);
    await expect(buildArtPdf([raster("image")], {
      ...assets, cmyk: true, images: { raster: { kind: "jpg", bytes } },
    })).rejects.toThrow(/maxResolutionInMP/);
  });

  it.each([false, true])("preserves White Ink samples, alpha, Separation and overprint with a printer profile: %s", async (profiled) => {
    const { doc, images } = await imagesIn(await buildPrintPdf([
      raster("background"), raster("mask", "mask"), raster("image", "logo"),
    ], {
      ...assets, cmyk: true, printerProfile: profiled ? printerProfile() : undefined,
      images: {
        raster: { kind: "png", bytes: pngBytes }, mask: { kind: "png", bytes: pngBytes },
        logo: { kind: "png", bytes: pngBytes },
      },
      maskPixels: { width: 6, height: 1, data: new Uint8ClampedArray(pixels) },
    }));
    const spot = images.filter((image) => {
      const space = doc.context.lookup(image.dict.get(PDFName.of("ColorSpace")));
      return space instanceof PDFArray && space.lookup(0, PDFName) === PDFName.of("Separation");
    });
    const samples = spot.map((image) => [...decodePDFRawStream(image).decode()]);
    expect(samples).toContainEqual([255, 0, 127, 0, 255, 47]); // uploaded mask
    expect(samples).toContainEqual([255, 255, 255, 255, 255, 255]); // art footprint
    for (const image of spot) {
      const alpha = softMask(doc, image);
      expect([...decodePDFRawStream(alpha).decode()]).toEqual([255, 255, 127, 0, 255, 255]);
    }
    const resources = doc.getPage(0).node.Resources()!;
    const space = resources.lookup(PDFName.of("ColorSpace"), PDFDict).lookup(PDFName.of("CSW"), PDFArray);
    expect(space.lookup(1, PDFName).decodeText()).toBe("White Ink");
    const state = resources.lookup(PDFName.of("ExtGState"), PDFDict).lookup(PDFName.of("GSW"), PDFDict);
    expect(state.get(PDFName.of("OP"))?.toString()).toBe("true");
    expect(state.get(PDFName.of("op"))?.toString()).toBe("true");
  });
});
