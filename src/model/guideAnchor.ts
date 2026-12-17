// Guide lines and layer edges are independent: legacy strings name both,
// while an object can attach any edge to a built-in or custom guide.
import { bindingOf, type Layer } from "./layers";
import type { LayerPatch } from "./editRecords";
import type { Box } from "./place";
import { anchorFraction, type Anchor } from "./position";
import { PT_STEP, roundToStep } from "../numeric";

/** Custom guide position in model coordinates, without the preview bleed shift. */
export type CustomLine = { id: number; point: number };
type VerticalEdge = "top" | "middle" | "bottom";
export type GuideTarget =
  | { axis: "x"; line: Anchor | CustomLine; edge: Anchor }
  | { axis: "y"; line: VerticalEdge | CustomLine; edge: VerticalEdge };

export function layerTarget(layer: Layer, axis: "x" | "y"): GuideTarget | undefined {
  if (axis === "x") {
    const guide = layer.guideX;
    if (!guide || guide === "none") return undefined;
    return typeof guide === "string"
      ? { axis, line: guide, edge: guide }
      : { axis, ...guide };
  }
  const guide = layer.guideY;
  if (!guide || guide === "none") return undefined;
  return typeof guide === "string"
    ? { axis, line: guide, edge: guide }
    : { axis, ...guide };
}

/** The attachment a stored guideX / guideY value names, in either its
 *  legacy string or its object form; undefined for none. */
export function guideValueTarget(path: "guideX" | "guideY", value: unknown): GuideTarget | undefined {
  return layerTarget({ [path]: value } as unknown as Layer, path === "guideX" ? "x" : "y");
}

/** Attach with no offset. A caller switching from a same-axis layer binding
 *  must also clear that binding; an opposite-axis binding stays untouched. */
export function anchorPatch(target: GuideTarget): LayerPatch {
  if (target.axis === "x") {
    return { guideX: { line: target.line, edge: target.edge }, x: 0, anchor: target.edge };
  }
  return {
    guideY: { line: target.line, edge: target.edge }, y: 0,
    vAnchor: target.edge === "bottom" ? "bottom" : "top",
  };
}

/** Release one axis at its measured position, preserving the other axis. */
export function detachPatch(layer: Layer, axis: "x" | "y", box: Box): LayerPatch {
  const binding = bindingOf(layer);
  const boundAxis = binding && (binding.side === "left" || binding.side === "right" ? "x" : "y");
  const clearBinding = boundAxis === axis ? { binding: null } : {};
  return axis === "x"
    ? {
      ...clearBinding, guideX: "none", anchor: layer.anchor,
      x: roundToStep(box.x + anchorFraction(layer.anchor) * box.w, PT_STEP),
    }
    : { ...clearBinding, guideY: "none", vAnchor: "top", y: roundToStep(box.y, PT_STEP) };
}
