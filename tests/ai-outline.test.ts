import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { dilate } from "../src/ai/expand";
import { outlineItems } from "../src/ai/outline";
import { openFont } from "../src/fontkit";
import { glyphPaths } from "../src/pdf/outline";
import type { PlacedBarcode, PlacedPaths, PlacedText } from "../src/plan";
import type { PlacedLayer } from "../src/planLayers";
import { assets } from "./fixtures";

const barlow = openFont(readFileSync(new URL("../src/assets/fonts/BarlowCondensed-Bold.ttf", import.meta.url)));
const regular = openFont(assets.fonts.regular);
const font = (face: string, family?: string) => face === "bold" && family === "barlow-condensed" ? barlow : regular;
const run: PlacedText = {
  kind: "text", id: "title", text: "office", x: 44, y: 160, w: 0, size: 28, face: "bold",
  fontFamily: "barlow-condensed", tracking: 0, fill: "#000000", layer: "metallic", stroke: null, rotated: false,
};
const stroke = { fill: "#ffffff", layer: "white", w: 1.8 } as const;
const pathsOf = (item: PlacedLayer) => {
  if (item.kind !== "paths") throw new Error(`Expected paths, got ${item.kind}`);
  expect(item.stroke).toBeNull();
  return item.paths;
};

// All serialized M/C coordinates, including control points, as in glyphPaths.bbox.
function bounds(paths: readonly string[]) {
  const points = paths.flatMap((d) => d.split(/[MCZ\s]+/).filter(Boolean).map(Number));
  const x = points.filter((_, i) => i % 2 === 0), y = points.filter((_, i) => i % 2 !== 0);
  return { minX: Math.min(...x), minY: Math.min(...y), maxX: Math.max(...x), maxY: Math.max(...y) };
}

it.each([false, true])("preserves the shaped glyphs, counters and tracking (rotated=%s)", async (rotated) => {
  for (const tracking of [0, 1.25]) {
    const [fill] = await outlineItems([{ ...run, tracking, rotated }], font, dilate);
    const paths = pathsOf(fill);
    expect(paths).toHaveLength(tracking ? 6 : 4);
    expect(paths[0].match(/Z/g)).toHaveLength(2); // o and its counter stay together
    expect(fill).toMatchObject({ id: run.id, x: 0, y: 0, layer: run.layer, fill: run.fill });
    expect(bounds(paths)).toEqual(glyphPaths(barlow, run.text, run.size, rotated, run.x, run.y, tracking).bbox);
  }
});

it("outlines keylines under each fill, retaining local offsets, page art and independent masks", async () => {
  const page = { kind: "page", id: "texture", role: "background", asset: "tex", x: -2, y: 0, w: 620, h: 410 } as const;
  const mask = { kind: "image", id: "mask", asset: "alpha", x: 8, y: 9, w: 20, h: 30, printMask: { effect: "white", invert: true } } as const;
  const logo: PlacedPaths = { kind: "paths", id: "logo", x: 70, y: 20, paths: ["M0 0L10 0L10 10Z", "M8 0L15 0L15 10Z"], fill: run.fill, layer: run.layer, stroke };
  const out = await outlineItems([page, { ...run, stroke }, mask, logo], font, dilate);
  expect(out.map((p) => p.kind)).toEqual(["page", "paths", "paths", "image", "paths", "paths"]);
  expect(out[0]).toBe(page);
  expect(out[3]).toBe(mask);
  for (const i of [1, 4]) {
    const fill = out[i + 1];
    expect(out[i]).toMatchObject({ id: fill.id, fill: stroke.fill, layer: stroke.layer, stroke: null });
    expect(pathsOf(out[i])).toEqual(await dilate(pathsOf(fill), stroke.w));
  }
  expect(out[4]).toMatchObject({ x: logo.x, y: logo.y });
  expect(out[5]).toEqual({ ...logo, stroke: null });
});

it.each([false, true])("keeps barcode bars and digit glyphs selectable above a shared halo (rotated=%s)", async (rotated) => {
  const barcode: PlacedBarcode = {
    kind: "barcode", id: "upc", rotated, fill: run.fill, fillLayer: run.layer, stroke: stroke.fill, strokeLayer: stroke.layer,
    S: 1, textSize: 12, digits: [{ text: "08", x: 60, y: 80, w: 16 }], footprint: [],
    geo: { mod: 1, bottom: 60, bars: [{ x: 45, yTop: 20, w: 1, h: 40 }, { x: 47, yTop: 20, w: 2, h: 40 }], digits: [] },
  };
  const [halo, fill] = await outlineItems([barcode], font, dilate);
  const paths = pathsOf(fill);
  expect(paths).toHaveLength(4);
  expect(bounds(paths.slice(2))).toEqual(glyphPaths(regular, "08", 12, rotated, rotated ? 60 : 52, 80).bbox);
  expect(halo).toMatchObject({ fill: stroke.fill, layer: stroke.layer });
  expect(pathsOf(halo)).toEqual(await dilate(paths, barcode.S));
  expect(await outlineItems([{ ...barcode, S: 0 }], font, dilate)).toEqual([fill]);
  expect(await outlineItems([{ ...barcode, stroke: "none" }], font, dilate)).toEqual([fill]);
});

it("rejects missing glyphs with layer and codepoint instead of drawing .notdef", async () => {
  await expect(outlineItems([{ ...run, text: "x\u{10ffff}" }], font, dilate)).rejects.toThrow(/title.*U\+10FFFF/);
});
