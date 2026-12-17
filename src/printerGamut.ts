// printerGamut.ts — which sRGB colours a printer profile can't closely
// reproduce: the HEX picker's warning, stripes and suggestion, and the
// flags behind the preview's striped Gamut warning (canvas/draw.ts paints them).
import engine from "jscolorengine";
import { loadPrinterProfile, type PrinterProfile } from "./icc";
import { cssFill, isNeutral, parseHexFill } from "./layout";
import type { SoftProof } from "./softProof";

type Hex = `#${string}`;

// The map stores CIEDE2000 distance in tenths in every output channel.
// Allow small profile interpolation and rounding differences near the edge.
const LIMIT = 30;

export interface PrinterGamut {
  outside(hex: Hex): boolean;
  suggest(hex: Hex): Hex | undefined;
  highlight(proof?: SoftProof): SoftProof;
  paintMask(hue: number, image: ImageData): void;
}

export function createPrinterGamut(profile: PrinterProfile): PrinterGamut {
  const output = loadPrinterProfile(profile);
  if (!output.A2B[engine.eIntent.relative]) throw new Error("Missing ICC reverse conversion table for gamut checking.");
  // Compare source Lab to Lab reproduced by the profile, not to a screen
  // rendering clipped to sRGB. No black-point remapping for the gamut test.
  const map = new engine.Transform({
    dataFormat: "int8", buildLut: true, lutMode: "int", BPC: false,
    lutGamutMode: "map", lutGamutMapScale: 25.5, gamutDeFn: engine.convert.deltaE2000,
  });
  map.create("*sRGB", output, engine.eIntent.relative);
  const sample = new Uint8ClampedArray(3);
  const distance = new Uint8ClampedArray(4);
  let plane = new Uint8ClampedArray(0);

  function outside(r: number, g: number, b: number) {
    sample[0] = r;
    sample[1] = g;
    sample[2] = b;
    map.array(sample, false, false, false, 1, distance);
    return distance[0] > LIMIT;
  }

  const lab = (r: number, g: number, b: number) =>
    engine.convert.RGBDevice2LabD50([r / 255, g / 255, b / 255], map.inputProfile);
  // Cache the printable part of a coarse sRGB grid once per profile. Search
  // globally first: reducing saturation alone can miss a much closer shade.
  function printableGrid() {
    const grid = [];
    for (let r = 0; r <= 255; r += 17) {
      for (let g = 0; g <= 255; g += 17) {
        for (let b = 0; b <= 255; b += 17) {
          if (!outside(r, g, b)) grid.push({ r, g, b, lab: lab(r, g, b) });
        }
      }
    }
    return grid;
  }
  let grid: { r: number; g: number; b: number; lab: engine.LabColor }[] | undefined;

  // The map's verdict for any colour, greys included, as raster tints need.
  // outside() and suggest() judge vector HEX fills instead: a neutral one
  // prints K-only (see isNeutral), so it is never out of gamut.
  function rasterOutside(hex: Hex): boolean {
    const { r, g, b } = parseHexFill(hex);
    return outside(r * 255, g * 255, b * 255);
  }

  return {
    outside(hex) {
      return !isNeutral(parseHexFill(hex)) && rasterOutside(hex);
    },
    suggest(hex) {
      const { r, g, b } = parseHexFill(hex);
      if (isNeutral({ r, g, b })) return;
      const red = Math.round(r * 255), green = Math.round(g * 255), blue = Math.round(b * 255);
      if (!outside(red, green, blue)) return;
      const target = lab(red, green, blue);
      let best = Infinity;
      let br = red, bg = green, bb = blue;
      function consider(r: number, g: number, b: number, color: engine.LabColor) {
        const delta = engine.convert.deltaE2000(target, color);
        if (delta >= best) return;
        best = delta;
        br = r;
        bg = g;
        bb = b;
      }
      grid ??= printableGrid();
      for (const point of grid) consider(point.r, point.g, point.b, point.lab);

      // Refine at actual 8-bit HEX coordinates, checking every candidate
      // against the same map as the warning. Include the original's neighbours
      // for colours just across a boundary between grid points.
      function refine(x: number, y: number, z: number, step: number) {
        for (let r = x - step; r <= x + step; r += step) {
          for (let g = y - step; g <= y + step; g += step) {
            for (let b = z - step; b <= z + step; b += step) {
              if (r < 0 || g < 0 || b < 0 || r > 255 || g > 255 || b > 255) continue;
              if (!outside(r, g, b)) consider(r, g, b, lab(r, g, b));
            }
          }
        }
      }
      for (const step of [8, 4, 2, 1]) {
        refine(red, green, blue, step);
        let previous: number;
        do {
          previous = best;
          refine(br, bg, bb, step);
        } while (best < previous);
      }
      if (best === Infinity) return;
      return `#${((br << 16) | (bg << 8) | bb).toString(16).padStart(6, "0")}`;
    },
    highlight(proof) {
      let distances = new Uint8ClampedArray(0);
      return {
        warningOnly: !proof,
        color: (fill, rasterTint) => proof?.color(fill, rasterTint) ?? cssFill(fill),
        flagged: (fill, rasterTint = false) => {
          // Direct vector recipes and neutral HEX vectors already specify
          // printer inks. Raster tints, greys included, are flattened to RGB
          // before printing, just like image pixels.
          if (fill === "none") return false;
          const hex = cssFill(fill) as Hex;
          return rasterTint ? rasterOutside(hex) : fill.startsWith("#") && this.outside(hex);
        },
        rgba(data, flags) {
          // Classify the original pixels, not the already gamut-mapped proof.
          // The distance LUT writes four identical bytes per pixel (no alpha).
          if (flags) {
            if (distances.length < data.length) distances = new Uint8ClampedArray(data.length);
            map.array(data, true, false, false, data.length / 4, distances);
            // Under 50% alpha (anti-aliased edges) is never flagged.
            for (let i = 3; i < data.length; i += 4) flags[i] = distances[i - 3] > LIMIT && data[i] >= 128 ? 255 : 0;
          }
          proof?.rgba(data);
        },
      };
    },
    paintMask(hue, { data, width, height }) {
      // react-colorful's plane runs white to pure hue across the top,
      // fading to black at the bottom. Sample the centre of each cell.
      const channel = (offset: number) => Math.max(0, Math.min(1, Math.abs((hue / 60 + offset) % 6 - 3) - 1));
      const r = channel(0), g = channel(4), b = channel(2);
      const pixels = width * height;
      if (plane.length !== pixels * 3) plane = new Uint8ClampedArray(pixels * 3);
      let i = 0;
      for (let y = 0; y < height; y++) {
        const value = 255 * (1 - (y + 0.5) / height);
        for (let x = 0; x < width; x++) {
          const chroma = value * (x + 0.5) / width;
          plane[i++] = value - chroma * (1 - r);
          plane[i++] = value - chroma * (1 - g);
          plane[i++] = value - chroma * (1 - b);
        }
      }
      map.array(plane, false, false, false, pixels, data);
      for (let j = 3; j < data.length; j += 4) data[j] = data[j] > LIMIT ? 255 : 0;
    },
  };
}
