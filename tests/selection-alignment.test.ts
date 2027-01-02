import { afterEach, expect, it } from "vitest";
import { ART, BLEED_SHIFT, SHIPPED_BLEED_IN, setBleed } from "../src/layout";
import { selectionAlignment, type SelectionAlignment } from "../src/model/selectionAlignment";
import { placeLayers } from "../src/model/place";
import { deepMerge } from "../src/model/merge";
import type { ImageLayer, Layer } from "../src/model/layers";

const image = (id: string, extra: Partial<ImageLayer> = {}): ImageLayer => ({
  id, name: id, kind: "image", enabled: true, asset: "test", x: 50, y: 60, w: 20, h: 30,
  anchor: "left", vAnchor: "top", guideX: "none", guideY: "none",
  style: { fill: "#ffffff", layer: "metallic" }, ...extra,
});
const boxes = (layers: Layer[]) => placeLayers(layers, layer => ({ w: (layer as ImageLayer).w, h: (layer as ImageLayer).h! }));
function align(layers: Layer[], selected: string[], action: SelectionAlignment, target: "selection" | "label" = "selection") {
  const entries = new Map(selectionAlignment(layers, boxes(layers), selected, action, target));
  const next = layers.map(layer => deepMerge(layer, entries.get(layer.id) ?? {}));
  return { entries, next, placed: boxes(next) };
}
afterEach(() => setBleed(SHIPPED_BLEED_IN));

it.each(["left", "center", "right", "top", "middle", "bottom"] as const)("aligns measured %s extents while preserving anchors and guides", action => {
  const a = image("a", { anchor: "right", vAnchor: "bottom", x: 110, y: 120,
    guideX: { line: { id: 1, point: 25 }, edge: "right" }, guideY: { line: { id: 2, point: 35 }, edge: "bottom" } });
  const b = image("b", { x: 220, y: 180, w: 60, h: 50, anchor: "center", guideY: { line: "middle", edge: "middle" } });
  const { next, placed } = align([a, b], ["a", "b"], action);
  const horizontal = ["left", "center", "right"].includes(action);
  const axis = horizontal ? "x" : "y";
  const size = horizontal ? "w" : "h";
  const fraction = ["center", "middle"].includes(action) ? 0.5 : ["right", "bottom"].includes(action) ? 1 : 0;
  const p = placed.get("a")!, q = placed.get("b")!;
  expect(p[axis] + p[size] * fraction).toBeCloseTo(q[axis] + q[size] * fraction, 2);
  expect(next[0]).toMatchObject({ anchor: a.anchor, vAnchor: a.vAnchor, guideX: a.guideX, guideY: a.guideY });
  expect(p[horizontal ? "y" : "x"]).toBe(boxes([a, b]).get("a")![horizontal ? "y" : "x"]);
});

it.each([0, 0.25, 0.5])("lands on trim, not bleed or paper, at %s inch bleed", bleed => {
  setBleed(bleed);
  const { placed } = align([image("a")], ["a"], "right", "label");
  const box = placed.get("a")!;
  expect(box.x + box.w + BLEED_SHIFT).toBeCloseTo(ART.x + ART.w, 2);
  const bottom = align([image("a")], ["a"], "bottom", "label").placed.get("a")!;
  expect(bottom.y + bottom.h + BLEED_SHIFT).toBeCloseTo(ART.y + ART.h, 2);
});

it.each(["left", "right", "top", "bottom"] as const)("compensates for different movements of a %s-bound target and dependent", side => {
  const a = image("a");
  const b = image("b", { binding: { to: "a", side, gap: 13 }, w: 40, h: 15 });
  const action = side === "left" || side === "right" ? "right" : "bottom";
  const { next, placed } = align([b, a], ["a", "b"], action, "label");
  const p = placed.get("a")!, q = placed.get("b")!;
  expect(action === "right" ? p.x + p.w : p.y + p.h).toBeCloseTo(action === "right" ? q.x + q.w : q.y + q.h, 2);
  expect((next[0] as ImageLayer).binding).toMatchObject({ to: "a", side });
});

it("accounts for an unselected binding chain and legacy below coordinates", () => {
  const layers = [image("a"), image("bridge", { binding: { to: "a", side: "bottom", gap: 8 } }),
    image("c", { y: { below: "bridge", gap: 7 }, h: 17 })];
  const { entries, next, placed } = align(layers, ["a", "c"], "top", "label");
  expect(entries.has("bridge")).toBe(false);
  expect(placed.get("a")!.y).toBeCloseTo(placed.get("c")!.y, 2);
  expect(next[2].y).toMatchObject({ below: "bridge" });
});

it("uses locked members as references, excludes page art, and never directly patches locked layers", () => {
  const layers = [image("a"), image("locked", { x: 250, locked: true }), image("page", { role: "background", x: -900, w: 1000 })];
  const { entries, placed } = align(layers, layers.map(layer => layer.id), "right");
  expect([...entries.keys()]).toEqual(["a"]);
  expect(placed.get("a")!.x + placed.get("a")!.w).toBe(270);
  expect(placed.get("locked")!.x).toBe(250);
});

it("leaves locked dependents following a target without writing their binding", () => {
  const layers = [image("a"), image("locked", { locked: true, binding: { to: "a", side: "bottom", gap: 8 } })];
  const { entries, placed } = align(layers, ["a", "locked"], "top", "label");
  expect(entries.has("locked")).toBe(false);
  expect(placed.get("locked")!.y).toBeCloseTo(placed.get("a")!.y + 38, 2);
});

it("does not create patches for already aligned or wholly locked selections", () => {
  const layers = [image("a"), image("b")];
  expect(selectionAlignment(layers, boxes(layers), ["a", "b"], "left", "selection")).toEqual([]);
  const locked = layers.map(layer => ({ ...layer, locked: true }));
  expect(selectionAlignment(locked, boxes(locked), ["a", "b"], "bottom", "label")).toEqual([]);
});
