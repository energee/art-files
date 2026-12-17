import engine from "jscolorengine";

export type PrinterProfile = { name: string; bytes: Uint8Array };
export const MAX_PROFILE_BYTES = 32 * 1024 * 1024;

export interface PrinterTransform {
  /** Normalized sRGB to normalized process inks for PDF operators. */
  convert(rgb: { r: number; g: number; b: number }): [number, number, number, number];
  /** Packed RGB to packed CMYK. Alpha travels separately in the PDF soft mask.
   *  `source` is the raster's embedded ICC profile (read by pdf/cmyk.ts);
   *  an RGB one replaces sRGB as the input, as the browser's
   *  colour-managed preview and proof read it. Anything else stays sRGB. */
  pixels(rgb: Uint8Array, source?: Uint8Array): Uint8Array;
}

/** A standalone CMYK output profile, never a monitor, source or device link. */
export function loadPrinterProfile({ bytes }: PrinterProfile): engine.Profile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (bytes.length < 132 || bytes.length > MAX_PROFILE_BYTES || view.getUint32(0) !== bytes.length
    || (bytes[8] !== 2 && bytes[8] !== 4) || signature(36) !== "acsp"
    || signature(12) !== "prtr" || signature(16) !== "CMYK"
    || (signature(20) !== "Lab " && signature(20) !== "XYZ ")) {
    throw new Error("Expected a CMYK printer ICC profile (v2 or v4).");
  }
  const output = new engine.Profile();
  output.loadBinary(bytes);
  if (!output.loaded) throw new Error(output.lastError.text);
  if (!output.B2A[engine.eIntent.relative]) throw new Error("Missing ICC output conversion table.");
  return output;
}

/** Shared by PDF export and soft proofing so their raster separations agree. */
export function createPrinterRgbTransform(output: engine.Profile, input: engine.Profile | "*sRGB" = "*sRGB"): engine.Transform {
  // Pin the JS kernel: packaged webviews forbid WebAssembly compilation.
  const transform = new engine.Transform({ dataFormat: "int8", buildLut: true, lutMode: "int", BPC: true });
  transform.create(input, output, engine.eIntent.relative);
  return transform;
}

/** An embedded RGB source profile's transform, or undefined to keep sRGB:
 *  a grey or CMYK profile cannot read the RGB samples, and a profile the
 *  engine rejects is treated as untagged, as before profiles were read. */
function sourceTransform(output: engine.Profile, bytes: Uint8Array): engine.Transform | undefined {
  const signature = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (bytes.length < 132 || bytes.length > MAX_PROFILE_BYTES || signature(36) !== "acsp" || signature(16) !== "RGB ") return;
  const input = new engine.Profile();
  input.loadBinary(bytes);
  if (!input.loaded) return;
  try {
    return createPrinterRgbTransform(output, input);
  } catch {
    return;
  }
}

/** Validate the actual transform at import and again at the PDF boundary. */
export function createPrinterTransform(profile: PrinterProfile): PrinterTransform {
  const output = loadPrinterProfile(profile);
  const transform = createPrinterRgbTransform(output);
  const sample = new Uint8ClampedArray(3);
  const inks = new Uint8ClampedArray(4);
  return {
    convert({ r, g, b }) {
      sample[0] = r * 255;
      sample[1] = g * 255;
      sample[2] = b * 255;
      transform.array(sample, false, false, false, 1, inks);
      return [inks[0] / 255, inks[1] / 255, inks[2] / 255, inks[3] / 255];
    },
    pixels(rgb, source) {
      const data = ((source && sourceTransform(output, source)) || transform).array<Uint8ClampedArray>(rgb, false, false);
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    },
  };
}
