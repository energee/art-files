// useLayerSelection.ts — the label's layers as the Layers list shows them,
// which are selected, which one the inspector shows, and moving to a layer's
// value field. What a click does to a selection is selection.ts.
import { type RefObject, useMemo, useRef, useState } from "react";
import type { InspectorSection } from "@/components/LayerInspector";
import type { Doc } from "@/model/edit";
import type { Layer } from "@/model/layers";
import { isPage } from "@/model/multiEdit";
import { withStoredValue } from "@/model/resolveLayers";
import { layerRows, rowDraws } from "@/model/rows";
import { EMPTY_SELECTION, resolveSelect, type Selection } from "@/selection";

/** Focuses a layer's value field in the inspector (`<id>-content`, see
 *  LayerContent), or clicks it when it is the inspector's T button, which opens
 *  the on-label editor. The inspector mounts a frame or two after a selection, so this
 *  waits for the field. A focused toast control is blurred first: leaving the
 *  toast region any other way lets Sonner hand focus back to whatever held it
 *  before the toast, which would undo this. `stillActive` is read each frame:
 *  the field is found by layer id, which every tab of a master shares, so once
 *  the operator has left the tab the wait must end rather than focus the field
 *  of the tab now in front. */
function focusContentField(layerId: string, stillActive: () => boolean) {
  let framesLeft = 30;
  const focusWhenMounted = () => {
    if (!stillActive()) return;
    const field = document.getElementById(`${layerId}-content`);
    if (!field) {
      if (framesLeft-- > 0) requestAnimationFrame(focusWhenMounted);
      return;
    }
    const held = document.activeElement;
    if (held instanceof HTMLElement && held.closest("[data-sonner-toaster]")) held.blur();
    if (field instanceof HTMLButtonElement) field.click();
    else field.focus();
  };
  requestAnimationFrame(focusWhenMounted);
}

export function useLayerSelection({ doc, activeRef, phone }: {
  doc: Doc;
  /** Whether this tab is in front, read each frame while waiting for a field. */
  activeRef: RefObject<boolean>;
  phone: boolean;
}) {
  const { master, label } = doc;
  // Which layers the inspector shows — Figma's model: an ordered selection
  // plus an anchor a shift-range extends from, driven by the Layers list or
  // PreviewCompare's click-to-select (selection.ts).
  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const selected = selection.ids;
  // The Layers list's rows: every resolved layer (values applied, disabled
  // kept) in draw order, plus the layers an off variant would add. One
  // resolve per master/label change; the inspector reads the same rows.
  const { rows, errors, warnings: resolveWarnings } = useMemo(() => layerRows(master, label), [master, label]);
  const rowById = useMemo(() => new Map(rows.map((r) => [r.layer.id, r])), [rows]);
  const renameSelected = useRef<(() => void) | null>(null);
  /** At least one selected id is a layer that exists (undoing an add leaves
   *  its id selected). */
  const removable = selected.some((id) => rowById.has(id));
  const clearSelection = () => setSelection(EMPTY_SELECTION);
  const listOrder = () => rows.map((r) => r.layer.id).reverse();
  /** A row or canvas click, resolved against the anchor and the list's row
   *  order (front to back). A background click (null) clears everything. */
  const pick = (id: string | null, mods: { shift?: boolean; toggle?: boolean }) => {
    if (id === null) { clearSelection(); return; }
    const order = listOrder();
    setSelection((s) => resolveSelect(s, id, mods, order));
  };
  // The layer the inspector shows: the most recently picked one, passing
  // over page art while another layer is selected. Page art has no Position
  // or Style, so a range ending on Background would otherwise leave the sheet
  // with nothing the selection shares.
  const picked = [...selected].reverse().flatMap((id) => rowById.get(id) ?? []);
  const inspected = picked.find((row) => !isPage(row.layer)) ?? picked[0];
  // Keep the current task open when switching layers. Deselect to start fresh.
  const [inspectorSection, setInspectorSection] = useState<InspectorSection | null>(null);
  if (!inspected && inspectorSection) setInspectorSection(null);

  // Position hides the content field, but an explicit edit must still reach it.
  function editContent(id: string) {
    if (!phone && inspectorSection === "position") setInspectorSection(null);
    focusContentField(id, () => activeRef.current);
  }
  /** Tab in a layer's text, barcode or QR field: selects the next layer down
   *  the Layers list that draws and has one of those fields, and focuses it.
   *  False when there is none, so the key keeps its normal focus order. */
  const tabToLayer = (from: string) => {
    const order = listOrder();
    for (let i = order.indexOf(from) + 1; i < order.length; i++) {
      const row = rowById.get(order[i]);
      if (!row || !rowDraws(row) || row.layer.kind === "image") continue;
      setSelection({ ids: [row.layer.id], anchor: row.layer.id });
      editContent(row.layer.id);
      return true;
    }
    return false;
  };

  /** The layer a fill field shows: a value the resolver rejected (errors[id])
   *  is shown as STORED, not as the master fallback the resolved layer
   *  carries — the field and its error must name the same value. Both
   *  fill fields use it: the inspector's (#128/#129) and the on-canvas
   *  editor's (#171). */
  function shownLayer(resolved: Layer): Layer {
    const stored = label.values[resolved.id];
    return errors[resolved.id] && stored !== undefined
      ? withStoredValue(resolved, stored) : resolved;
  }
  return {
    rows, rowById, errors, resolveWarnings, selection, setSelection, selected, removable, clearSelection, listOrder, pick,
    inspected, inspectorSection, setInspectorSection,
    editContent, tabToLayer, shownLayer, renameSelected,
  };
}
export type LayerSelection = ReturnType<typeof useLayerSelection>;
