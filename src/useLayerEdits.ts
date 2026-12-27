// useLayerEdits.ts — what the layer and variant commands do to the document:
// add, duplicate, remove, reset, unbind, and one change reaching every selected
// layer. Each is one edit of useDocumentEdits.ts, so one Undo takes it back whole.
import { useMemo } from "react";
import { useCachedT } from "@/i18n";
import {
  addLabelLayer, addLayer, addVariant, clearLabelOverride, clearOverride, duplicateLayerIn, overriddenPaths,
  overrideBadges, removeLayerIn, removeVariantIn, renameVariant, showVersion, unbindPatch,
} from "@/model/edit";
import { type AddLayerKind, bindingOf, type Layer } from "@/model/layers";
import { type DeepPartial, getPath } from "@/model/merge";
import { isPage, type Peer, sharedPatch, sharesPath } from "@/model/multiEdit";
import { applyDiff } from "@/model/resolveLayers";
import { notify } from "@/notify";
import { layerBoxes } from "@/planLayers";
import { gestureIds } from "@/selection";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { EditorToasts } from "@/useEditorToasts";
import type { LabelArt } from "@/useLabelArt";
import type { LayerSelection } from "@/useLayerSelection";
import type { PreviewView } from "@/usePreviewView";
import type { RenderSource } from "@/useRenderSource";
import { useStableCallback } from "@/useStableCallback";

export function useLayerEdits({ edits, layerSelection, show2d, customImages, source, toastId }: {
  edits: DocumentEdits;
  layerSelection: LayerSelection;
  show2d: PreviewView["show2d"];
  customImages: LabelArt["customImages"];
  /** canvasAssets: the loaded assets layers are measured with; null until they load. */
  source: Pick<RenderSource, "canvasAssets" | "assetsFailed">;
  toastId: EditorToasts["toastId"];
}) {
  const t = useCachedT();
  const { doc, version, edit, editMaster, editLabel, patch, patchMany } = edits;
  const { master, label } = doc;
  const { rows, rowById, selected, setSelection, inspected, setInspectorSection } = layerSelection;
  const { canvasAssets, assetsFailed } = source;
  /** An image layer holding raster art (PNG/JPEG), which has no plate toggle. */
  const isRaster = (l: Layer) =>
    l.kind === "image" && (customImages[l.asset]?.image.kind ?? "svg") !== "svg";
  /** The other selected layers a change to layer `id` may also reach: the
   *  rest of the selection when `id` is in it (gestureIds), as multiEdit.ts
   *  reads them. */
  const peersOf = (id: string): Peer[] => gestureIds(selected, id).flatMap((k) => {
    const row = k === id ? undefined : rowById.get(k);
    return row ? [{ layer: row.layer, raster: isRaster(row.layer) }] : [];
  });
  /** patch for an inspector or Layers-row change: `p` on `layer`, and its
   *  share on every other selected layer that has the same control
   *  (multiEdit.ts's sharedPatch), as one undo step. */
  const shared = (layer: Layer, p: DeepPartial<Layer>) => sharedPatch(layer, peersOf(layer.id), p);
  const patchShared = (layer: Layer, p: DeepPartial<Layer>) => patchMany(shared(layer, p));

  /** Add layer: a default layer of `kind` on top, selected. An image layer
   *  starts empty; its inspector well loads the art. On the base version it
   *  goes into the LABEL (addLabelLayer), so ⌘S keeps it; while a variant is
   *  switched to it goes into that variant's diff, which is template work
   *  saved by Save Variant. */
  function onAddLayer(kind: AddLayerKind) {
    if (kind === "mask") {
      setInspectorSection(null);
      show2d("mask");
    }
    if (version === null) {
      const { doc, id } = addLabelLayer({ master, label }, kind);
      const layer = doc.label.overrides![id];
      edit((d) => ({ ...d, label: { ...d.label, overrides: { ...d.label.overrides, [id]: layer } } }));
      setSelection({ ids: [id], anchor: id });
      return;
    }
    const { master: next, id } = addLayer(master, kind, { variant: version });
    edit((d) => ({ ...d, master: d.master === master ? next : addLayer(d.master, kind, { variant: version }).master }));
    setSelection({ ids: [id], anchor: id });
  }
  const duplicateLayer = useStableCallback((sourceId: string) => {
    const layer = rowById.get(sourceId)?.layer;
    if (!layer || isPage(layer)) return;
    // A copy can land in a different variant, where its binding target
    // doesn't exist. Keep its measured position instead of a dangling link.
    let source = layer;
    if (bindingOf(layer)) {
      const box = rowBoxes()?.get(layer.id);
      if (!box) { waitForBoxes(); return; }
      source = applyDiff(layer, unbindPatch(layer, box));
    }
    const scope = version ?? undefined;
    const { doc: next, id } = duplicateLayerIn(doc, source, scope);
    if (edit((d) => d === doc ? next : duplicateLayerIn(d, source, scope, id).doc))
      setSelection({ ids: [id], anchor: id });
  });
  // Include disabled layers when measuring a binding or releasing an anchor.
  const rowBoxes = () => canvasAssets
    ? layerBoxes(rows.map((r) => r.layer), canvasAssets.m, canvasAssets.planAssets)
    : undefined;

  /** Just after a tab switch the render source is still assembling, so there
   *  are no layer boxes yet, and a layer others bind to can't be removed
   *  without them (#708). A failed assembly never brings them, so it doesn't
   *  count: the edit's own refusal then says why. */
  const assembling = () => !canvasAssets && !assetsFailed;
  /** Box-dependent edits report pending loads and failed loads separately. */
  const waitForBoxes = () => assetsFailed
    ? notify.error(t("Cannot change guides because the label could not load. Fix the loading error and try again."), { id: toastId("still-loading") })
    : notify.info(t("Still loading."), { id: toastId("still-loading") });
  function onRemoveLayer(id: string) {
    // The selection can hold an id that no longer exists (an undone add, a
    // deleted variant's layer); removing it would throw and delete nothing.
    const ids = gestureIds(selected, id).filter((k) => rows.some((r) => r.layer.id === k));
    const bound = rows.some(({ layer }) => layer.binding && ids.includes(layer.binding.to));
    if (bound && assembling()) { waitForBoxes(); return; }
    const boxes = rowBoxes();
    if (edit((d) => ids.reduce((next, key) => removeLayerIn(next, key, boxes), d)))
      setSelection((s) => ({ ids: s.ids.filter((x) => !ids.includes(x)),
        anchor: s.anchor && ids.includes(s.anchor) ? null : s.anchor }));
  }
  /** Switch the working version: what the canvas draws, and what a promotion
   *  in the Save Master review would be written into. The Select names one
   *  version and that is the one you see — switching to a variant shows it,
   *  and going back to the base hides it again (edit.ts's showVersion). */
  function switchVersion(id: string | null) {
    editLabel((l) => showVersion(l, version, id));
  }

  /** The master Select's "New Variant" (and the command of the same name): a
   *  fresh empty variant named "Variant N", which this label switches to.
   *  Returns the minted id so the picker can open its rename box on the new
   *  row — MasterPicker.onNewVariant is typed `() => string` for that. */
  function onNewVariant(): string {
    // Minted outside the edit so the id is in hand for the version switch —
    // `edit`'s callback stays a pure Doc → Doc.
    const { master: m, id } = addVariant(master);
    // Switched to, like any other version: the new one is what you see.
    edit((d) => ({ master: m, label: showVersion(d.label, version, id) }));
    return id;
  }

  /** Inline rename of a variant, from the picker. A master-file edit. */
  function onRenameVersion(id: string, name: string) {
    editMaster((m) => renameVariant(m, id, name));
  }

  /** Delete a variant and stop showing it. One undoable edit, so it needs no
   *  confirm of its own. */
  function onRemoveVersion(id: string) {
    // Like onRemoveLayer: a layer the variant adds may have dependants that
    // need boxes. A dry run without boxes finds out (#766).
    const needsBoxes = () => {
      try {
        removeVariantIn(doc, id);
        return false;
      } catch {
        return true;
      }
    };
    if (assembling() && needsBoxes()) { waitForBoxes(); return; }
    // Its own undo step, never folded into a quick edit before it: the
    // picker's note promises one ⌘Z brings the variant back (#426).
    edit((d) => removeVariantIn(d, id, rowBoxes()), false);
  }

  /** The dot-paths deviating from the master on the inspected layer, kept
   *  APART by source — see overrideBadges, which holds the rule. */
  const overridden = useMemo(() => (
    inspected
      ? overrideBadges(master, label, inspected.layer.id)
      : { variant: new Set<string>(), label: new Set<string>() }
  ), [inspected, master, label]);
  /** Per-property reset, targeted by SOURCE rather than by precedence: the
   *  badge says which one it clears and passes it here, so clearing a label
   *  edit can never silently rewrite a variant in the master file. Always
   *  open a step, even when resetting immediately after a quick edit. */
  const resetOverride = (path: string, source: "variant" | "label") => {
    if (!inspected) return;
    const id = inspected.layer.id;
    if (source === "label") {
      // Like an edit, a label reset reaches every selected layer that has the
      // control and overrides it. A variant reset rewrites the master, so it
      // stays with the one layer whose badge was clicked.
      const also = peersOf(id).filter((o) => sharesPath(inspected.layer, o, path)).map((o) => o.layer.id);
      editLabel((l) => also.reduce((next, k) =>
        getPath(next.overrides?.[k], path) === undefined ? next : clearLabelOverride(next, k, path),
      clearLabelOverride(l, id, path)), false);
      return;
    }
    edit((d) => {
      let m = d.master;
      for (const v of m.variants) {
        if (d.label.enabledVariants.includes(v.id) && overriddenPaths(m, v.id, id).has(path))
          m = clearOverride(m, v.id, id, path);
      }
      return { ...d, master: m };
    }, false);
  };
  /** The inspector's Unbind: the bound layer's current resolved top, written
   *  as its numeric `y` — only the planner knows where the layer above ends. */
  const onUnbind = (id: string) => {
    const box = rowBoxes()?.get(id);
    const layer = rowById.get(id)?.layer;
    if (box && layer) patch(id, unbindPatch(layer, box));
  };
  return {
    isRaster, peersOf, shared, patchShared, rowBoxes, waitForBoxes,
    onAddLayer, duplicateLayer, onRemoveLayer, onUnbind, overridden, resetOverride,
    switchVersion, onNewVariant, onRenameVersion, onRemoveVersion,
  };
}
export type LayerEdits = ReturnType<typeof useLayerEdits>;
