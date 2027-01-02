import { useRef } from "react";
import { SNAP_PT } from "@/components/PreviewCompare";
import type { GestureSnap, SnapLines, SnapMark } from "@/components/previewOverlay";
import { BLEED_SHIFT, PAGE } from "@/layout";
import { moveBy, nearestLine, resizeBy, resizeDeltas, snapDelta, type ResizeHandle, type SnapTarget } from "@/model/edit";
import { bindingOf, hAnchorOf, vAnchorOf } from "@/model/layers";
import { anchorFraction } from "@/model/position";
import type { LayerPatch } from "@/model/editRecords";
import type { Layer } from "@/model/layers";
import type { Box } from "@/model/place";
import type { GuideLines } from "@/model/position";
import type { GuideAxis } from "@/rulers";
import { gestureIds } from "@/selection";
import type { useDocumentEdits } from "@/useDocumentEdits";
import type { useGuideAnchors } from "@/useGuideAnchors";

type Lines = Record<GuideAxis, SnapTarget[]>;
type Options = {
  layers: readonly Layer[];
  selected: readonly string[];
  boxes: ReadonlyMap<string, Box> | undefined;
  guides: GuideLines;
  anchors: Pick<ReturnType<typeof useGuideAnchors>, "manual" | "attached">;
  edits: Pick<ReturnType<typeof useDocumentEdits>, "patchMany" | "ownsStep">;
  undo: () => void;
};

// Boxes are in page space; layer positions, guides and snap marks are relative
// to the trim. Page guides span the entire sheet, including its bleed.
function snapTargets({ guides, anchors, layers }: Options, boxes: ReadonlyMap<string, Box>,
  skip: ReadonlySet<string>, skipGuide?: number): Lines {
  const page = {
    x: { min: -BLEED_SHIFT, max: PAGE.h - BLEED_SHIFT },
    y: { min: -BLEED_SHIFT, max: PAGE.w - BLEED_SHIFT },
  };
  const lines: Lines = {
    x: [guides.left, guides.center, guides.right].map(at => ({ at, ...page.x, guide: true })),
    y: [guides.top, (guides.top + guides.bottom) / 2, guides.bottom].map(at => ({ at, ...page.y, guide: true })),
  };
  for (const g of anchors.manual) {
    if (g.id !== skipGuide) lines[g.axis].push({ at: g.point - BLEED_SHIFT, ...page[g.axis], guide: true });
  }
  // A tie goes to the last target in draw order, not binding resolution order.
  for (const { id } of layers) {
    if (skip.has(id)) continue;
    const box = boxes.get(id);
    if (!box || box.w <= 0 || box.h <= 0) continue;
    const left = box.x - BLEED_SHIFT;
    const top = box.y - BLEED_SHIFT;
    for (const at of [left, left + box.w / 2, left + box.w]) lines.x.push({ at, min: top, max: top + box.h });
    for (const at of [top, top + box.h / 2, top + box.h]) lines.y.push({ at, min: left, max: left + box.w });
  }
  return lines;
}

// Extend the indicator across every coincident target. A layer edge wins
// over a page guide at the same coordinate.
function snapMark(marks: SnapTarget[], at: number | null, from: number, to: number): SnapMark | null {
  if (at === null) return null;
  let guide = true;
  for (const mark of marks) {
    if (mark.at !== at) continue;
    from = Math.min(from, mark.min);
    to = Math.max(to, mark.max);
    guide &&= !!mark.guide;
  }
  return { at, from, to, guide };
}

function movingLayers(layers: readonly Layer[], ids: ReadonlySet<string>) {
  const moving = layers.filter(layer => ids.has(layer.id) && !layer.locked);
  // Bound peers carried by the group must not move their gap a second time.
  return { moving, carried: new Set(moving.map(layer => layer.id)) };
}

function dragStart(id: string, options: Options) {
  const { layers, selected, boxes } = options;
  if (!boxes) return null;
  const ids = new Set(gestureIds(selected, id));
  const group = movingLayers(layers, ids);
  if (!group.moving.length) return null;
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const layer of group.moving) {
    const box = boxes.get(layer.id);
    const left = (box?.x ?? layer.x) - BLEED_SHIFT;
    const top = (box?.y ?? 0) - BLEED_SHIFT;
    x = Math.min(x, left);
    y = Math.min(y, top);
    right = Math.max(right, left + (box?.w ?? 0));
    bottom = Math.max(bottom, top + (box?.h ?? 0));
  }
  return { id, ...group, x, y, w: right - x, h: bottom - y, lines: snapTargets(options, boxes, group.carried) };
}

/** Pointer deltas are cumulative. Patch the LIVE document, not a saved copy:
 * image decodes and unrelated edits during a gesture must survive. */
export function useLayerGestures(options: Options) {
  const { layers, selected, boxes, anchors, edits, undo } = options;
  const drag = useRef<ReturnType<typeof dragStart>>(null);
  const resize = useRef<{ layer: Layer; box: Box; lines: Lines } | null>(null);
  const sequence = useRef(0);
  const gesture = useRef<{ key: string; originals: Map<string, Record<string, unknown>> } | null>(null);

  function begin() {
    drag.current = null;
    resize.current = null;
    gesture.current = { key: `gesture-${++sequence.current}`, originals: new Map() };
  }

  function apply(moving: readonly Layer[], change: (layer: Layer) => LayerPatch) {
    const { key, originals } = gesture.current!;
    const entries: [string, LayerPatch][] = [];
    for (const layer of moving) {
      const patch = change(layer);
      // Restate only axes this gesture touched, even when the pointer moves
      // back to zero. The first move snapped to zero must not open a step.
      let start = originals.get(layer.id);
      for (const name of Object.keys(patch)) {
        if (!start) { start = {}; originals.set(layer.id, start); }
        if (!Object.hasOwn(start, name)) start[name] = layer[name as keyof Layer];
      }
      if (start) entries.push([layer.id, { ...start, ...patch }]);
    }
    if (entries.length) edits.patchMany(entries, key);
  }

  function cancelGesture() {
    // A later edit or an intervening Undo owns the top step, not Escape.
    if (gesture.current && edits.ownsStep(gesture.current.key)) undo();
    gesture.current = null;
    drag.current = null;
    resize.current = null;
  }

  function onDrag(id: string, dx: number, dy: number, first: boolean, snapping?: GestureSnap): SnapLines {
    if (first || drag.current?.id !== id) {
      begin();
      drag.current = dragStart(id, options);
    }
    if (!drag.current) return { x: null, y: null, dx, dy };
    // Snap the whole selection once per axis so members keep their spacing.
    const { x, y, w, h, lines, moving, carried } = drag.current;
    const sx = snapping?.snap === false ? { delta: dx, line: null }
      : snapDelta({ min: x, size: w }, dx, lines.x, snapping?.tolerance?.x ?? SNAP_PT);
    const sy = snapping?.snap === false ? { delta: dy, line: null }
      : snapDelta({ min: y, size: h }, dy, lines.y, snapping?.tolerance?.y ?? SNAP_PT);
    apply(moving, layer => moveBy(layer, sx.delta, sy.delta, carried));
    const top = y + sy.delta;
    const left = x + sx.delta;
    return {
      x: snapMark(lines.x, sx.line, top, top + h), y: snapMark(lines.y, sy.line, left, left + w),
      dx: sx.delta, dy: sy.delta,
    };
  }

  function onResize(id: string, handle: ResizeHandle, dx: number, dy: number, uniform: boolean, first: boolean, snapping?: GestureSnap): SnapLines {
    if (first) {
      begin();
      const layer = layers.find(l => l.id === id);
      const box = boxes?.get(id);
      if (layer && !layer.locked && box && boxes) resize.current = { layer, box, lines: snapTargets(options, boxes, new Set([id])) };
    }
    if (!resize.current) return { x: null, y: null, dx, dy };
    const { layer, box, lines } = resize.current;
    // Snap only the grabbed edge. Use the last rendered extent for the
    // indicator rather than paying for another layout pass on pointermove.
    const edgeX = box.x - BLEED_SHIFT + (handle.hx === 1 ? box.w : 0);
    const edgeY = box.y - BLEED_SHIFT + (handle.hy === 1 ? box.h : 0);
    const widthOnly = layer.kind === "text" && layer.rotation !== 90;
    const heightOnly = layer.kind === "text" && layer.rotation === 90;
    const sx = handle.hx === 0 || heightOnly || snapping?.snap === false ? { delta: dx, line: null }
      : snapDelta({ min: edgeX, size: 0 }, dx, lines.x, snapping?.tolerance?.x ?? SNAP_PT);
    const sy = handle.hy === 0 || widthOnly || snapping?.snap === false ? { delta: dy, line: null }
      : snapDelta({ min: edgeY, size: 0 }, dy, lines.y, snapping?.tolerance?.y ?? SNAP_PT);
    apply([layer], l => resizeBy(l, box, handle, sx.delta, sy.delta, uniform));
    // Aspect locking, minimum sizes and a bound anchor may prevent the
    // grabbed edge from reaching the candidate. Only show a real alignment.
    const { dw, dh } = resizeDeltas(layer, box, handle, sx.delta, sy.delta, uniform);
    const binding = bindingOf(layer);
    const boundX = binding?.side === "left" || binding?.side === "right";
    const boundY = binding?.side === "top" || binding?.side === "bottom";
    const actualX = boundX ? dw * ((handle.hx + 1) / 2 - anchorFraction(hAnchorOf(layer))) : handle.hx * dw;
    const actualY = boundY ? dh * ((handle.hy + 1) / 2 - anchorFraction(vAnchorOf(layer))) : handle.hy * dh;
    if (Math.abs(actualX - sx.delta) > 0.01) sx.line = null;
    if (Math.abs(actualY - sy.delta) > 0.01) sy.line = null;
    const now = boxes?.get(id) ?? box;
    const top = now.y - BLEED_SHIFT;
    const left = now.x - BLEED_SHIFT;
    return {
      x: snapMark(lines.x, sx.line, top, top + now.h), y: snapMark(lines.y, sy.line, left, left + now.w),
      dx: sx.delta, dy: sy.delta,
    };
  }

  function snapGuidePoint(axis: GuideAxis, point: number, id?: number) {
    if (!boxes) return point;
    // Don't snap a guide to a layer it will carry with it.
    const owners = id === undefined ? undefined : anchors.attached.get(id)?.layers;
    const lines = snapTargets(options, boxes, new Set(owners?.map(l => l.id)), id);
    const line = nearestLine(point - BLEED_SHIFT, lines[axis], SNAP_PT);
    return line ? line.at + BLEED_SHIFT : point;
  }

  function nudge(dx: number, dy: number, held: boolean) {
    const { moving, carried } = movingLayers(layers, new Set(selected));
    const entries: [string, LayerPatch][] = [];
    for (const layer of moving) {
      const patch = moveBy(layer, dx, dy, carried);
      if (Object.keys(patch).length) entries.push([layer.id, patch]);
    }
    if (entries.length) edits.patchMany(entries, held);
  }

  return { onDrag, onResize, snapGuidePoint, nudge, cancelGesture };
}
