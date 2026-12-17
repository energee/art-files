import engine from "jscolorengine";
import { loadPrinterProfile, type PrinterProfile } from "./icc";
import { parseFill } from "./layout";

// The map stores CIEDE2000 distance in tenths in every output channel.
// Allow small profile interpolation and rounding differences near the edge.
const LIMIT = 30;

export interface PrinterGamut {
  outside(hex: `#${string}`): boolean;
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
  return {
    outside(hex) {
      const { r, g, b } = parseFill(hex).rgb;
      sample[0] = r * 255;
      sample[1] = g * 255;
      sample[2] = b * 255;
      map.array(sample, false, false, false, 1, distance);
      return distance[0] > LIMIT;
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
