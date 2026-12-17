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

it("paints a small opening plate without losing mask resolution or changing settled dimensions", () => {
  const plan = [{ ...paths, layer: "metallic" as const }];
  const full = buildLabelTextures(plan, {}, "serif", null);
  const first = buildLabelTextures(plan, {}, "serif", null, () => 800);
  expect(first.art.width).toBe(800);
  expect(first.mask!.canvas.width).toBe(full.art.width);
  const refined = first.refine!();
  expect([refined.width, refined.height]).toEqual([full.art.width, full.art.height]);
  const large = buildLabelTextures(plan, {}, "serif", null, () => full.art.width);
  expect(large.art.width).toBe(full.art.width);
  expect(large.refine).toBeUndefined();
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
