// pdf/cmyk.ts — CMYK PDF rasters: decodes embedded PNG/JPEG art, reads its
// embedded ICC profile, and rewrites it as DeviceCMYK in place (PNG as Flate
// samples, JPEG re-encoded as a CMYK JPEG by pdf/cmykJpeg.ts).
import { decodePDFRawStream, PDFDocument, PDFImage, PDFName, PDFRawStream } from "pdf-lib";
import { decode } from "jpeg-js";
import { unzlibSync } from "fflate";
import type { CollabImage } from "./build";
import type { PrinterTransform } from "../icc";
import { CMYK_JPEG_DECODE, encodeCmykJpeg, qualityOf } from "./cmykJpeg";

/** Convert an embedded raster in place, keeping its dimensions, reference and
 *  alpha mask. Native CMYK JPEGs retain their original samples and Decode array.
 *  A PNG becomes Flate CMYK samples; an RGB JPEG is re-encoded as a CMYK JPEG
 *  at about its own quality (pdf/cmykJpeg.ts), which is lossy but keeps the
 *  PDF near the size of Original's, where Flate samples grew it several-fold. */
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

  const { profile, storedRgb, luma, subsampled } = source.kind === "jpg"
    ? jpegMetadata(source.bytes)
    : { profile: pngProfile(source.bytes), storedRgb: false, luma: undefined, subsampled: false };
  let samples: Uint8Array;
  if (source.kind === "jpg") {
    // Typed arrays work in the browser and the export worker without Buffer.
    // Keep jpeg-js's 100 MP resolution cap for untrusted uploads, but double
    // its 512 MB memory budget, which stopped at about 40 MP while Original
    // (no decode) still exported. jpeg-js reads Adobe transform 0 as YCbCr
    // unless told; browsers don't.
    samples = decode(source.bytes, {
      useTArray: true, formatAsRGBA: false, maxMemoryUsageInMB: 1024, ...(storedRgb && { colorTransform: false }),
    }).data;
  } else {
    samples = decodePDFRawStream(original).decode();
  }

  const inks = transform ? transform.pixels(samples, profile) : unprofiledPixels(samples);
  const dict = {
    Type: "XObject", Subtype: "Image", Width: image.width, Height: image.height,
    ColorSpace: "DeviceCMYK", BitsPerComponent: 8,
    SMask: original.dict.get(PDFName.of("SMask")),
  };
  if (source.kind === "jpg") {
    const jpeg = encodeCmykJpeg(inks, image.width, image.height, qualityOf(luma), subsampled);
    doc.context.assign(image.ref, doc.context.stream(jpeg, { ...dict, Filter: "DCTDecode", Decode: CMYK_JPEG_DECODE }));
  } else {
    doc.context.assign(image.ref, doc.context.flateStream(inks, dict));
  }
}

/** Maximum-black generation without per-pixel objects or tuples. Above 99%
 *  black (max <= 2) C, M and Y drop to 0, so near-black noise prints no
 *  colour cast; pdf/build.ts's processColor does the same for unprofiled
 *  vectors. Total ink never exceeds 300%: the brightest channel's ink is
 *  always 0, so C+M+Y <= 200% and K <= 100%. */
// ponytail: the 300% limit holds by construction, add an explicit cap if a press needs less.
function unprofiledPixels(samples: Uint8Array): Uint8Array {
  const inks = new Uint8Array(samples.length / 3 * 4);
  for (let src = 0, dst = 0; src < samples.length; src += 3, dst += 4) {
    const r = samples[src], g = samples[src + 1], b = samples[src + 2];
    const max = Math.max(r, g, b);
    if (max > 2) {
      inks[dst] = Math.round((max - r) * 255 / max);
      inks[dst + 1] = Math.round((max - g) * 255 / max);
      inks[dst + 2] = Math.round((max - b) * 255 / max);
    }
    inks[dst + 3] = 255 - max;
  }
  return inks;
}

function latin1(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}

/** A PNG's iCCP profile (keyword, NUL, method 0, zlib data), read up to the
 *  first IDAT, where the PNG specification places it. */
function pngProfile(bytes: Uint8Array): Uint8Array | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = view.getUint32(at);
    const type = latin1(bytes.subarray(at + 4, at + 8));
    if (type === "IDAT" || at + 12 + length > bytes.length) return;
    if (type === "iCCP") {
      const data = bytes.subarray(at + 8, at + 8 + length);
      const nul = data.indexOf(0);
      try {
        return nul > 0 && data[nul + 1] === 0 ? unzlibSync(data.subarray(nul + 2)) : undefined;
      } catch {
        return; // a corrupt profile reads as untagged, like a browser's
      }
    }
    at += 12 + length;
  }
}

/** A JPEG's APP2 ICC_PROFILE chunks joined in sequence order, whether an
 *  Adobe APP14 marker says the samples are stored as RGB (transform 0), and
 *  quantisation table 0 and chroma subsampling, to re-encode CMYK alike.
 *  Markers are read up to the first scan. */
function jpegMetadata(bytes: Uint8Array): {
  profile?: Uint8Array; storedRgb: boolean; luma?: number[]; subsampled: boolean;
} {
  const chunks: Uint8Array[] = [];
  let storedRgb = false;
  let luma: number[] | undefined;
  let subsampled = false;
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; } // fill byte
    if (marker === 0xda || marker === 0xd9) break; // start of scan, end of image
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    const data = bytes.subarray(at + 4, at + 2 + length);
    if (marker === 0xe2 && latin1(data.subarray(0, 12)) === "ICC_PROFILE\0") chunks[data[12]] = data.subarray(14);
    if (marker === 0xee && latin1(data.subarray(0, 5)) === "Adobe") storedRgb = data[11] === 0;
    if (marker === 0xdb) luma ??= tableZero(data);
    // SOF0-2: the first component's sampling factors follow 6 header bytes.
    if (marker >= 0xc0 && marker <= 0xc2) subsampled = data[5] >= 3 && data[7] !== 0x11;
    at += 2 + length;
  }
  const parts = chunks.filter(Boolean);
  if (!parts.length) return { storedRgb, luma, subsampled };
  const profile = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((offset, part) => (profile.set(part, offset), offset + part.length), 0);
  return { profile, storedRgb, luma, subsampled };
}

/** Table 0 of a DQT segment, which may hold several 8- or 16-bit tables. */
function tableZero(data: Uint8Array): number[] | undefined {
  for (let at = 0; at < data.length;) {
    const wide = data[at] >> 4, id = data[at] & 15;
    const size = wide ? 128 : 64;
    if (id === 0) {
      const values = data.subarray(at + 1, at + 1 + size);
      if (values.length < size) return;
      return Array.from({ length: 64 }, (_, i) => wide ? (values[i * 2] << 8) | values[i * 2 + 1] : values[i]);
    }
    at += 1 + size;
  }
}
