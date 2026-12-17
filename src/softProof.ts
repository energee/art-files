// softProof.ts — Proof colors: maps vector inks and raster pixels through the
// printer profile and back to sRGB, the same separations the PDF writes.
import engine from "jscolorengine";
import { createPrinterRgbTransform, loadPrinterProfile } from "./icc";
import type { PrinterProfile } from "./icc";
import { cssFill, isNeutral, parseFill } from "./layout";
import type { Fill } from "./types";

export interface SoftProof {
  /** Vector inks follow the PDF; raster tints first use the cssFill RGB approximation. */
  color(fill: Fill, rasterTint?: boolean): string;
  /** Transform unpremultiplied sRGB pixels in place without changing alpha.
   *  A gamut warning also sets `flags` (same RGBA layout) to alpha 255 where
   *  a pixel is out of gamut. */
  rgba(data: Uint8ClampedArray, flags?: Uint8ClampedArray): void;
  /** Gamut warning only (printerGamut.ts highlight): whether this vector ink
   *  or raster tint is out of gamut, for canvas/draw.ts to stripe. */
  flagged?(fill: Fill, rasterTint?: boolean): boolean;
  /** A gamut warning with Proof colors off: colours are the art's own, so
   *  display rules that differ from the art, like the editor's white-ink
   *  text, still apply. */
  warningOnly?: boolean;
}

/** Relative-colorimetric screen preview of the same separations as the PDF.
 *  Keep an instance for the selected profile: LUTs and colour caches are built
 *  once, and the intermediate raster buffer grows only when needed. */
export function createSoftProof(profile: PrinterProfile): SoftProof {
  const output = loadPrinterProfile(profile);
  if (!output.A2B[engine.eIntent.relative]) throw new Error("Missing ICC reverse conversion table for soft proofing.");

  const forward = createPrinterRgbTransform(output);
  // Pin both reverse paths to JS too: packaged webviews prohibit WASM compilation.
  const reverse = new engine.Transform({ dataFormat: "int8", buildLut: true, lutMode: "int", BPC: true });
  reverse.create(output, "*sRGB", engine.eIntent.relative);
  // Device floats keep explicit, fractional vector ink percentages intact.
  const vector = new engine.Transform({ dataFormat: "device", lutMode: "int", BPC: true });
  vector.create(output, "*sRGB", engine.eIntent.relative);

  const vectorColors = new Map<Fill, string>();
  const rasterColors = new Map<Fill, string>();
  const rgb = new Uint8ClampedArray(3);
  const inks = new Uint8ClampedArray(4);
  const device = new Float64Array(4);
  let rasterInks = new Uint8ClampedArray(0);

  function hex(channels: ArrayLike<number>, scale = 1): string {
    const r = Math.max(0, Math.min(255, Math.round(channels[0] * scale)));
    const g = Math.max(0, Math.min(255, Math.round(channels[1] * scale)));
    const b = Math.max(0, Math.min(255, Math.round(channels[2] * scale)));
    return `#${(0x1000000 + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
  }

  return {
    color(fill, rasterTint = false) {
      const cache = rasterTint ? rasterColors : vectorColors;
      const cached = cache.get(fill);
      if (cached !== undefined) return cached;
      const { rgb: source, cmyk } = parseFill(rasterTint ? cssFill(fill) as Fill : fill);
      if (!rasterTint && (cmyk || isNeutral(source))) {
        device[0] = cmyk ? cmyk[0] / 100 : 0;
        device[1] = cmyk ? cmyk[1] / 100 : 0;
        device[2] = cmyk ? cmyk[2] / 100 : 0;
        device[3] = cmyk ? cmyk[3] / 100 : 1 - source.r;
      } else {
        rgb[0] = source.r * 255;
        rgb[1] = source.g * 255;
        rgb[2] = source.b * 255;
        forward.array(rgb, false, false, false, 1, inks);
        if (rasterTint) {
          reverse.array(inks, false, false, false, 1, rgb);
        } else {
          for (let i = 0; i < 4; i++) device[i] = inks[i] / 255;
        }
      }
      const result = rasterTint ? hex(rgb) : hex(vector.transform<number[]>(device), 255);
      cache.set(fill, result);
      return result;
    },
    rgba(data) {
      if (!data.length) return;
      const pixels = data.length / 4;
      const required = pixels * 5;
      if (rasterInks.length < required) rasterInks = new Uint8ClampedArray(required);
      // CMYKA carries alpha separately from colour; no per-pixel objects or
      // un/premultiplication, and the final kernel writes directly to ImageData.
      forward.array(data, true, true, true, pixels, rasterInks);
      reverse.array(rasterInks, true, true, true, pixels, data);
    },
  };
}
