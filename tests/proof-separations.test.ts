import { describe, expect, it } from "vitest";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { separateProof } from "../src/proofSeparations";
import { encodeCmykJpeg } from "../src/pdf/cmykJpeg";
import { registerWhiteInk } from "../src/pdf/whiteInk";
import { PROCESS_INKS, proofInspectionRegion } from "../src/artworkComparison";

async function source(content: string, configure?: (doc: PDFDocument) => void) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([144, 72]);
  page.node.set(PDFName.of("Resources"), doc.context.obj({}));
  const ref = doc.context.register(doc.context.flateStream(content));
  page.node.set(PDFName.of("Contents"), doc.context.obj([ref]));
  configure?.(doc);
  return doc.save();
}
async function read(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(0);
  const content = page.node.Contents() as PDFArray;
  const text = content.asArray().map(ref => new TextDecoder().decode(decodePDFRawStream(doc.context.lookup(ref) as PDFRawStream).decode())).join("\n");
  return { doc, page, text };
}

describe("original CMYK proof plate samples", () => {
  it("keeps independent vector fill/stroke values and literal strings intact without RGB inversion", async () => {
    const bytes = await source("0.1 0.35 0.7 0.9 k\n0 0.25 0.5 1 K\n0 0 10 10 re B\nBT (literal 1 0 0 0 k \\(text\\)) Tj ET");
    const unchanged = bytes.slice();
    for (const [index, ink] of PROCESS_INKS.entries()) {
      const result = await separateProof(bytes, ink);
      expect(result).toHaveProperty("bytes");
      if (!("bytes" in result)) throw new Error("Missing source");
      const { text } = await read(result.bytes);
      expect(text).toContain(`${1 - [0.1, 0.35, 0.7, 0.9][index]}\ng`);
      expect(text).toContain(`${1 - [0, 0.25, 0.5, 1][index]}\nG`);
      expect(text).toContain("(literal 1 0 0 0 k \\(text\\))");
    }
    expect(bytes).toEqual(unchanged);
  });

  it.each([false, true])("extracts exact native image samples and preserves its alpha mask (inverted=%s)", async inverted => {
    const values = [0, 64, 128, 255, 255, 128, 64, 0];
    const bytes = await source("q 100 0 0 50 0 0 cm /Photo Do Q", doc => {
      const alpha = doc.context.register(doc.context.flateStream(new Uint8Array([128, 255]), { Type: "XObject", Subtype: "Image", Width: 2, Height: 1, BitsPerComponent: 8, ColorSpace: "DeviceGray" }));
      const image = doc.context.register(doc.context.flateStream(new Uint8Array(values), { Type: "XObject", Subtype: "Image", Width: 2, Height: 1, BitsPerComponent: 8, ColorSpace: "DeviceCMYK", SMask: alpha,
        ...(inverted && { Decode: [1, 0, 1, 0, 1, 0, 1, 0] }) }));
      doc.getPage(0).node.Resources()!.set(PDFName.of("XObject"), doc.context.obj({ Photo: image }));
    });
    for (const [index, ink] of PROCESS_INKS.entries()) {
      const result = await separateProof(bytes, ink);
      if (!("bytes" in result)) throw new Error("Missing source");
      const { doc, page } = await read(result.bytes);
      const objects = page.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
      const image = objects.lookup(PDFName.of("Photo")) as PDFRawStream;
      expect([...decodePDFRawStream(image).decode()]).toEqual([values[index], values[index + 4]].map(value => inverted ? value : 255 - value));
      const alpha = doc.context.lookup(image.dict.get(PDFName.of("SMask"))!) as PDFRawStream;
      expect([...decodePDFRawStream(alpha).decode()]).toEqual([128, 255]);
    }
  });

  it("decodes Captiva YCCK JPEG data before selecting a plate and applying PDF Decode", async () => {
    // Independent expected ink coverage, not an RGB round trip. JPEG is lossy.
    const values = [51, 102, 153, 204];
    const samples = new Uint8Array(8 * 8 * 4);
    for (let p = 0; p < samples.length; p += 4) samples.set(values, p);
    const bytes = await source("/Photo Do", doc => {
      const image = doc.context.register(doc.context.stream(encodeCmykJpeg(samples, 8, 8, 95, false), { Type: "XObject", Subtype: "Image", Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: "DeviceCMYK", Filter: "DCTDecode", Decode: [1, 0, 1, 0, 1, 0, 1, 0] }));
      doc.getPage(0).node.Resources()!.set(PDFName.of("XObject"), doc.context.obj({ Photo: image }));
    });
    for (const [index, ink] of PROCESS_INKS.entries()) {
      const result = await separateProof(bytes, ink);
      if (!("bytes" in result)) throw new Error("Missing source");
      const { page } = await read(result.bytes);
      const image = page.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict).lookup(PDFName.of("Photo")) as PDFRawStream;
      const gray = decodePDFRawStream(image).decode();
      for (const value of gray) expect(Math.abs(value - (255 - values[index]))).toBeLessThanOrEqual(3);
    }
  });

  it("removes the real overprinting White Ink pass without removing process geometry", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([144, 72]);
    const white = registerWhiteInk(doc, page);
    const process = doc.context.register(doc.context.flateStream("1 0 0 0 k 0 0 20 20 re f\n/OC /OCW BDC q /GSW gs /CSW cs 1 scn 0 0 144 72 re f Q EMC"));
    page.node.set(PDFName.of("Contents"), doc.context.obj([process]));
    void white;
    const result = await separateProof(await doc.save(), "Cyan");
    if (!("bytes" in result)) throw new Error("Missing source");
    const { text } = await read(result.bytes);
    expect(text).toContain("20\n20\nre\nf");
    expect(text).not.toContain("scn");
    expect(text).not.toContain("GSW");
  });

  it.each(["1 0 0 rg 0 0 2 2 re f", "/DeviceRGB cs 0 0 0 scn 0 0 2 2 re f"])("never pretends RGB source data is CMYK (%s)", async content => {
    expect(await separateProof(await source(content), "Cyan")).toEqual({ unavailable: "rgb" });
  });

  it("rejects process overprint and non-normal blending instead of producing a false plate", async () => {
    for (const state of [{ OP: true, op: true, OPM: 1 }, { BM: "Multiply" }]) {
      const bytes = await source("1 0 0 0 k /Press gs 0 0 20 20 re f", doc => {
        doc.getPage(0).node.Resources()!.set(PDFName.of("ExtGState"), doc.context.obj({ Press: state }));
      });
      expect(await separateProof(bytes, "Cyan")).toEqual({ unavailable: "unsupported" });
    }
  });

  it("preserves color space and graphics state across content-stream boundaries", async () => {
    const bytes = await source("", doc => {
      const first = doc.context.register(doc.context.flateStream("q /DeviceCMYK cs"));
      const second = doc.context.register(doc.context.flateStream("0.1 0.2 0.3 0.4 scn 0 0 10 10 re f Q"));
      doc.getPage(0).node.set(PDFName.of("Contents"), doc.context.obj([first, second]));
    });
    const result = await separateProof(bytes, "Yellow");
    if (!("bytes" in result)) throw new Error("Missing source");
    expect((await read(result.bytes)).text).toContain("0.7\ng");
  });

  it("uses ICCBased CMYK samples directly and declines oversized image sources before decoding", async () => {
    const bytes = await source("/Photo Do", doc => {
      const profile = doc.context.register(doc.context.flateStream(new Uint8Array(), { N: 4 }));
      const image = doc.context.register(doc.context.flateStream(new Uint8Array([25, 50, 75, 100]), { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, BitsPerComponent: 8, ColorSpace: ["ICCBased", profile] }));
      doc.getPage(0).node.Resources()!.set(PDFName.of("XObject"), doc.context.obj({ Photo: image }));
    });
    const result = await separateProof(bytes, "Magenta");
    if (!("bytes" in result)) throw new Error("Missing source");
    const { page } = await read(result.bytes);
    const image = page.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict).lookup(PDFName.of("Photo")) as PDFRawStream;
    expect([...decodePDFRawStream(image).decode()]).toEqual([205]);
    const oversized = await source("/Photo Do", doc => {
      const image = doc.context.register(doc.context.flateStream(new Uint8Array(), { Type: "XObject", Subtype: "Image", Width: 65536, Height: 65536, BitsPerComponent: 8, ColorSpace: "DeviceCMYK" }));
      doc.getPage(0).node.Resources()!.set(PDFName.of("XObject"), doc.context.obj({ Photo: image }));
    });
    expect(await separateProof(oversized, "Cyan")).toEqual({ unavailable: "unsupported" });
  });

  it("supports isolated normal forms but declines a non-isolated or knockout group", async () => {
    for (const group of [{ S: "Transparency", I: true, K: false, CS: "DeviceCMYK" }, { S: "Transparency", I: false }, { S: "Transparency", I: true, K: true }]) {
      const bytes = await source("/Group Do", doc => {
        const form = doc.context.register(doc.context.flateStream("0 1 0 0 k 0 0 20 20 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 144, 72], Group: group, Resources: {} }));
        doc.getPage(0).node.Resources()!.set(PDFName.of("XObject"), doc.context.obj({ Group: form }));
      });
      const result = await separateProof(bytes, "Magenta");
      if (group.I && !group.K) expect(result).toHaveProperty("bytes");
      else expect(result).toEqual({ unavailable: "unsupported" });
    }
  });
});

describe("visible high-resolution physical region", () => {
  it("bounds the fitted and extreme panned regions without allocating a full zoomed bitmap", () => {
    expect(proofInspectionRegion({ zoom: 1, x: 0, y: 0 })).toEqual({ left: 0, top: 0, width: 1, height: 1 });
    expect(proofInspectionRegion({ zoom: 8, x: 3.5, y: -3.5 })).toEqual({ left: 0, top: 0.875, width: 0.125, height: 0.125 });
    expect(proofInspectionRegion({ zoom: 8, x: -3.5, y: 3.5 })).toEqual({ left: 0.875, top: 0, width: 0.125, height: 0.125 });
    expect(proofInspectionRegion({ zoom: 8, x: 0, y: 0 }, { width: 0.25, height: 1 })).toEqual({ left: 0.25, top: 0.4375, width: 0.5, height: 0.125 });
    expect(proofInspectionRegion({ zoom: 8, x: 3.5, y: 0 }, { width: 0.25, height: 1 })).toBeUndefined();
  });
});
