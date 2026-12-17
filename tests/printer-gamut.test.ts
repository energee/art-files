// printer-gamut.test.ts — the gamut check, suggestion, highlight and picker
// stripes (src/printerGamut.ts).
import { beforeAll, expect, it } from "vitest";
import engine from "jscolorengine";
import { parseHexFill } from "../src/layout";
import { createPrinterGamut, type PrinterGamut } from "../src/printerGamut";
import { printerProfile } from "./icc-fixture";
import { createSoftProof } from "../src/softProof";
import { inkOf } from "../src/components/previewOverlay";

let gamut: PrinterGamut;
beforeAll(() => { gamut = createPrinterGamut(printerProfile()); });

it("distinguishes saturated screen primaries from reproducible midtones and paper white", () => {
  expect(gamut.outside("#00ff00")).toBe(true);
  expect(gamut.outside("#0000ff")).toBe(true);
  expect(gamut.outside("#ffffff")).toBe(false);
  expect(gamut.outside("#888888")).toBe(false);
});

it("suggests printable HEX colors with no perceptually closer printable one-step neighbour", () => {
  const srgb = new engine.Profile();
  srgb.load("*sRGB");
  const lab = (hex: `#${string}`) => {
    const { r, g, b } = parseHexFill(hex);
    return engine.convert.RGBDevice2LabD50([r, g, b], srgb);
  };
  for (const source of ["#00ff00", "#0000ff", "#ff00ff"] as const) {
    const match = gamut.suggest(source)!;
    expect(match).toMatch(/^#[a-f0-9]{6}$/);
    expect(gamut.outside(match)).toBe(false);
    expect(gamut.suggest(match)).toBeUndefined();
    const target = lab(source);
    const delta = engine.convert.deltaE2000(target, lab(match));
    expect(delta).toBeLessThan(engine.convert.deltaE2000(target, lab("#888888")));
    const { r, g, b } = parseHexFill(match);
    const adjacent = (x: number) => [-1, 0, 1].map((d) => Math.round(x * 255) + d).filter((v) => v >= 0 && v <= 255);
    for (const red of adjacent(r)) for (const green of adjacent(g)) for (const blue of adjacent(b)) {
      const candidate = `#${[red, green, blue].map((c) => c.toString(16).padStart(2, "0")).join("")}` as const;
      if (!gamut.outside(candidate)) expect(engine.convert.deltaE2000(target, lab(candidate))).toBeGreaterThanOrEqual(delta);
    }
  }
  expect(gamut.suggest("#ffffff")).toBeUndefined();
});

// User decision on PR #864: the warning is drawn as stripes from flags, not
// painted #ff00ff, so a magenta fill like cmyk(0,100,0,0) can't pass for it,
// and anti-aliased edges under 50% alpha aren't flagged.
it("flags original RGB inks and raster tints, but never direct CMYK ink recipes, without repainting them", () => {
  const warning = gamut.highlight();
  expect(warning.flagged?.("#00ff00")).toBe(true);
  expect(warning.color("#00ff00")).toBe("#00ff00");
  expect(warning.flagged?.("#888888")).toBe(false);
  expect(warning.flagged?.("cmyk(100,0,100,0)")).toBe(false);
  expect(warning.flagged?.("cmyk(100,0,100,0)", true)).toBe(true);
  expect(warning.color("cmyk(100,0,100,0)", true)).toBe("#00ff00");
  expect(warning.flagged?.("cmyk(0,100,0,0)")).toBe(false);
  expect(warning.color("cmyk(0,100,0,0)")).toBe("#ff00ff");
  const pixels = new Uint8ClampedArray([0, 255, 0, 127, 0, 255, 0, 128, 136, 136, 136, 255, 0, 0, 255, 0]);
  const original = [...pixels];
  const flags = new Uint8ClampedArray(pixels.length);
  warning.rgba(pixels, flags);
  expect([...pixels]).toEqual(original);
  expect([...flags].filter((_, i) => i % 4 === 3)).toEqual([0, 255, 0, 0]);
});

it("checks before proofing, preserving the proof for printable colors and alpha across unequal bands", () => {
  const proof = createSoftProof(printerProfile());
  const combined = gamut.highlight(proof);
  expect(combined.flagged?.("#00ff00")).toBe(true);
  expect(combined.color("#00ff00")).toBe(proof.color("#00ff00"));
  expect(combined.color("#888888")).toBe(proof.color("#888888"));
  expect(combined.color("cmyk(100,0,100,0)")).toBe(proof.color("cmyk(100,0,100,0)"));
  const grey = new Uint8ClampedArray([136, 136, 136, 215]);
  const blue = new Uint8ClampedArray([0, 0, 255, 160]);
  const pixels = new Uint8ClampedArray([...grey, ...blue]);
  proof.rgba(grey);
  proof.rgba(blue);
  const flags = new Uint8ClampedArray(pixels.length);
  combined.rgba(pixels, flags);
  expect([...pixels]).toEqual([...grey, ...blue]);
  expect([flags[3], flags[7]]).toEqual([0, 255]);
  const band = new Uint8ClampedArray([0, 255, 0, 255]);
  const bandFlags = new Uint8ClampedArray(4);
  combined.rgba(band, bandFlags);
  expect(bandFlags[3]).toBe(255);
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

it("never flags or replaces neutral HEX vectors, which print K-only, but still checks neutral raster tints", () => {
  // default_cmyk.icc puts #000000 past the limit through the sRGB map.
  expect(gamut.outside("#000000")).toBe(false);
  expect(gamut.suggest("#000000")).toBeUndefined();
  const warning = gamut.highlight();
  expect(warning.flagged?.("#000000")).toBe(false);
  expect(warning.flagged?.("#000000", true)).toBe(true);
});

// Review #860: with Gamut warning on and Proof colors off, the in-place
// editor keeps its white-ink display; its DOM text can't draw the stripes.
it("keeps the editor's white-ink display under a warning-only highlight", () => {
  const warning = gamut.highlight();
  expect(inkOf({ fill: "#888888", layer: "white" }, warning)).toBe("#FFFFFF");
  expect(inkOf({ fill: "#00ff00", layer: "white" }, warning)).toBe("#FFFFFF");
  expect(inkOf({ fill: "#888888", layer: "metallic" }, warning)).toBe("#888888");
  const proof = createSoftProof(printerProfile());
  expect(inkOf({ fill: "#888888", layer: "white" }, gamut.highlight(proof))).toBe(proof.color("#888888"));
});
