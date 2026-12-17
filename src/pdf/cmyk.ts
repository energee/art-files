import { decodePDFRawStream, PDFDocument, PDFImage, PDFName, PDFRawStream } from "pdf-lib";
import { decode } from "jpeg-js";
import type { CollabImage } from "./build";
import type { PrinterTransform } from "../icc";

/** Convert an embedded raster in place, keeping its dimensions, reference and
 *  alpha mask. Native CMYK JPEGs retain their original samples and Decode array. */
export async function convertRasterToCmyk(
  doc: PDFDocument,
  image: PDFImage,
  source: Exclude<CollabImage, { kind: "svg" }>,
  transform?: PrinterTransform,
): Promise<void> {
  await image.embed(); // prevents save() from overwriting the converted stream
  const original = doc.context.lookup(image.ref);
  if (!(original instanceof PDFRawStream)) throw new Error("Expected an embedded PDF image stream");
  if (original.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceCMYK")) return;

  let samples: Uint8Array;
  if (source.kind === "jpg") {
    // Typed arrays work in the browser and the export worker without Buffer.
    // Retain jpeg-js's resolution and memory limits for untrusted uploads.
    samples = decode(source.bytes, { useTArray: true, formatAsRGBA: false }).data;
  } else {
    samples = decodePDFRawStream(original).decode();
  }

  const inks = transform ? transform.pixels(samples) : unprofiledPixels(samples);
  doc.context.assign(image.ref, doc.context.flateStream(inks, {
    Type: "XObject", Subtype: "Image", Width: image.width, Height: image.height,
    ColorSpace: "DeviceCMYK", BitsPerComponent: 8,
    SMask: original.dict.get(PDFName.of("SMask")),
  }));
}

/** Maximum-black generation without per-pixel objects or tuples. */
function unprofiledPixels(samples: Uint8Array): Uint8Array {
  const inks = new Uint8Array(samples.length / 3 * 4);
  for (let src = 0, dst = 0; src < samples.length; src += 3, dst += 4) {
    const r = samples[src], g = samples[src + 1], b = samples[src + 2];
    const max = Math.max(r, g, b);
    if (max) {
      inks[dst] = Math.round((max - r) * 255 / max);
      inks[dst + 1] = Math.round((max - g) * 255 / max);
      inks[dst + 2] = Math.round((max - b) * 255 / max);
    }
    inks[dst + 3] = 255 - max;
  }
  return inks;
}
