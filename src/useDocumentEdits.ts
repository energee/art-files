// useDocumentEdits.ts — the open document: the master being authored and the
// label filling it, one undo history over both, whether it is saved, and the
// one way to edit it.
import { useRef, useState } from "react";
import { type Coalesce, useHistory } from "@/history";
import { errMsg } from "@/lib/utils";
import { checkLabelBindings, type Doc, patchLayers, setContentIn } from "@/model/edit";
import type { LabelFile, Layer, LayerValue, Master } from "@/model/layers";
import type { DeepPartial } from "@/model/merge";
import { starterMaster } from "@/model/starterLayers";
import { notify } from "@/notify";
import type { EditorToasts } from "@/useEditorToasts";

/** A fresh label on `master`: nothing filled, no variant on. */
export const newLabel = (master: Master): LabelFile =>
  ({ formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} });

export function useDocumentEdits({ exportStale, toastId }: {
  /** Tells a running export that the document changed under it. */
  exportStale: () => void;
  toastId: EditorToasts["toastId"];
}) {
  // The document lives in a history stack, not plain useState — every edit
  // that goes through `edit` (all of them) is undoable, master and label
  // alike. Swapped wholesale on Open through resetDocument.
  const { value: doc, past, future, set: setDoc, reset: resetDoc, undo, redo, ownsStep, canUndo, canRedo } =
    useHistory<Doc>(() => { const m = starterMaster(); return { master: m, label: newLabel(m) }; });
  const docRef = useRef(doc);
  docRef.current = doc;
  // THE WORKING VERSION: the variant the canvas is drawing, which is also the
  // one a promotion lands in (docs/plans/label-first-editing.md, Task 12).
  // It is READ OFF THE LABEL rather than held beside it: the master Select
  // names one version and switching moves `enabledVariants` (showVersion), so
  // the label already records the answer — and undo restores the version along
  // with the variant that created it. Last enabled wins, the same rule
  // resolveLayers and the row badges use.
  const version = doc.label.enabledVariants.at(-1) ?? null;
  /** Whether the document differs from the last saved/opened project —
   *  File → Save Label disables while clean. Clear it ONLY after a completed open
   *  or save: the shell reads false as "holds a file" (tabs.ts isPristine). */
  const [dirty, setDirty] = useState(true);
  /** Whether the user has actually touched this document — the shell
   *  prompts about closing a tab only when edited AND unsaved (tabs.ts). */
  const [edited, setEdited] = useState(false);
  const editedRef = useRef(edited);
  editedRef.current = edited;
  /** Boot-restore's resetDocument goes through clearArt, which markDirty.
   *  While this is set they must not flip `edited` — an untitled tab has to
   *  stay pristine so an OS-open can reuse it, and a keystroke during the
   *  await must not be cleared afterwards. */
  const restoringRef = useRef(false);
  const markDirty = () => { setDirty(true); exportStale(); if (!restoringRef.current) setEdited(true); };

  /** THE write path. Every document edit is a pure Doc → Doc transition
   *  (model/edit.ts), recorded as one history entry; `coalesce` folds a
   *  gesture's many updates (a drag, an in-place text session) into one undo
   *  step, and an inspector field passes its id so its typing is one step of
   *  its own — see history.ts's `Coalesce`. Computed against the doc THIS render
   *  sees so a no-op can return before marking the tab dirty. Returns whether
   *  the edit was recorded (false for a no-op or a rejected edit). */
  const edit = (fn: (d: Doc) => Doc, coalesce?: Coalesce): boolean => {
    // Binding check on every result, both applications below — see checkLabelBindings (#93).
    const checked = (d: Doc) => { const n = fn(d); return n === d ? n : checkLabelBindings(n, d); };
    let next: Doc;
    try {
      next = checked(doc);
    } catch (err) {
      // parseMaster / checkLabelBindings refusals
      notify.error(errMsg(err), { id: toastId("edit-refused") });
      return false;
    }
    if (next === doc || (next.master === doc.master && next.label === doc.label)) return false;
    // Always mark edited: boot-restore's restoringRef only suppresses
    // clearArt/onTexture, not a keystroke while assets are still loading.
    setDirty(true);
    setEdited(true);
    exportStale();
    setDoc((d) => (d === doc ? next : checked(d)), coalesce);
    return true;
  };
  const editMaster = (fn: (m: Master) => Master, coalesce?: boolean) =>
    edit((d) => ({ ...d, master: fn(d.master) }), coalesce);
  const editLabel = (fn: (l: LabelFile) => LabelFile, coalesce?: boolean) =>
    edit((d) => ({ ...d, label: fn(d.label) }), coalesce);
  /** A DESIGN edit on one layer — position, style, policy, geometry: lands in
   *  the LABEL as an override, never in the master. The master is the template
   *  and changes only through the reviewed Save Master (see edit.ts's
   *  patchLayers for the rule). */
  const patch = (id: string, p: DeepPartial<Layer>, coalesce?: Coalesce) =>
    patchMany([[id, p]], coalesce);
  /** patch for several layers in ONE doc edit (one clone, one undo entry) —
   *  a group drag patches every selected layer per pointermove. */
  const patchMany = (entries: [string, DeepPartial<Layer>][], coalesce?: Coalesce) =>
    edit((d) => patchLayers(d, entries), coalesce);
  /** A layer's CONTENT: always a fill value into the label, for any layer. */
  const setContent = (layer: Layer, value: LayerValue, coalesce?: Coalesce) =>
    edit((d) => setContentIn(d, layer.id, value), coalesce);
  /** Wrap a mutation that bypasses `edit` (undo/redo) so it still marks
   *  the document dirty. */
  const mutating = (fn: () => void) => () => { markDirty(); fn(); };
  return {
    doc, docRef, version, past, future, setDoc, resetDoc, undo, redo, ownsStep, canUndo, canRedo,
    dirty, setDirty, edited, setEdited, editedRef, restoringRef, markDirty, mutating,
    edit, editMaster, editLabel, patch, patchMany, setContent,
  };
}
export type DocumentEdits = ReturnType<typeof useDocumentEdits>;
