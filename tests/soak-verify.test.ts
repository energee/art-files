import { strToU8, zipSync } from "fflate";
import { PDFDict, PDFDocument, PDFName, PDFString, rgb } from "pdf-lib";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { buildPrintPdf } from "../src/pdf/build";
import { assets } from "./fixtures";
// @ts-expect-error plain .mjs script, no declaration file
import { assertActiveSoakTab, soakFixtureExpectation, verifySoakPdf } from "../scripts/soak-verify.mjs";

function raster(doc: number, mask = false) {
  const png = new PNG({ width: 8, height: 8 });
  for (let i = 0; i < 64; i++) {
    const value = (i * 17 + doc * 53) & 255;
    png.data.set(mask ? [value, value, value, 255] : [value, i * 3, doc * 67, 255], i * 4);
  }
  return PNG.sync.write(png);
}

function fixture(doc: number) {
  return soakFixtureExpectation(zipSync({
    "label.json": strToU8(JSON.stringify({ values: { name: `Soak ${doc}` } })),
    "texture/art.png": raster(doc),
    "mask/mask.png": raster(doc, true),
  }), doc);
}

async function output(doc: number, options: {
  title?: string; artDoc?: number; maskDoc?: number; pages?: number;
  drawArt?: boolean; drawMask?: boolean; whiteName?: string; drift?: boolean;
} = {}) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(options.title ?? `Soak ${doc} label`);
  pdf.setCreationDate(new Date("2000-01-01T00:00:00Z"));
  pdf.setModificationDate(new Date("2000-01-01T00:00:00Z"));
  const page = pdf.addPage([80, 80]);
  const art = await pdf.embedPng(raster(options.artDoc ?? doc));
  await art.embed();
  if (options.drawArt !== false) page.drawImage(art, { x: 0, y: 0, width: 80, height: 80 });
  else page.node.newXObject("UnusedArt", art.ref);
  const resources = page.node.Resources()!;
  const space = pdf.context.register(pdf.context.obj([
    PDFName.of("Separation"), PDFName.of(options.whiteName ?? "White Ink"), PDFName.of("DeviceCMYK"),
    { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 1, 0, 0], N: 1 },
  ]));
  resources.set(PDFName.of("ColorSpace"), pdf.context.obj({ CSW: space }));
  const ocg = pdf.context.register(pdf.context.obj({ Type: "OCG", Name: PDFString.of("White Ink") }));
  resources.set(PDFName.of("Properties"), pdf.context.obj({ OCW: ocg }));
  pdf.catalog.set(PDFName.of("OCProperties"), pdf.context.obj({ OCGs: [ocg], D: { ON: [ocg] } }));
  const sourceMask = PNG.sync.read(raster(options.maskDoc ?? doc, true));
  const mask = Uint8Array.from({ length: 64 }, (_, i) => 255 - sourceMask.data[i * 4]);
  const maskRef = pdf.context.register(pdf.context.flateStream(mask, {
    Type: "XObject", Subtype: "Image", Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: space,
  }));
  resources.lookup(PDFName.of("XObject"), PDFDict).set(PDFName.of("Mask"), maskRef);
  const operations = `/OC /OCW BDC\nq\n80 0 0 80 0 0 cm\n${options.drawMask === false ? "" : "/Mask Do\n"}Q\nEMC\n`;
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(operations)));
  if (options.drift) page.drawRectangle({ x: 1, y: 1, width: 5, height: 5, color: rgb(1, 0, 0) });
  for (let i = 1; i < (options.pages ?? 1); i++) pdf.addPage([80, 80]);
  return Buffer.from(await pdf.save());
}

it("accepts the correct printed pixels and repeats independently for each fixture across cycles", async () => {
  const fixtures = [1, 2, 3].map(fixture);
  const baseline = new Map();
  for (let cycle = 1; cycle <= 2; cycle++) for (const expected of fixtures) {
    const result = await verifySoakPdf(await output(expected.doc), expected, baseline.get(expected.doc));
    expect(result.title).toBe(`Soak ${expected.doc} label`);
    expect(result.pages).toBe(1);
    baseline.set(expected.doc, { ...result, file: `cycle-${cycle}-${expected.doc}.pdf`, cycle });
  }
  expect(new Set([...baseline.values()].map((value) => value.sha256)).size).toBe(3);
});

it("accepts the real print builder's art and spot image encoding", async () => {
  const mask = PNG.sync.read(raster(1, true));
  const bytes = await buildPrintPdf([
    { kind: "page", id: "art", asset: "texture", role: "background", x: 0, y: 0, w: 80, h: 80 },
    { kind: "page", id: "mask", asset: "mask", role: "mask", x: 0, y: 0, w: 80, h: 80 },
  ], {
    ...assets, title: "Soak 1",
    images: { texture: { kind: "png", bytes: raster(1) }, mask: { kind: "png", bytes: raster(1, true) } },
    maskPixels: { data: new Uint8ClampedArray(mask.data), width: mask.width, height: mask.height },
  });
  await expect(verifySoakPdf(Buffer.from(bytes), fixture(1))).resolves.toMatchObject({ title: "Soak 1 label", pages: 1 });
});

it("rejects a valid PDF from another label, even with a plausible PDF header", async () => {
  await expect(verifySoakPdf(await output(2), fixture(1))).rejects.toThrow('expected "Soak 1 label", got "Soak 2 label"');
});

it("rejects the wrong label's actual artwork even if the PDF title is corrected", async () => {
  const bytes = await output(2, { title: "Soak 1 label", maskDoc: 1 });
  await expect(verifySoakPdf(bytes, fixture(1))).rejects.toThrow("RGB artwork pixels differ from fixture");
});

it("rejects the wrong White Ink pixels with the correct title and artwork", async () => {
  await expect(verifySoakPdf(await output(1, { maskDoc: 2 }), fixture(1))).rejects.toThrow("White Ink mask pixels differ from fixture");
});

it.each([
  [{ pages: 2 }, "Expected a single print page; got 2"],
  [{ drawArt: false }, "RGB artwork image; found 0"],
  [{ drawMask: false }, "White Ink mask image; found 0"],
  [{ whiteName: "Other Ink" }, "Missing White Ink Separation"],
] as const)("rejects incomplete print content: %j", async (options, message) => {
  await expect(verifySoakPdf(await output(1, options), fixture(1))).rejects.toThrow(message);
});

it("rejects drift after a valid baseline without pinning a golden hash", async () => {
  const expected = fixture(1);
  const first = await verifySoakPdf(await output(1), expected);
  const baseline = { ...first, file: "first-export.pdf", cycle: 1 };
  await expect(verifySoakPdf(await output(1, { drift: true }), expected, baseline))
    .rejects.toThrow(/Per-document output drift: baseline first-export.pdf \(cycle 1,/);
  await expect(verifySoakPdf(await output(1), expected, baseline)).resolves.toMatchObject({ sha256: first.sha256 });
});

it("retains the bad PDF's observed identity for the report", async () => {
  const bytes = await output(2);
  const error = await verifySoakPdf(bytes, fixture(1)).catch((error: Error & { inspection: object }) => error);
  expect(error.message).toContain("Fixture soak-1 PDF verification failed");
  expect(error.inspection).toMatchObject({ title: "Soak 2 label", pages: 1, bytes: bytes.length, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
});

it("rejects truncated and syntactically invalid downloads", async () => {
  const bytes = await output(1);
  await expect(verifySoakPdf(bytes.subarray(0, -20), fixture(1))).rejects.toThrow("Incomplete PDF download");
  await expect(verifySoakPdf(Buffer.from("%PDF-1.7\nnot a PDF\n%%EOF"), fixture(1))).rejects.toThrow("PDF verification failed");
});

it("requires the expected tab to be the only selected tab, not merely present", () => {
  const tabs = [{ text: "soak-1", selected: "false" }, { text: "soak-2", selected: "true" }];
  expect(() => assertActiveSoakTab(tabs, 2)).not.toThrow();
  expect(() => assertActiveSoakTab(tabs, 1)).toThrow("Expected active fixture tab soak-1");
  expect(() => assertActiveSoakTab(tabs.map((tab) => ({ ...tab, selected: "true" })), 1)).toThrow("Expected active fixture tab soak-1");
  expect(() => assertActiveSoakTab([{ text: "soak-10", selected: "true" }], 1)).toThrow("Expected active fixture tab soak-1");
});
