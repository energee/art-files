// pdf-cmyk-large.test.ts — review #858 (cmyk.ts:23): a 40 MP JPEG exceeded
// jpeg-js's default 512 MB decode budget, so a CMYK export failed while
// Original worked. Ghostscript draws the photo so the repo carries no fixture.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { PDFName, PDFRawStream, PDFDocument } from "pdf-lib";
import { buildArtPdf } from "../src/pdf/build";
import { assets } from "./fixtures";

it("converts a 40 MP JPEG to CMYK", async () => {
  const bytes = new Uint8Array(execFileSync("gs", [
    "-q", "-dBATCH", "-dNOPAUSE", "-sDEVICE=jpeg", "-g8000x5000", "-r72", "-sOutputFile=%stdout",
    "-c", "0.8 0.3 0.2 setrgbcolor 0 0 8000 5000 rectfill showpage",
  ], { maxBuffer: 64 * 1024 * 1024 }));
  const pdf = await buildArtPdf([{ kind: "image", id: "photo", asset: "photo", x: 0, y: 0, w: 100, h: 62.5 }], {
    ...assets, cmyk: true, images: { photo: { kind: "jpg", bytes } },
  });
  const doc = await PDFDocument.load(pdf);
  const images = doc.context.enumerateIndirectObjects().flatMap(([, obj]) =>
    obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image") ? [obj] : []);
  expect(images.map((image) => image.dict.get(PDFName.of("ColorSpace")))).toEqual([PDFName.of("DeviceCMYK")]);
}, 120_000);
