// useGuideAnchors.ts — custom guides and the layers anchored to them, for one
// editor tab. Free guides are tab view state; a guide layers are anchored to
// lives in those layers' guideX/guideY, so moving or removing it is an undoable
// document edit. Also owns the guide picker session (preview, choose, cancel)
// and the inspector's per-axis Reset offset and Detach for the selection.
import { useEffect, useMemo, useState } from "react";
import { dialogOpen, isTypingTarget } from "@/keys";
import { anchorPatch, attachInPlacePatch, detachPatch, layerTarget, type GuideTarget } from "@/model/guideAnchor";
import type { LayerPatch } from "@/model/editRecords";
import { bindingOf, type Layer } from "@/model/layers";
import type { Box } from "@/model/place";
import type { GuideLines } from "@/model/position";
import type { LayerRow } from "@/model/rows";
import { unitPt, type GuideAxis, type ManualGuide } from "@/rulers";
import { useStableCallback } from "@/useStableCallback";
import { PT_STEP, roundToStep } from "@/numeric";

type Entries = [string, LayerPatch][];
type AttachedGuide = ManualGuide & { layers: Layer[] };
const AXES = ["x", "y"] as const;
const EMPTY = new Map<number, AttachedGuide>();

// A custom guide travels with the layers that use it. Restoring a label or
// stepping through history therefore restores the line and all its owners
// together. A disabled layer still owns its guide; an inactive variant doesn't.
function attachedGuides(rows: readonly LayerRow[]) {
  let found: Map<number, AttachedGuide> | undefined;
  for (const { layer, variant } of rows) {
    if (variant && !variant.enabled) continue;
    if (typeof layer.guideX !== "object" && typeof layer.guideY !== "object") continue;
    for (const axis of AXES) {
      const line = layerTarget(layer, axis)?.line;
      if (typeof line !== "object") continue;
      found ??= new Map();
      // Resetting just one layer to its master can restore a different
      // position for the same id. Keep both lines independently selectable.
      // Points within half the model's 0.01pt grid are one line: a bleed
      // change's page/document round trip can leave float noise behind.
      let id = line.id;
      let guide = found.get(id);
      while (guide && (guide.axis !== axis || Math.abs(guide.point - line.point) >= PT_STEP / 2)) {
        id = id === Number.MAX_SAFE_INTEGER ? 1 : id + 1;
        guide = found.get(id);
      }
      if (guide) guide.layers.push(layer);
      else found.set(id, { id, axis, point: line.point, layers: [layer] });
    }
  }
  return found ?? EMPTY;
}

interface Pick {
  layer: Layer;
  selected: readonly string[];
  axes: readonly GuideAxis[];
  opener: Element | null;
  preview: Map<string, LayerPatch> | null;
}

export function useGuideAnchors({
  active, layer, selected, rows, layers, guides, shift, shared, patchMany, rowBoxes, waitForBoxes,
}: {
  active: boolean;
  layer?: Layer;
  selected: readonly string[];
  rows: readonly LayerRow[];
  layers: Layer[];
  guides: GuideLines;
  shift: number;
  shared: (layer: Layer, patch: LayerPatch) => Entries;
  /** `coalesce` folds the edit into the previous undo step (a held key). */
  patchMany: (entries: Entries, coalesce?: boolean) => boolean;
  rowBoxes: () => Map<string, Box> | undefined;
  waitForBoxes: () => void;
}) {
  // Free guides live only in this tab. Both collections use document points;
  // only the ruler overlay needs to cross the bleed boundary.
  const [free, setFree] = useState<ManualGuide[]>([]);
  const attached = useMemo(() => attachedGuides(rows), [rows]);
  const manual = useMemo(() => {
    const result = free.filter((g) => !attached.has(g.id)).map((g) => ({ ...g, point: g.point + shift }));
    for (const { id, axis, point } of attached.values()) result.push({ id, axis, point: point + shift });
    return result;
  }, [attached, free, shift]);

  /** A ruler point (page space) as the document point a guide stores: on
   *  whole output pixels (72 / OUTPUT_DPI pt), which are also on the 0.01pt
   *  model grid, so a drag saves no pointer noise (#130). */
  const guidePoint = (pagePoint: number) => {
    const px = unitPt("px");
    return roundToStep(Math.round((pagePoint - shift) / px) * px, PT_STEP);
  };
  const add = useStableCallback((axis: GuideAxis, pagePoint: number) => {
    // IDs survive moving a layer between templates, not just the current tab.
    const id = crypto.getRandomValues(new Uint32Array(1))[0] + 1;
    setFree((old) => [...old, { id, axis, point: guidePoint(pagePoint) }]);
  });
  /** `held` is given only for an arrow-key move (true on auto-repeat): a key
   *  steps by exact points, while a pointer drop snaps to output pixels. */
  const move = useStableCallback((id: number, pagePoint: number, held?: boolean) => {
    const point = held === undefined ? guidePoint(pagePoint) : roundToStep(pagePoint - shift, PT_STEP);
    const guide = attached.get(id);
    // A locked layer stays put on the canvas, so the guide it hangs from does.
    if (guide?.layers.some((l) => l.locked)) return;
    // The free copy under an owned guide follows it, so the line stays where
    // it was moved once its last layer lets go of it.
    setFree((old) => old.map((g) => g.id === id ? { ...g, point } : g));
    if (!guide || point === guide.point) return;
    // Move the reference, not the offset. Each owner can have a different edge.
    const line = { id, point };
    patchMany(guide.layers.map((owner) => {
      const target = layerTarget(owner, guide.axis)!;
      return [owner.id, target.axis === "x"
        ? { guideX: { line, edge: target.edge } }
        : { guideY: { line, edge: target.edge } }];
    }), held ?? false);
  });

  function detach(owners: readonly Layer[], axis: GuideAxis) {
    const boxes = rowBoxes();
    if (!boxes) { waitForBoxes(); return false; }
    return patchMany(owners.map((owner) => [owner.id, detachPatch(owner, axis, boxes.get(owner.id)!)]));
  }
  const remove = useStableCallback((id: number) => {
    const guide = attached.get(id);
    if (guide && !detach(guide.layers, guide.axis)) return;
    setFree((old) => old.filter((g) => g.id !== id));
  });
  /** The selected layers anchored to a guide on `axis`: the guide row's
   *  actions reach only these, never a peer positioned some other way. */
  const selectedOwners = (axis: GuideAxis) =>
    rows.filter((r) => selected.includes(r.layer.id) && layerTarget(r.layer, axis)).map((r) => r.layer);
  const resetSelected = useStableCallback((axis: GuideAxis) => {
    patchMany(selectedOwners(axis).map((owner) => [owner.id, axis === "x" ? { x: 0 } : { y: 0 }]));
  });
  /** The guide row's ≠: give the selected layers the inspected layer's guide
   *  on `axis` (or none), each converted so it stays where it is. */
  const matchSelected = useStableCallback((axis: GuideAxis) => {
    if (!layer) return;
    const boxes = rowBoxes();
    if (!boxes) { waitForBoxes(); return; }
    const target = layerTarget(layer, axis);
    // The peers that show this control, as any inspector change reaches them.
    const keys: LayerPatch = axis === "x" ? { guideX: layer.guideX, anchor: layer.anchor } : { guideY: layer.guideY, vAnchor: layer.vAnchor };
    const peers = shared(layer, keys).slice(1).flatMap(([id]) => rows.filter((r) => r.layer.id === id).map((r) => r.layer));
    const entries: Entries = [];
    for (const peer of peers) {
      const box = boxes.get(peer.id)!;
      if (target) entries.push([peer.id, attachInPlacePatch(peer, target, box, guides)]);
      else if (layerTarget(peer, axis)) entries.push([peer.id, detachPatch(peer, axis, box)]);
    }
    patchMany(entries);
  });
  const detachSelected = useStableCallback((axis: GuideAxis) => {
    const owners = selectedOwners(axis);
    if (!detach(owners, axis)) return;
    // Detach is not Delete: the released line stays available in this tab.
    const released = [...attached.values()].filter((g) => g.axis === axis && g.layers.every((l) => selected.includes(l.id)));
    if (released.length) setFree((old) => [
      ...old.filter((g) => !released.some((r) => r.id === g.id)),
      ...released.map(({ id, point }) => ({ id, axis, point })),
    ]);
  });

  const [pick, setPick] = useState<Pick | null>(null);
  // Never apply a preview to a different tab, selection or history step.
  if (pick && (!active || layer !== pick.layer || selected !== pick.selected)) setPick(null);
  const start = useStableCallback(() => {
    if (!layer) return;
    const binding = bindingOf(layer);
    const axes: readonly GuideAxis[] = !binding ? AXES
      : binding.side === "left" || binding.side === "right" ? ["y"] : ["x"];
    setPick({ layer, selected, axes, opener: document.activeElement, preview: null });
  });
  const cancel = useStableCallback(() => {
    const opener = pick?.opener;
    setPick(null);
    // The inspector is inert until this render commits.
    if (opener instanceof HTMLElement) requestAnimationFrame(() => {
      if (document.activeElement === document.body) opener.focus({ preventScroll: true });
    });
  });
  const picking = !!pick;
  useEffect(() => {
    if (!picking) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isTypingTarget(event.target) || dialogOpen()) return;
      event.preventDefault(); // Keep the inspector Sheet and its selection open.
      cancel();
    };
    document.documentElement.addEventListener("keydown", key);
    return () => document.documentElement.removeEventListener("keydown", key);
  }, [picking, cancel]);

  // Hover changes only the preview's draw list. Save, export, undo and the
  // inspector continue to read the committed document until a choice is made.
  const preview = pick?.preview;
  const previewLayers = useMemo(() => !preview ? layers : layers.map((l) => {
    const patch = preview.get(l.id);
    return patch ? { ...l, ...patch } as Layer : l;
  }), [layers, preview]);
  /** The patch for a picked target. A custom line other layers already use
   *  is written exactly as they store it: the picker's point went through
   *  page space and back, and any drift would split the line in two. */
  const pickedPatch = (target: GuideTarget) => {
    const line = typeof target.line === "object" ? attached.get(target.line.id) : undefined;
    const stored = line?.axis === target.axis ? { ...target, line: { id: line.id, point: line.point } } as GuideTarget : target;
    return shared(pick!.layer, anchorPatch(stored));
  };
  const onPreview = useStableCallback((target: GuideTarget | null) => {
    if (!pick || (!target && !pick.preview)) return;
    setPick({ ...pick, preview: target ? new Map(pickedPatch(target)) : null });
  });
  const onChoose = useStableCallback((target: GuideTarget) => {
    if (!pick) return;
    patchMany(pickedPatch(target));
    // Unmount the focused picker rather than returning focus to the inspector:
    // the next arrow belongs to the canvas, not a control in the sheet.
    setPick(null);
  });
  const picker = pick ? { axes: pick.axes, guides, onPreview, onChoose, onCancel: cancel } : undefined;
  return { manual, attached, add, move, remove, start, resetSelected, matchSelected, detachSelected, picker, previewLayers };
}
