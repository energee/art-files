import { beforeAll, expect, it } from "vitest";
import { createPrinterGamut, type PrinterGamut } from "../src/printerGamut";
import { printerProfile } from "./icc-fixture";

let gamut: PrinterGamut;
beforeAll(() => { gamut = createPrinterGamut(printerProfile()); });

it("distinguishes saturated screen primaries from reproducible midtones and paper white", () => {
  expect(gamut.outside("#00ff00")).toBe(true);
  expect(gamut.outside("#0000ff")).toBe(true);
  expect(gamut.outside("#ffffff")).toBe(false);
  expect(gamut.outside("#888888")).toBe(false);
});

it("matches the selected HEX warning across the picker plane as hue changes", () => {
  const width = 32, height = 16;
  const data = new Uint8ClampedArray(width * height * 4);
  const image = { width, height, data } as ImageData;
  const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3];
  const masks = [0, 120, 240, 360].map((hue) => {
    gamut.paintMask(hue, image);
    expect(alpha(0, 0)).toBe(0);
    expect(alpha(31, 0)).toBe(255);
    // Sample the same mid-brightness ramp using independent RGB endpoints.
    for (let x = 0; x < width; x++) {
      const v = 255 * (1 - 6.5 / height);
      const low = Math.round(v * (1 - (x + 0.5) / width));
      const rgb = [low, low, low];
      rgb[(hue % 360) / 120] = Math.round(v);
      const hex = rgb.map((c) => c.toString(16).padStart(2, "0")).join("");
      expect(alpha(x, 6) === 255).toBe(gamut.outside(`#${hex}`));
    }
    return data.filter((_, i) => i % 4 === 3);
  });
  expect(masks[0]).not.toEqual(masks[1]);
  expect(masks[0]).toEqual(masks[3]);
});
