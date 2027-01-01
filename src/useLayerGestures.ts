// useLayerGestures.ts — moving and resizing layers on the label: the drag and
// resize handlers PreviewCompare calls, the arrow-key nudge (useEditorKeys.ts
// listens for the keys), and what a drag, a resize or a ruler guide snaps to. Each
// drag or resize is one undo step, which Escape takes back. The patch math is
// model/editGestures.ts.
import { useRef } from "react";
import { SNAP_PT } from "@/components/PreviewCompare";
import type { SnapLines, SnapMark } from "@/components/previewOverlay";
import type { Coalesce } from "@/history";
import { BLEED_SHIFT, PAGE } from "@/layout";
import { moveBy, nearestLine, resizeBy, snapDelta, type ResizeHandle, type SnapTarget } from "@/model/edit";
import type { Layer } from "@/model/layers";
import type { DeepPartial } from "@/model/merge";
import type { Box } from "@/model/place";
import type { GuideLines } from "@/model/position";
import type { GuideAxis } from "@/rulers";
import { gestureIds } from "@/selection";
import type { useGuideAnchors } from "@/useGuideAnchors";

/** The indicator segment for a snap: the line it landed on, spanning from
 *  the moving box to the far end of everything that offered that line —
 *  Photoshop's smart guide, which shows WHAT you lined up with, not just
 *  where. Null when the axis did not snap. */
const snapMark = (
  marks: readonly SnapTarget[], at: number | null, min: number, max: number,
): SnapMark | null => {
  if (at === null) return null;
  let from = min;
  let to = max;
  // A page guide and a layer edge can sit on the same coordinate; the
  // indicator reads blue only when NOTHING but a guide offered the line.
  let guide = true;
  for (const m of marks) {
    if (m.at !== at) continue;
    from = Math.min(from, m.min);
    to = Math.max(to, m.max);
    guide &&= !!m.guide;
  }
  return { at, from, to, guide };
};

export function useLayerGestures({
  selected, drawLayers, drawBoxes, guides, anchors, patchMany, ownsStep, undo,
}: {
  selected: readonly string[];
  drawLayers: Layer[];
  /** Each drawn layer's box, in page space. Undefined until the label's
   *  assets have loaded: no drag or resize starts then. */
  drawBoxes: Map<string, Box> | undefined;
  /** The master's guides, in the coordinates layer.x uses. */
  guides: GuideLines;
  /** `manual`: the custom guides, in page space. `attached`: the layers
   *  anchored to each. */
  anchors: Pick<ReturnType<typeof useGuideAnchors>, "manual" | "attached">;
  /** Patches the layers as one edit. `coalesce` is the drag or resize's
   *  history key, or whether an arrow key is repeating (history.ts). */
  patchMany: (entries: [string, DeepPartial<Layer>][], coalesce: Coalesce) => void;
  /** Whether the latest undo step is still `key`'s (history.ts). */
  ownsStep: (key: string) => boolean;
  /** Undoes one step and marks the document dirty. */
  undo: () => void;
}) {
  /** The in-flight canvas drag or resize; null until its first move. `key` is
   *  its history session, fresh per gesture: the moves fold into one undo step,
   *  and anything else reaching history mid-gesture (a late image decode, ⌘Z)
   *  closes that step, so the next move opens another. `written` holds each
   *  layer's start value for every key a move has written. A move patches the
   *  LIVE doc, never a copy from the gesture's start, so a change landing
   *  mid-gesture survives (#689); restating `written` under each patch returns
   *  an axis whose delta is back at 0 to where the gesture began (#164). */
  const gestureBase = useRef<{ key: string; written: Map<string, DeepPartial<Layer>> } | null>(null);
  const gestureCount = useRef(0);
  const gesturePatch = (moves: [Layer, DeepPartial<Layer>][]) => {
    const gesture = gestureBase.current ??= { key: `gesture-${++gestureCount.current}`, written: new Map() };
    const entries = moves.map(([layer, p]): [string, DeepPartial<Layer>] => {
      const start = Object.fromEntries(Object.keys(p).map((k) => [k, layer[k as keyof Layer]]));
      const written = { ...start, ...gesture.written.get(layer.id) };
      gesture.written.set(layer.id, written);
      return [layer.id, { ...written, ...p }];
    }).filter(([, p]) => Object.keys(p).length);
    // A first move that snapped to zero opens no step (#74).
    if (entries.length) patchMany(entries, gesture.key);
  };
  /** Escape: undo the gesture's step, but only while it is the latest one.
   *  After ⌘Z or an outside edit the top step belongs to something else. */
  const cancelGesture = () => {
    if (gestureBase.current && ownsStep(gestureBase.current.key)) undo();
    gestureBase.current = null;
  };

  /** Every line a gesture can snap to on each axis: the master's guides, plus
   *  the edges and middles of the layers NOT taking part (`skip`) — the
   *  Photoshop/Sketch rule that objects line up with each other, not only with
   *  the page. In guide space: layerBoxes measures in page space, which
   *  BLEED_SHIFT offsets from the coordinates layer.x and the guides use. */
  const snapTargets = (skip: ReadonlySet<string>, boxes: Map<string, Box>, skipGuide?: number) => {
    // A guide runs the whole page; a layer's line runs only as far as the
    // layer does — that extent is what the indicator segment is drawn from.
    // The page's own span is written in GUIDE space like everything else here
    // (-BLEED_SHIFT to the far edge), or the drawn segment would sit a bleed
    // low and overrun the sheet when BLEED_SHIFT re-bases it for the DOM.
    const wholePage = { x: { min: -BLEED_SHIFT, max: PAGE.h - BLEED_SHIFT }, y: { min: -BLEED_SHIFT, max: PAGE.w - BLEED_SHIFT } };
    const lines: { x: SnapTarget[]; y: SnapTarget[] } = {
      x: [guides.left, guides.center, guides.right].map((at) => ({ at, ...wholePage.x, guide: true })),
      y: [guides.top, (guides.top + guides.bottom) / 2, guides.bottom].map((at) => ({ at, ...wholePage.y, guide: true })),
    };
    for (const g of anchors.manual) {
      if (g.id === skipGuide) continue;
      lines[g.axis].push({ at: g.point - BLEED_SHIFT, ...wholePage[g.axis], guide: true });
    }
    for (const layer of drawLayers) {
      if (skip.has(layer.id)) continue;
      const box = boxes.get(layer.id);
      // A zero-size box is a layer with no geometry of its own (the background
      // and mask fill the page): its "edges" are all 0, not a line anyone is
      // aligning to.
      if (!box || box.w <= 0 || box.h <= 0) continue;
      const left = box.x - BLEED_SHIFT;
      const top = box.y - BLEED_SHIFT;
      for (const at of [left, left + box.w / 2, left + box.w])
        lines.x.push({ at, min: top, max: top + box.h });
      for (const at of [top, top + box.h / 2, top + box.h])
        lines.y.push({ at, min: left, max: left + box.w });
    }
    return lines;
  };

  const dragBase = useRef<
    {
      id: string; bases: { layer: Layer; w: number }[];
      bounds: { x: number; w: number; y: number; h: number };
      lines: { x: SnapTarget[]; y: SnapTarget[] };
    } | null
  >(null);
  /** Drag-to-move. PreviewCompare reports the cumulative delta from the
   *  drag's start; the patch is moveBy against the layer AS IT WAS at the
   *  start (kept in a ref for the gesture), so every move replaces the last
   *  rather than stacking on it, and the whole drag is one undo step (see
   *  `gestureBase`). Snapping, on both axes, is snapDelta's. When the grabbed
   *  layer is selected, every selected unlocked layer moves with it. */
  const onDrag = (id: string, dx: number, dy: number, first: boolean): SnapLines => {
    if (first) gestureBase.current = null;
    if (first || dragBase.current?.id !== id) {
      if (!drawBoxes) return { x: null, y: null, dx, dy };
      const ids = new Set(gestureIds(selected, id));
      const bases = drawLayers.filter((l) => ids.has(l.id) && !l.locked)
        .map((layer) => ({ layer, w: drawBoxes.get(layer.id)?.w ?? 0 }));
      if (!bases.length) return { x: null, y: null, dx, dy };
      // The selection's own box, in the guides' space: layerBoxes measures in
      // page space, which BLEED_SHIFT offsets from the coordinates layer.x and
      // the guides are written in.
      const span = bases.reduce((acc, { layer }) => {
        const box = drawBoxes.get(layer.id);
        const left = (box?.x ?? layer.x) - BLEED_SHIFT;
        const top = (box?.y ?? 0) - BLEED_SHIFT;
        return {
          x: Math.min(acc.x, left), right: Math.max(acc.right, left + (box?.w ?? 0)),
          y: Math.min(acc.y, top), bottom: Math.max(acc.bottom, top + (box?.h ?? 0)),
        };
      }, { x: Infinity, right: -Infinity, y: Infinity, bottom: -Infinity });
      const lines = snapTargets(ids, drawBoxes);
      dragBase.current = {
        id, bases, lines,
        bounds: { x: span.x, w: span.right - span.x, y: span.y, h: span.bottom - span.y },
      };
    }
    // The SELECTION'S BOUNDS decide where the drag lands: one snap per axis,
    // applied as the distance every selected layer travels. Snapping the
    // grabbed layer alone re-spaced the group every time it crossed a guide,
    // and centred that layer rather than the thing on screen.
    // The set is moveBy's "already carried" test: a layer bound to another in
    // the same drag follows it, and must not move its own gap on top of that.
    const { bounds, lines } = dragBase.current;
    const moving = new Set(dragBase.current.bases.map(({ layer }) => layer.id));
    const sx = snapDelta({ min: bounds.x, size: bounds.w }, dx, lines.x, SNAP_PT);
    const sy = snapDelta({ min: bounds.y, size: bounds.h }, dy, lines.y, SNAP_PT);
    const entries = dragBase.current.bases
      .map(({ layer }): [Layer, DeepPartial<Layer>] => [layer, moveBy(layer, sx.delta, sy.delta, moving)]);
    gesturePatch(entries);
    // The indicator spans the moved selection AND whatever it lined up with.
    const top = bounds.y + sy.delta;
    const left = bounds.x + sx.delta;
    return {
      x: snapMark(lines.x, sx.line, top, top + bounds.h),
      y: snapMark(lines.y, sy.line, left, left + bounds.w),
      dx: sx.delta, dy: sy.delta,
    };
  };
  /** A manual guide dragged off the ruler snaps to the same lines a layer
   *  does — the master's guides, the other manual guides, and every layer's
   *  edges and middle — so "line this guide up with that logo" is a drag, not
   *  arithmetic. Rulers speaks page space; the lines are in guide space. */
  const snapGuidePoint = (axis: GuideAxis, point: number, id?: number) => {
    if (!drawBoxes) return point;
    // A guide should not snap back to a layer that will move with it.
    const owners = id === undefined ? undefined : anchors.attached.get(id)?.layers;
    const skip = new Set(owners?.map((l) => l.id));
    const line = nearestLine(point - BLEED_SHIFT, snapTargets(skip, drawBoxes, id)[axis], SNAP_PT);
    return line ? line.at + BLEED_SHIFT : point;
  };

  /** The keyboard half of drag-to-move: every selected unlocked layer steps
   *  by the same delta, through the same moveBy the pointer uses (so a bound
   *  layer moves its gap and a layer carried by another is left alone). No
   *  snapping — a nudge is a deliberate exact step, which is the whole reason
   *  to reach for the arrow keys. One press is one undo step; a held key's
   *  auto-repeats (`held`) fold into the step its first press opened. */
  const nudge = (dx: number, dy: number, held: boolean) => {
    const moving = new Set(
      drawLayers.filter((l) => selected.includes(l.id) && !l.locked).map((l) => l.id));
    if (!moving.size) return;
    const entries = drawLayers.filter((l) => moving.has(l.id))
      .map((layer): [string, DeepPartial<Layer>] => [layer.id, moveBy(layer, dx, dy, moving)])
      .filter(([, p]) => Object.keys(p).length);
    if (entries.length) patchMany(entries, held);
  };

  /** Handle resize: like onDrag, the patch is resizeBy against the layer
   *  and box captured at the gesture's start, one undo step per gesture.
   *  Only the grabbed layer resizes, never the group. */
  const resizeBase = useRef<
    { layer: Layer; box: Box; lines: { x: SnapTarget[]; y: SnapTarget[] } } | null
  >(null);
  const onResize = (
    id: string, handle: ResizeHandle, dx: number, dy: number, uniform: boolean, first: boolean,
  ): SnapLines => {
    if (first) {
      gestureBase.current = null;
      const layer = drawLayers.find((l) => l.id === id);
      const box = drawBoxes?.get(id);
      resizeBase.current = layer && box && drawBoxes
        ? { layer, box, lines: snapTargets(new Set([id]), drawBoxes) } : null;
    }
    const base = resizeBase.current;
    if (!base) return { x: null, y: null, dx, dy };
    // The GRABBED EDGE snaps, the opposite one stays put: a resize is about
    // where the edge you are dragging lands, so the snap range is that edge
    // alone (size 0), not the whole box.
    const edgeX = base.box.x - BLEED_SHIFT + (handle.hx === 1 ? base.box.w : 0);
    const edgeY = base.box.y - BLEED_SHIFT + (handle.hy === 1 ? base.box.h : 0);
    const sx = handle.hx === 0 ? { delta: dx, line: null }
      : snapDelta({ min: edgeX, size: 0 }, dx, base.lines.x, SNAP_PT);
    const sy = handle.hy === 0 ? { delta: dy, line: null }
      : snapDelta({ min: edgeY, size: 0 }, dy, base.lines.y, SNAP_PT);
    const p = resizeBy(base.layer, base.box, handle, sx.delta, sy.delta, uniform);
    gesturePatch([[base.layer, p]]);
    // The indicator spans the resized box and whatever the grabbed edge lined
    // up with. `gesturePatch` is a state update, so drawBoxes here still holds the
    // PREVIOUS frame's layers — the segment's cross-axis extent trails the
    // pointer by one move, which is invisible at pointer rates and is not
    // worth re-planning the scene for.
    const now = drawBoxes?.get(id) ?? base.box;
    const top = now.y - BLEED_SHIFT;
    const left = now.x - BLEED_SHIFT;
    return {
      x: snapMark(base.lines.x, sx.line, top, top + now.h),
      y: snapMark(base.lines.y, sy.line, left, left + now.w),
      dx: sx.delta, dy: sy.delta,
    };
  };

  return { onDrag, onResize, cancelGesture, snapGuidePoint, nudge };
}
export type LayerGestures = ReturnType<typeof useLayerGestures>;
