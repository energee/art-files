import { ART, BLEED_SHIFT } from "../layout";
import { selectionBounds } from "../hittestLayers";
import { moveBy } from "./editGestures";
import type { LayerPatch } from "./editRecords";
import { bindingOf, type Layer } from "./layers";
import type { Box } from "./place";
import { isPage } from "./multiEdit";

export type SelectionAlignment = "left" | "center" | "right" | "top" | "middle" | "bottom";
export type AlignmentTarget = "selection" | "label";

/** Real layout boxes, before the output boundary adds BLEED_SHIFT. Page art
 * is not independently positioned, and locked layers are reference-only. */
export function alignmentLayers(layers: readonly Layer[], boxes: ReadonlyMap<string, Box>, selected: readonly string[]) {
  const ids = new Set(selected);
  return layers.filter(layer => ids.has(layer.id) && boxes.has(layer.id) && !isPage(layer));
}

/** Align each layer's measured extent, not its stored anchor. All patches go
 * through one patchMany transaction. Bindings and guide anchors stay intact,
 * including when the target moves by a DIFFERENT amount or is carried through
 * an unselected binding chain. Locked dependents still follow their targets,
 * just as they do when those targets are dragged. */
export function selectionAlignment(
  layers: readonly Layer[], boxes: ReadonlyMap<string, Box>, selected: readonly string[],
  alignment: SelectionAlignment, target: AlignmentTarget,
): [string, LayerPatch][] {
  const members = alignmentLayers(layers, boxes, selected);
  const frame = target === "selection" ? selectionBounds(members.map(layer => boxes.get(layer.id)!))
    : { x: ART.x - BLEED_SHIFT, y: ART.y - BLEED_SHIFT, w: ART.w, h: ART.h };
  if (!frame || (target === "selection" && members.length < 2)) return [];
  const horizontal = alignment === "left" || alignment === "center" || alignment === "right";
  const axis = horizontal ? "x" : "y";
  const size = horizontal ? "w" : "h";
  const fraction = alignment === "center" || alignment === "middle" ? 0.5
    : alignment === "right" || alignment === "bottom" ? 1 : 0;
  const at = frame[axis] + frame[size] * fraction;
  const desired = new Map<string, number>();
  for (const layer of members) {
    if (layer.locked) continue;
    const box = boxes.get(layer.id)!;
    desired.set(layer.id, at - box[axis] - box[size] * fraction);
  }
  const byId = new Map(layers.map(layer => [layer.id, layer]));
  const inherited = new Map<string, number>();
  function targetMovement(layer: Layer): number {
    const binding = bindingOf(layer);
    if (!binding) return 0;
    const boundX = binding.side === "left" || binding.side === "right";
    return boundX === horizontal ? movement(binding.to) : 0;
  }
  function movement(id: string): number {
    const own = desired.get(id) ?? inherited.get(id);
    if (own !== undefined) return own;
    const layer = byId.get(id);
    const delta = layer ? targetMovement(layer) : 0;
    inherited.set(id, delta);
    return delta;
  }
  const entries: [string, LayerPatch][] = [];
  for (const layer of members) {
    const delta = desired.get(layer.id);
    if (delta === undefined) continue;
    const local = delta - targetMovement(layer);
    const patch = moveBy(layer, horizontal ? local : 0, horizontal ? 0 : local);
    if (Object.keys(patch).length) entries.push([layer.id, patch]);
  }
  return entries;
}
