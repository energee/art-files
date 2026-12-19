// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { buildLabelTextures } from "../src/three/labelTextures";
import type { PlacedLayer } from "../src/planLayers";
import type { PlacedBarcode } from "../src/plan";
import { setBleed, liveGeometry } from "../src/layout";

vi.mock("../src/canvas/draw", () => ({ drawPlate: vi.fn() }));
vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
const page = { kind: "page", role: "mask", asset: "mask", id: "mask", x: 0, y: 0, w: 200, h: 50 } as const;
const paths = { kind: "paths", id: "logo", layer: "white", fill: "#fff", paths: ["M0 0L1 1"], stroke: null, x: 0, y: 0 } as const;
const code: PlacedBarcode = {
  kind: "barcode", id: "code", S: 1, stroke: "none", fill: "#000", fillLayer: "white", strokeLayer: "metallic",
  textSize: 12, rotated: false, geo: { bars: [{ x: 1, yTop: 2, w: 3, h: 8 }], mod: 1, bottom: 10, digits: [] }, digits: [], footprint: [],
};
const mask = (item: PlacedLayer) => buildLabelTextures([item], {}, "serif", null).mask;

it("omits the mask only for a flood with no visible knockouts", () => {
  expect(mask(paths)).toBeNull();
  expect(mask(code)).toBeNull();
  expect(mask({ ...code, stroke: "#000", S: 0 })).toBeNull();
  expect(mask({ ...code, stroke: "#000" })).not.toBeNull();
  expect(mask({ ...code, fillLayer: "metallic" })).not.toBeNull();
  expect(mask({ ...paths, stroke: { fill: "#fff", layer: "metallic", w: 1 } })).not.toBeNull();
  expect(mask({ ...paths, layer: "metallic" })).not.toBeNull();
});

it("creates foil for a standalone knockout and invalidates cached plates on inversion and effect edits", () => {
  const item = { kind: "image", id: "spot", asset: "stamp", x: 0, y: 0, w: 10, h: 10,
    printMask: { effect: "metallic", invert: false } } as const;
  const assets = { images: { stamp: {} as ImageBitmap } };
  expect(mask(item)).toBeNull();
  const first = buildLabelTextures([item], assets, "serif", null);
  expect(first.mask).not.toBeNull();
  const inverted = { ...item, printMask: { ...item.printMask, invert: true } };
  const next = buildLabelTextures([inverted], assets, "serif", first);
  expect(next.mask).not.toBe(first.mask);
  const white = { ...item, printMask: { effect: "white", invert: true } } as const;
  expect(buildLabelTextures([white], assets, "serif", next).mask).toBeNull();
  const foil = { ...paths, layer: "metallic" } as const;
  const mixed = buildLabelTextures([foil, inverted], assets, "serif", null);
  expect(buildLabelTextures([foil, white], assets, "serif", mixed).mask).not.toBe(mixed.mask);
});

it("refines both small opening plates and never reuses a draft mask on edits", () => {
  const plan = [{ ...paths, layer: "metallic" as const }];
  const full = buildLabelTextures(plan, {}, "serif", null);
  const first = buildLabelTextures(plan, {}, "serif", null, () => 800);
  expect(first.art.width).toBe(800);
  expect(first.mask!.canvas.width).toBe(800);
  const refined = first.detail!.finish();
  expect([refined.art.width, refined.art.height]).toEqual([full.art.width, full.art.height]);
  expect(refined.mask!.canvas.width).toBe(full.art.width);
  expect(buildLabelTextures(plan, {}, "serif", first).mask!.canvas.width).toBe(full.art.width);
  const large = buildLabelTextures(plan, {}, "serif", null, () => full.art.width);
  expect(large.art.width).toBe(full.art.width);
  expect(large.detail).toBeUndefined();
});

it("reuses both detached plates for the opening but never overwrites them at zoom", () => {
  const plan = [{ ...paths, layer: "metallic" as const }];
  const pair = { art: document.createElement("canvas"), mask: document.createElement("canvas") };
  const draft = buildLabelTextures(plan, {}, "serif", null, () => 900, pair);
  expect(draft.art).toBe(pair.art);
  expect(draft.mask!.canvas).toBe(pair.mask);
  const zoomed = buildLabelTextures(plan, {}, "serif", null, () => 0, pair);
  expect(zoomed.art).not.toBe(pair.art);
  expect(zoomed.mask!.canvas.width).toBeGreaterThan(pair.mask.width);
});

it("distinguishes unavailable, replaced and background-only page bitmaps", () => {
  expect(mask(page)).toBeNull();
  const first = { images: { mask: {} as ImageBitmap } };
  const prior = buildLabelTextures([page], first, "serif", null);
  expect(prior.mask).not.toBeNull();
  expect(buildLabelTextures([page], { images: { mask: {} as ImageBitmap } }, "serif", prior).mask).not.toBe(prior.mask);
  expect(buildLabelTextures([{ ...page, role: "background" }], first, "serif", prior).mask).toBeNull();
});

it("invalidates the mask when bleed shifts even with unchanged geometry", () => {
  const plan = [{ ...paths, layer: "metallic" as const }];
  const prior = buildLabelTextures(plan, {}, "serif", null);
  const bleed = liveGeometry().bleedIn;
  try {
    setBleed(bleed + 0.01);
    expect(buildLabelTextures(plan, {}, "serif", prior).mask).not.toBe(prior.mask);
  } finally {
    setBleed(bleed);
  }
});
