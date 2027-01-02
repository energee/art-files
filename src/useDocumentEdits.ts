import { useRef, useState } from "react";
import { useHistory, type Coalesce } from "@/history";
import { errMsg } from "@/lib/utils";
import { checkLabelBindings, patchLayers, setContentIn, type Doc } from "@/model/edit";
import type { LabelFile, Layer, LayerValue, Master } from "@/model/layers";
import type { DeepPartial } from "@/model/merge";
import { starterMaster } from "@/model/starterLayers";
import { notify } from "@/notify";

export function newLabel(master: Master): LabelFile {
  return { formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} };
}

/** A document has one undo stack across master and label edits. Dirty means
 * Save is available; edited distinguishes an untouched Untitled tab from work
 * that needs a close prompt. Neither is inferred from the history cursor. */
export function useDocumentEdits(invalidateExport: () => void, refusalId: string) {
  const { value: doc, set: setDoc, reset: resetDoc, past, future, undo, redo, jump, ownsStep, canUndo, canRedo } = useHistory<Doc>(() => {
    const master = starterMaster();
    return { master, label: newLabel(master) };
  });
  const docRef = useRef(doc);
  docRef.current = doc;
  const [dirty, setDirty] = useState(true);
  const [edited, setEdited] = useState(false);
  const editedRef = useRef(edited);
  editedRef.current = edited;
  const restoringRef = useRef(false);

  // Boot restore replaces asset slots, but a real edit made while it is
  // awaiting the remaining assets must still claim the document.
  function markDirty() {
    setDirty(true);
    invalidateExport();
    if (!restoringRef.current) setEdited(true);
  }
  const mutating = (fn: () => void) => () => { markDirty(); fn(); };

  function edit(change: (d: Doc) => Doc, coalesce?: Coalesce, masterOnly = false): boolean {
    const checked = (d: Doc) => {
      const next = change(d);
      return next === d ? next : checkLabelBindings(next, d);
    };
    let next: Doc;
    try {
      next = checked(doc);
    } catch (err) {
      notify.error(errMsg(err), { id: refusalId });
      return false;
    }
    if (next.master === doc.master && next.label === doc.label) return false;
    // A shared draft participates in close prompts and recovery via
    // masterUnsaved. It must not ask to rewrite an untouched .label.
    if (!masterOnly) setDirty(true);
    setEdited(true);
    invalidateExport();
    // Reapply only when an earlier queued transition won the race.
    setDoc(d => d === doc ? next : checked(d), coalesce);
    return true;
  }
  const designMaster = (fn: (m: Master) => Master, step: Coalesce = false) =>
    edit(d => ({ ...d, master: fn(d.master) }), step, true);
  const editMaster = (fn: (m: Master) => Master, coalesce?: boolean) =>
    edit(d => ({ ...d, master: fn(d.master) }), coalesce);
  const editLabel = (fn: (l: LabelFile) => LabelFile, coalesce?: boolean) =>
    edit(d => ({ ...d, label: fn(d.label) }), coalesce);
  const patchMany = (entries: [string, DeepPartial<Layer>][], coalesce?: Coalesce) =>
    edit(d => patchLayers(d, entries), coalesce);
  const patch = (id: string, props: DeepPartial<Layer>, coalesce?: Coalesce) =>
    patchMany([[id, props]], coalesce);
  const setContent = (layer: Layer, value: LayerValue, coalesce?: Coalesce) =>
    edit(d => setContentIn(d, layer.id, value), coalesce);

  return { past, future, undo, redo, jump, ownsStep, canUndo, canRedo, doc, docRef, setDoc, resetDoc,
    dirty, setDirty, edited, setEdited, editedRef,
    restoringRef, markDirty, mutating, edit, editMaster, designMaster, editLabel, patch, patchMany, setContent };
}
