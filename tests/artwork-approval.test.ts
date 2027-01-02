import { expect, it, vi } from "vitest";
import { PNG } from "pngjs";
import { printSignature } from "../src/artworkApproval";
import { planOutput } from "../src/printPlan";
import { parseLabel } from "../src/model/files";
import { starterMaster } from "../src/model/starterLayers";
import type { ImageLayer } from "../src/model/layers";
import { assets } from "./fixtures";

vi.mock("../src/fonts", () => ({ loadFonts: async () => assets.fonts }));

const settings = { dpi: 300, bleedIn: 0.125, cmykPdf: false };
const mark: ImageLayer = {
  id: "logo", name: "Logo", kind: "image", enabled: true, anchor: "left", x: 32, y: 56, w: 36, asset: "art",
  style: { fill: "none", layer: "white" },
};
function design(layer: ImageLayer, alpha = 255) {
  const png = new PNG({ width: 1, height: 1 });
  png.data.set([24, 88, 240, alpha]);
  const bytes = new Uint8Array(PNG.sync.write(png));
  return {
    drawLayers: [layer], family: "poppins" as const, guides: starterMaster().guides, texture: null, mask: null,
    planAssets: () => ({ custom: { [layer.asset]: { aspect: 1 } } }),
    liveImages: { [layer.asset]: { name: "mark.png", previewUrl: "", aspect: 1, image: { kind: "png" as const, bytes } } },
  };
}

it("ignores names, storage IDs and disabled art, but notices changed opacity, position and output plates", async () => {
  const baseline = await printSignature(design(mark), settings, false);
  const renamed = design({ ...mark, id: "renamed", name: "New name", asset: "moved" });
  renamed.drawLayers.push({ ...mark, enabled: false });
  expect(await printSignature(renamed, settings, false)).toEqual(baseline);
  expect(await printSignature(design(mark, 80), settings, false)).not.toEqual(baseline);
  expect(await printSignature(design({ ...mark, x: 31 }), settings, false)).not.toEqual(baseline);
  expect(await printSignature(design(mark), settings, true)).not.toEqual(baseline);
});

it("uses the supplied frozen output without replanning against the live asset or font registry", async () => {
  const input = design(mark);
  const output = await planOutput(settings, input.planAssets(), input.family, input.drawLayers);
  const expected = await printSignature(input, settings, false);
  const planAssets = () => { throw new Error("live assets must not be replanned"); };
  expect(await printSignature({ ...input, planAssets, output }, settings, false)).toEqual(expected);
});

it("does not silently discard or accept an invalid approval on open", () => {
  const label = { formatVersion: 3, masterId: "starter", enabledVariants: [], values: {} };
  const approval = { artwork: "a".repeat(64), approvedAt: 1712123400000, dpi: 300, bleedIn: 0.125, cmyk: false, pair: false };
  for (const invalid of [{ artwork: "untested" }, { dpi: -1 }, { pair: "false" }, { approvedAt: NaN }]) {
    expect(() => parseLabel({ ...label, approval: { ...approval, ...invalid } })).toThrow(/approval/i);
  }
});
