// model-guide-anchor.test.ts — guide attachments in the model: independent
// lines and edges (built-in and custom), anchoring and detaching patches,
// overrides, promotion into masters and variants, and file validation.
import { describe, expect, it } from "vitest";
import { anchorPatch, attachInPlacePatch, detachPatch, layerTarget, type GuideTarget } from "../src/model/guideAnchor";
import {
  applyPromotions, bindingPatch, clearLabelOverride, clearOverride, labelOverriddenPaths,
  masterChanges, moveBy, overriddenPaths, patchLayer, patchLayerIn, patchLayers,
  resizeBy, setLabelOverride, unbindPatch,
} from "../src/model/edit";
import { packLabel, packMaster, parseLabel, unpackLabel, unpackMaster } from "../src/model/files";
import { parseMaster, type ImageLayer, type LabelFile, type Master } from "../src/model/layers";
import { deepMerge } from "../src/model/merge";
import { placeLayers } from "../src/model/place";
import { applyDiff, resolveLayers } from "../src/model/resolveLayers";
import { sharedPatch } from "../src/model/multiEdit";

const guides = { left: 30, center: 200, right: 370, top: 20, bottom: 280 };
const image = (patch: Partial<ImageLayer> = {}): ImageLayer => ({
  id: "art", name: "Art", kind: "image", enabled: true,
  x: 5, y: -3, anchor: "left", asset: "", w: 80, h: 40,
  style: { fill: "#000000", layer: "metallic" }, ...patch,
});
const master = (layer = image()): Master => ({
  formatVersion: 3, id: "template", name: "Template",
  physical: { labelWidthIn: 6, labelHeightIn: 4, bleedIn: 0.1, canDiameterIn: 2.6 },
  guides: { left: 30, center: "auto", right: 30, top: 20, bottom: 20 },
  layers: [layer], variants: [{ id: "alternate", name: "Alternate", layers: {} }],
});
const label = (): LabelFile => ({ formatVersion: 3, masterId: "template", enabledVariants: [], values: {} });
const boxOf = (layer: ImageLayer) => placeLayers([layer], () => ({ w: layer.w, h: layer.h! }), guides).get(layer.id)!;
const resolvedImage = (m: Master, l: LabelFile): ImageLayer =>
  resolveLayers(m, l.enabledVariants, l.values, l.overrides).layers[0] as ImageLayer;

const horizontal = ["left", "center", "right"] as const;
const vertical = ["top", "middle", "bottom"] as const;

describe("independent guide lines and edges", () => {
  it.each(horizontal)("attaches every horizontal edge to the %s guide", (line) => {
    horizontal.forEach((edge, index) => {
      const layer = image({ guideX: { line, edge }, anchor: "right" });
      expect(boxOf(layer).x).toBe(guides[line] + 5 - index * 40);
      expect(boxOf({ ...layer, w: 120 }).x).toBe(guides[line] + 5 - index * 60);
    });
  });

  it.each(vertical)("attaches every vertical edge to the %s guide", (line) => {
    const origin = line === "middle" ? 150 : guides[line];
    vertical.forEach((edge, index) => {
      const layer = image({ guideY: { line, edge }, vAnchor: "bottom" });
      expect(boxOf(layer).y).toBe(origin - 3 - index * 20);
      expect(boxOf({ ...layer, h: 80 }).y).toBe(origin - 3 - index * 40);
    });
  });

  it("places every edge on a custom model-coordinate line, including negative points", () => {
    horizontal.forEach((edge, index) => {
      const layer = image({ guideX: { line: { id: 1, point: -12 }, edge } });
      expect(boxOf(layer).x).toBe(-7 - index * 40);
    });
    vertical.forEach((edge, index) => {
      const layer = image({ guideY: { line: { id: 2, point: 123 }, edge } });
      expect(boxOf(layer).y).toBe(120 - index * 20);
    });
  });

  it("keeps every legacy string's matching-edge semantics despite a different raw anchor", () => {
    for (const line of horizontal) {
      const old = image({ guideX: line, anchor: line === "right" ? "left" : "right" });
      expect(layerTarget(old, "x")).toEqual({ axis: "x", line, edge: line });
      expect(boxOf(old)).toEqual(boxOf(image({ ...old, guideX: { line, edge: line } })));
    }
    for (const line of vertical) {
      const old = image({ guideY: line, vAnchor: line === "bottom" ? "top" : "bottom" });
      expect(layerTarget(old, "y")).toEqual({ axis: "y", line, edge: line });
      expect(boxOf(old)).toEqual(boxOf(image({ ...old, guideY: { line, edge: line } })));
    }
    expect(layerTarget(image(), "x")).toBeUndefined();
    expect(layerTarget(image({ guideY: "none" }), "y")).toBeUndefined();
  });

  it("follows moved margins only for built-in lines", () => {
    const layer = image({ guideX: { line: "right", edge: "left" }, guideY: { line: { id: 1, point: 70 }, edge: "middle" } });
    const placed = placeLayers([layer], () => ({ w: 80, h: 40 }), { ...guides, right: 400, top: 40, bottom: 300 }).get("art")!;
    expect(placed).toEqual({ x: 405, y: 47, w: 80, h: 40 });
  });
});

describe("guide persistence and atomic edits", () => {
  const target: GuideTarget = { axis: "x", line: { id: 7, point: 144.25 }, edge: "right" };

  it("round-trips custom attachments and offsets through label and master archives", () => {
    const m = master();
    const changed = setLabelOverride(label(), "art", {
      ...anchorPatch(target), x: -4,
      guideY: { line: { id: 8, point: 90.5 }, edge: "middle" }, y: 3,
    });
    const back = unpackLabel(packLabel(changed, {})).label!;
    expect(back.overrides).toEqual(changed.overrides);
    const shown = resolvedImage(m, back);
    expect(boxOf(shown)).toEqual({ x: 60.25, y: 73.5, w: 80, h: 40 });
    const promoted = applyPromotions(m, back, masterChanges(m, m, back));
    expect(promoted.label.overrides).toBeUndefined();
    const saved = unpackMaster(packMaster(promoted.master, {})).master;
    expect(boxOf(saved.layers[0] as ImageLayer)).toEqual(boxOf(shown));
    expect(saved.layers[0].guideX).toEqual({ line: { id: 7, point: 144.25 }, edge: "right" });
  });

  it.each([undefined, "alternate"])("promotes each guide as one row into %s", (version) => {
    const m = master(image({ guideX: { line: { id: 1, point: 90 }, edge: "left" } }));
    const own = setLabelOverride({ ...label(), enabledVariants: version ? [version] : [] }, "art", {
      guideX: { line: "center", edge: "right" },
    });
    const rows = masterChanges(m, m, own, version);
    expect(rows.map((row) => row.path)).toEqual(["guideX"]);
    const promoted = applyPromotions(m, own, rows, version);
    expect(promoted.label.overrides).toBeUndefined();
    expect(resolvedImage(promoted.master, promoted.label).guideX).toEqual({ line: "center", edge: "right" });
    const back = unpackMaster(packMaster(promoted.master, {})).master;
    expect(resolvedImage(back, promoted.label).guideX).toEqual({ line: "center", edge: "right" });
  });

  it("replaces guide records rather than merging leftover custom identities", () => {
    const custom = { line: { id: 1, point: 50 }, edge: "left" } as const;
    const replacement = { line: "right", edge: "center" } as const;
    const m = master(image({ guideX: custom }));
    const own = setLabelOverride(setLabelOverride(label(), "art", { guideX: custom }), "art", { guideX: replacement });
    expect(own.overrides?.art.guideX).toEqual(replacement);
    expect(resolvedImage(m, own).guideX).toEqual(replacement);
    expect(patchLayer(m, "art", { guideX: replacement }).layers[0].guideX).toEqual(replacement);
    expect(deepMerge({ guideX: custom }, { guideX: { edge: "right" } } as never).guideX).toEqual({ edge: "right" });
  });

  it("resets complete guide values and exposes no nested reset paths", () => {
    const m = master();
    const changed = patchLayerIn(m, "alternate", "art", anchorPatch(target));
    expect([...overriddenPaths(changed, "alternate", "art")].sort()).toEqual(["anchor", "guideX", "x"]);
    expect(clearOverride(changed, "alternate", "art", "guideX.line.point").variants[0].layers.art).not.toHaveProperty("guideX");
    const own = setLabelOverride(label(), "art", { guideX: { line: { id: 7, point: 144.25 }, edge: "right" } });
    expect([...labelOverriddenPaths(own, "art")]).toEqual(["guideX"]);
    expect(clearLabelOverride(own, "art", "guideX.edge").overrides).toBeUndefined();
    expect(clearLabelOverride(own, "art", "guideX.__proto__.point").overrides).toEqual(own.overrides);
  });

  it("drops a guide override atomically when it returns to its inherited value", () => {
    const base = { line: { id: 1, point: 100 }, edge: "left" } as const;
    const doc = { master: master(image({ guideX: base })), label: label() };
    const changed = patchLayers(doc, [["art", { guideX: { line: "center", edge: "right" } }]]);
    const restored = patchLayers(changed, [["art", { guideX: base }]]);
    expect(restored.label.overrides).toBeUndefined();
    expect(resolvedImage(restored.master, restored.label).guideX).toEqual(base);
  });

  // The picker writes the object form; a legacy string names the same line
  // and edge, so re-picking the guide a layer already has is no change.
  it("drops a picked guide that names the inherited legacy guide", () => {
    const doc = { master: master(image({ guideX: "left", x: 0 })), label: label() };
    const picked = patchLayers(doc, [["art", anchorPatch({ axis: "x", line: "left", edge: "left" })]]);
    expect(picked.label.overrides).toBeUndefined();
  });

  it("preserves a promoted guide clear in a variant rather than inheriting the master", () => {
    const m = master(image({ guideX: { line: "center", edge: "left" } }));
    const own = setLabelOverride({ ...label(), enabledVariants: ["alternate"] }, "art", { guideX: undefined });
    const promoted = applyPromotions(m, own, masterChanges(m, m, own, "alternate"), "alternate");
    const back = unpackMaster(packMaster(promoted.master, {})).master;
    expect(resolvedImage(back, promoted.label)).not.toHaveProperty("guideX");
    expect(back.layers[0].guideX).toEqual({ line: "center", edge: "left" });
  });
});

describe("guide validation", () => {
  const invalid = [
    {}, [], { line: "left" }, { edge: "left" }, { line: "none", edge: "left" },
    { line: "top", edge: "left" }, { line: "left", edge: "top" },
    { line: { id: 0, point: 10 }, edge: "left" },
    { line: { id: -1, point: 10 }, edge: "left" },
    { line: { id: 1.5, point: 10 }, edge: "left" },
    { line: { id: "1", point: 10 }, edge: "left" },
    { line: { id: Infinity, point: 10 }, edge: "left" },
    { line: { id: NaN, point: 10 }, edge: "left" },
    { line: { id: 1 }, edge: "left" },
    { line: { id: 1, point: "10" }, edge: "left" },
    { line: { id: 1, point: NaN }, edge: "left" },
    { line: { id: 1, point: Infinity }, edge: "left" },
    { line: { id: 1, point: null }, edge: "left" },
  ];

  it.each(invalid.map((value) => ({ value })))("rejects invalid horizontal attachments at every parsing boundary: $value", ({ value }) => {
    const m = master(image({ guideX: value as never }));
    expect(() => parseMaster(m)).toThrow(/guideX/);
    expect(() => parseLabel({ ...label(), overrides: { art: { guideX: value } } })).toThrow(/guideX/);
    const variant = master(image({ guideX: { line: { id: 1, point: 30 }, edge: "left" } }));
    variant.variants[0].layers.art = { guideX: value as never };
    expect(() => parseMaster(variant)).toThrow(/guideX/);
  });

  it.each([
    { line: "left", edge: "top" }, { line: "top", edge: "center" },
    { line: { id: 1, point: -Infinity }, edge: "middle" },
  ])("rejects cross-axis and invalid vertical values: %j", (guideY) => {
    expect(() => parseMaster(master(image({ guideY: guideY as never })))).toThrow(/guideY/);
    expect(() => parseLabel({ ...label(), overrides: { art: { guideY } } })).toThrow(/guideY/);
  });

  it.each([NaN, Infinity, -Infinity])("rejects non-finite guide offsets: %s", (offset) => {
    expect(() => parseMaster(master(image({ guideX: "left", x: offset })))).toThrow(/x/);
    expect(() => parseMaster(master(image({ guideY: "top", y: offset })))).toThrow(/y/);
    expect(() => parseLabel({ ...label(), overrides: { art: { guideX: "left", x: offset } } })).toThrow(/x/);
    expect(() => parseLabel({ ...label(), overrides: { art: { guideY: "top", y: offset } } })).toThrow(/y/);
  });
});

describe("guide gestures and binding coexistence", () => {
  it("resizes against the chosen edge, not the line or raw anchor", () => {
    const layer = image({ guideX: { line: "right", edge: "center" }, guideY: { line: { id: 2, point: 200 }, edge: "middle" } });
    const before = boxOf(layer);
    const patch = resizeBy(layer, before, { hx: -1, hy: -1 }, 20, 10, false);
    const after = boxOf(applyDiff(layer, patch) as ImageLayer);
    expect(after).toEqual({ x: before.x + 20, y: before.y + 10, w: 60, h: 30 });
    expect(after.x + after.w).toBe(before.x + before.w);
    expect(after.y + after.h).toBe(before.y + before.h);
  });

  it("drags offsets without rewriting either custom attachment", () => {
    const layer = image({ guideX: { line: { id: 1, point: 200 }, edge: "right" }, guideY: { line: { id: 2, point: 100 }, edge: "middle" } });
    const before = boxOf(layer);
    const patch = moveBy(layer, 12, -8);
    expect(patch).toEqual({ x: 17, y: -11 });
    const after = boxOf(applyDiff(layer, patch) as ImageLayer);
    expect(after).toEqual({ ...before, x: before.x + 12, y: before.y - 8 });
  });

  it.each(["x", "y"] as const)("detaches a custom %s guide without moving either axis", (axis) => {
    const layer = image({ anchor: "center", guideX: { line: { id: 1, point: 200 }, edge: "right" }, guideY: { line: { id: 2, point: 100 }, edge: "middle" } });
    const before = boxOf(layer);
    const next = applyDiff(layer, detachPatch(layer, axis, before)) as ImageLayer;
    expect(boxOf(next)).toEqual(before);
    expect(next.anchor).toBe(layer.anchor);
    expect(layerTarget(next, axis)).toBeUndefined();
    expect(layerTarget(next, axis === "x" ? "y" : "x")).toEqual(layerTarget(layer, axis === "x" ? "y" : "x"));
  });

  it("binds and unbinds one axis without disturbing a custom guide on the free axis", () => {
    const free = image({ guideY: { line: { id: 2, point: 100 }, edge: "middle" } });
    const target = image({ id: "target", x: 50, y: 20 });
    const bound = applyDiff(free, bindingPatch(free, target.id, "right", boxOf(free))) as ImageLayer;
    const placed = placeLayers([bound, target], () => ({ w: 80, h: 40 }), guides).get("art")!;
    // Contained art still uses the raw horizontal anchor inside its envelope.
    const centered = { ...bound, anchor: "center" as const };
    const detached = applyDiff(centered, unbindPatch(centered, placed)) as ImageLayer;
    expect(boxOf(detached)).toEqual(placed);
    expect(detached.anchor).toBe("center");
    expect(detached.guideY).toEqual(free.guideY);
    const releasedGuide = applyDiff(bound, detachPatch(bound, "y", placed));
    expect(releasedGuide.binding).toEqual(bound.binding);
  });

  it("shares full attachments only with peers whose axis is free", () => {
    const primary = image();
    const free = image({ id: "free" });
    const bound = image({ id: "bound", binding: { to: "free", side: "right", gap: 0 } });
    const target: GuideTarget = { axis: "x", line: { id: 1, point: 90 }, edge: "center" };
    expect(sharedPatch(primary, [{ layer: free }, { layer: bound }], anchorPatch(target)))
      .toEqual([["art", anchorPatch(target)], ["free", anchorPatch(target)]]);
  });
});

describe("attaching in place", () => {
  it.each([
    [{ axis: "x", line: "center", edge: "right" }],
    [{ axis: "x", line: { id: 4, point: 123.4 }, edge: "left" }],
    [{ axis: "y", line: "middle", edge: "bottom" }],
    [{ axis: "y", line: "top", edge: "top" }],
  ] as [GuideTarget][])("keeps the box where it was when attaching to %o", (target) => {
    const layer = image({ x: 57, y: 33, guideX: "left", anchor: "left" });
    const before = boxOf(layer);
    const moved = { ...layer, ...attachInPlacePatch(layer, target, before, guides) } as ImageLayer;
    expect(layerTarget(moved, target.axis)).toEqual(target);
    expect(boxOf(moved).x).toBeCloseTo(before.x, 2);
    expect(boxOf(moved).y).toBeCloseTo(before.y, 2);
  });
});
