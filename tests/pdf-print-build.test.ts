import { expect, it } from "vitest";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { PNG } from "pngjs";
import { encode } from "jpeg-js";
import { buildArtPdf, buildMaskPdf, buildPrintPdf } from "../src/pdf/build";
import type { PlacedImage } from "../src/plan";
import { assets, contentStreamText, lolevPlan } from "./fixtures";
import { setBleed, SHIPPED_BLEED_IN } from "../src/layout";

it("keeps the art pass unchanged, outlines the spot pass and builds deterministically", async () => {
  const items = await lolevPlan();
  const print = await buildPrintPdf(items, assets);
  expect(print).toEqual(await buildPrintPdf(items, assets));
  const stream = await contentStreamText(print);
  const marker = stream.indexOf("/OC /OCW BDC");
  expect(marker).toBeGreaterThan(0);
  expect(stream.slice(0, marker)).toBe(await contentStreamText(await buildArtPdf(items, assets)));
  const white = stream.slice(marker);
  expect(white).not.toMatch(/\b(?:rg|RG|g|G|BT|Tj|TJ)\b/);
  expect(white).toContain("1 scn");
  expect(white).toContain("0 scn");
  expect(white).toContain("SCN");
  expect(white.trimEnd()).toMatch(/Q\nEMC$/);
  expect((await PDFDocument.load(print)).getTitle()).toBe("Label label");
});

it("keeps the art pass identical with a non-default bleed", async () => {
  setBleed(0.125);
  try {
    const items = await lolevPlan();
    const stream = await contentStreamText(await buildPrintPdf(items, assets));
    expect(stream.slice(0, stream.indexOf("/OC /OCW BDC")))
      .toBe(await contentStreamText(await buildArtPdf(items, assets)));
  } finally { setBleed(SHIPPED_BLEED_IN); }
});

it.each([false, true])("keeps independent mask pixels out of art and shares alpha without sharing paint (CMYK %s)", async (cmyk) => {
  const png = new PNG({ width: 3, height: 1 });
  png.data.set([255, 0, 0, 0, 255, 255, 255, 128, 0, 0, 255, 255]);
  const image = { kind: "png" as const, bytes: PNG.sync.write(png) };
  const ordinary: PlacedImage = { kind: "image", id: "art", asset: "shared", x: 72, y: 72, w: 72, h: 24 };
  const masks: PlacedImage[] = [
    { ...ordinary, id: "metallic", printMask: { effect: "metallic", invert: false } },
    { ...ordinary, id: "white", printMask: { effect: "white", invert: false } },
    { ...ordinary, id: "inverse", printMask: { effect: "metallic", invert: true } },
    { ...ordinary, id: "duplicate", printMask: { effect: "metallic", invert: false } },
  ];
  const input = { ...assets, cmyk, images: { shared: image } };
  expect(await buildArtPdf(masks, input)).toEqual(await buildArtPdf([], input));
  expect(await buildArtPdf([...masks, ordinary], input)).toEqual(await buildArtPdf([ordinary], input));
  const print = await buildPrintPdf([...masks, ordinary], input);
  const stream = await contentStreamText(print);
  expect(stream.slice(0, stream.indexOf("/OC /OCW BDC")))
    .toBe(await contentStreamText(await buildArtPdf([ordinary], input)));
  const doc = await PDFDocument.load(print);
  const spots = doc.context.enumerateIndirectObjects().flatMap(([, obj]) => {
    if (!(obj instanceof PDFRawStream)) return [];
    const space = doc.context.lookup(obj.dict.get(PDFName.of("ColorSpace")));
    return space instanceof PDFArray && space.lookup(0, PDFName) === PDFName.of("Separation") ? [obj] : [];
  });
  // The duplicate knockout reuses its XObject; ordinary art reuses white.
  expect(spots.map((spot) => [...decodePDFRawStream(spot).decode()]))
    .toEqual([[0, 0, 0], [255, 255, 255], [0, 0, 0]]);
  const alpha = spots.map((spot) => {
    const mask = doc.context.lookup(spot.dict.get(PDFName.of("SMask")));
    if (!(mask instanceof PDFRawStream)) throw new Error("Missing image soft mask");
    return mask;
  });
  expect(alpha.map((mask) => mask.dict.get(PDFName.of("Decode"))?.toString()))
    .toEqual(["[ 0 1 ]", "[ 0 1 ]", "[ 1 0 ]"]);
  for (const mask of alpha) expect([...decodePDFRawStream(mask).decode()]).toEqual([0, 128, 255]);
});

it.each(["png", "jpg"] as const)("makes an inverted opaque %s mask empty and missing masks no-ops", async (kind) => {
  const png = new PNG({ width: 1, height: 1 });
  png.data.set([200, 30, 80, 255]);
  const bytes = kind === "png" ? PNG.sync.write(png) : new Uint8Array(encode(png, 100).data);
  const item: PlacedImage = {
    kind: "image", id: "mask", asset: "mask", x: 72, y: 72, w: 72, h: 24,
    printMask: { effect: "metallic", invert: true },
  };
  const input = { ...assets, images: { mask: { kind, bytes } } };
  for (const build of [buildArtPdf, buildMaskPdf, buildPrintPdf]) {
    expect(await contentStreamText(await build([item], input)))
      .toBe(await contentStreamText(await build([], input)));
    for (const invert of [false, true]) {
      expect(await build([{ ...item, printMask: { effect: "metallic", invert } }], assets))
        .toEqual(await build([], assets));
    }
  }
});
