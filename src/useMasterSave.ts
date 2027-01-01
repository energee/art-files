// useMasterSave.ts — File → Save Master… and Save Master As…: the review of
// what a save would write, the write itself, and the close prompt that waits
// for it.
import { useEffect, useMemo, useRef, useState } from "react";
import { imageBundle, saveBytes, slotAsset } from "@/assets/io";
import { masterFilter, masterTypes } from "@/filePickers";
import { confirmOverwrite, saveThrough } from "@/files";
import { importedFamilies, importedFontBundle } from "@/fonts";
import { useCachedT } from "@/i18n";
import { baseName, errMsg } from "@/lib/utils";
import { newMasterId, rememberMaster, saveTargetFor } from "@/masters";
import {
  adoptMaster, applyPromotions, masterAssetIds, type MasterChange, masterChanges, masterFontIds, pinPromoted,
} from "@/model/edit";
import { MASTER_EXT, type MasterAssets, masterNameFromFile, packMaster } from "@/model/files";
import type { Master } from "@/model/layers";
import { notify } from "@/notify";
import { machineName } from "@/qr";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { EditorToasts } from "@/useEditorToasts";
import type { LabelArt } from "@/useLabelArt";
import type { MasterFile } from "@/useMasterFile";
import { useSaveTurns } from "@/useProjectSave";

export function useMasterSave({ edits, art, masterFile, refreshLibrary, toasts, masterSaveSlot }: {
  edits: DocumentEdits;
  art: Pick<LabelArt, "texture" | "mask" | "customImages">;
  masterFile: MasterFile;
  refreshLibrary: () => void;
  toasts: EditorToasts;
  /** DocumentEditor's prop: the close prompt's Save starts a master save here. */
  masterSaveSlot?: { current: (() => Promise<boolean>) | null };
}) {
  const t = useCachedT();
  const { doc, docRef, version, edit } = edits;
  const { master, label } = doc;
  const { texture, mask, customImages } = art;
  const {
    pristineMaster, savedTick, repaintMasterDirty, masterFileHandle, masterFilePath, masterBaseline, bindMasterPath,
  } = masterFile;
  const { toastId, reportLoadError } = toasts;
  /** Which save the review dialog is standing in front of, or null. */
  const [pendingSave, setPendingSave] = useState<{ as: boolean } | null>(null);
  /** The close prompt's Save waiting on a master save (masterSaveSlot):
   *  told whether it ended in a written master. A ref, so a replaced
   *  pendingSave or an unmount can't strand it. */
  const reviewDone = useRef<((saved: boolean) => void) | null>(null);
  const settleReview = (saved: boolean) => {
    reviewDone.current?.(saved);
    reviewDone.current = null;
  };
  /** A finished Save Master's outcome, held for one commit so reviewDone
   *  hears it only after onMeta has reported the new masterUnsaved. */
  const [reviewEnded, setReviewEnded] = useState<boolean | null>(null);
  // What a Save Master would write: the structural and fill-contract edits
  // already in the master, plus this label's overrides and values offered
  // for promotion.
  // Itemised ONLY while the dialog is up — every property edit is a label
  // override now, so this memo's inputs change on every pointermove of a drag,
  // and walking the whole master and its variants at pointer rate to answer
  // "is anything dirty" was most of a drag's work.
  const masterChangeList = useMemo(
    () => (pendingSave
      ? masterChanges(pristineMaster.current, master, label, version ?? undefined) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- savedTick re-reads the ref
    [pendingSave, master, label, version, savedTick]);

  if (masterSaveSlot) masterSaveSlot.current = () => new Promise<boolean>((done) => {
    settleReview(false);
    reviewDone.current = done;
    requestMasterSave(false);
  });
  // App calls this hook after its onMeta effect, so in a shared commit this
  // runs second: the shell decides the close on meta that already says the
  // master saved.
  useEffect(() => {
    if (reviewEnded === null) return;
    settleReview(reviewEnded);
    setReviewEnded(null);
  }, [reviewEnded]);
  // An unmounted editor will never finish the review: don't leave the shell
  // (or a quit sweep) waiting on it.
  useEffect(() => () => settleReview(false), []);

  /** The template assets a Save Master captures: the loaded texture/mask
   *  (the art being authored IS the template art) plus the bytes of every
   *  image asset the master names — its layers and every variant entry,
   *  including a variant's `{ asset }` patch on an existing layer
   *  (masterAssetIds), and the imported fonts it names (masterFontIds).
   *  Label-only values stay label deltas. `m` is the
   *  master being WRITTEN (promotions applied), so a promoted image value's
   *  bytes ride along instead of leaving the file naming an asset it lacks.
   *  `missing` counts ids the store has no bytes for (a label whose zip lacked
   *  them); saveMaster notes those, since no save can carry them. */
  function masterAssetBundle(m: Master): { assets: MasterAssets; missing: number } {
    const ids = [...masterAssetIds(m)];
    return {
      assets: {
        texture: slotAsset(texture), mask: slotAsset(mask), customImages: imageBundle(customImages, ids),
        fonts: importedFontBundle(masterFontIds(m)),
      },
      missing: ids.filter((id) => !customImages[id]).length,
    };
  }

  /** Start a master write. Only the save the close prompt is waiting on
   *  (reviewDone) reports back: a plain Save Master still writing when a
   *  later close prompt's Save starts must not settle that newer one. A
   *  throw before saveMaster's own try still ends it (unsaved), then
   *  rejects as before. */
  function writeMaster(as: boolean, promote: readonly MasterChange[] = []) {
    const waiting = reviewDone.current;
    const report = (saved: boolean) => {
      if (waiting && waiting === reviewDone.current) setReviewEnded(saved);
    };
    void saveMasterInTurn(as, promote).then(report, (err: unknown) => { report(false); throw err; });
  }

  /** File → Save Master… / Save Master As…, the picker's button and the
   *  close prompt's Save. The review (MasterSaveReview) opens only when the
   *  label has an override or value to promote — the one decision a save
   *  asks for; otherwise the write starts at once and its Saved toast says
   *  how many changes went in. */
  function requestMasterSave(as: boolean) {
    const promotable = masterChanges(pristineMaster.current, master, label, version ?? undefined)
      .some((c) => c.kind === "promote");
    if (promotable) setPendingSave({ as });
    else writeMaster(as);
  }

  /** The write behind File → Save Master… / Save Master As… (see
   *  requestMasterSave). `promote` is the review's ticked rows: the label
   *  overrides and values to fold into the template.
   *
   *  Save As also FORKS — a fresh master id, the document rebound onto it, and
   *  the file written. That is what "Duplicate as new master…" used to do
   *  except for the writing, so there is one verb for it now, not two.
   *
   *  packMaster goes through the same three-way platform save path as
   *  saveProject, then registers the file in the library index and moves the
   *  master-dirty baseline. Called through saveMasterInTurn, so writes can't
   *  finish out of order. */
  async function saveMaster(as = false, promote: readonly MasterChange[] = []): Promise<boolean> {
    // Another tab's Save Master may have moved the file: nothing pushes that
    // into this tab's copy, so writing it blind would erase those edits (#682).
    const boundPath = as ? null : saveTargetFor(masterFilePath.current, master.id);
    if (boundPath) {
      const choice = await confirmOverwrite(boundPath, masterBaseline.at());
      if (choice === "cancel") return false;
      as = choice === "save-as";
    }
    // A promotion re-validates through parseMaster; surface a rejection as an
    // error toast like the write failures below instead of an unhandled
    // rejection from the `void saveMasterInTurn(...)` caller (#92).
    let promoted: ReturnType<typeof applyPromotions>;
    try {
      promoted = applyPromotions(master, label, promote, version ?? undefined, new Set(importedFamilies().keys()));
    } catch (err) {
      reportLoadError(t("Could not save master: {{error}}", { error: errMsg(err) }));
      return false;
    }
    /** What goes into the file, for the Saved toast: the master's own
     *  changes since its last open/save, plus each promotion. */
    const written = masterChanges(pristineMaster.current, master, label, version ?? undefined)
      .filter((c) => c.kind !== "promote").length + promote.length;
    const forked = as
      ? { ...promoted.master, id: newMasterId() }
      : promoted.master;
    const { assets, missing } = masterAssetBundle(forked);
    const suggested = machineName(forked.name) || "master";
    /** A fork takes its display name from the file it was saved as — without
     *  this the library would list two masters called "Starter" and no way to
     *  tell them apart (there is no master-name field anywhere in the UI).
     *
     *  Only a name the user actually TYPED counts: accepting the suggested
     *  filename must not rename "Starter" to its own slug, and that is also the
     *  common case, which keeps the original display name. */
    const titled = (file: string): Master => {
      const base = masterNameFromFile(file);
      return as && base && base !== suggested && base !== forked.name
        ? { ...forked, name: base } : forked;
    };
    /** Adopt `m` as the saved master: the document's, the library's, and the
     *  baseline the next review diffs against. A plain save with nothing
     *  promoted is a no-op edit and pushes no history entry.
     *
     *  A master edited during the write keeps that edit and gets the same
     *  promotions folded in, so the document still carries what the file
     *  now holds; a promotion whose layer or variant was deleted during the
     *  write is skipped (the deletion wins) rather than costing the others.
     *  A document that moved to another master (Open Master during the
     *  write) is left alone: baseline, save target and Saved toast. */
    const commit = async (m: Master, where: string, ours: boolean, bytes?: Uint8Array) => {
      if (ours) edit((d) => {
        if (d.master.id !== master.id) return d;
        let rebased = m;
        if (d.master !== master) {
          const target = version === null ? undefined : d.master.variants.find((v) => v.id === version);
          const surviving = promote.filter((c) =>
            (version === null || target) && (d.master.layers.some((l) => l.id === c.layerId)
              || target && Object.hasOwn(target.layers, c.layerId)));
          rebased = applyPromotions(d.master, label, surviving, version ?? undefined, new Set(importedFamilies().keys())).master;
        }
        const liveMaster = as ? { ...rebased, id: m.id, name: m.name } : rebased;
        // Keep newer label edits, including a newly changed promoted field.
        // Redundant overrides can be promoted again on the next master save.
        return { master: liveMaster, label: adoptMaster(d.label === label ? promoted.label : pinPromoted(d.label, promote), liveMaster) };
      }, false); // the write ends whenever it ends: never fold into a nearby edit (#702)
      const baseline = pristineMaster.current;
      await rememberMaster(m, where, bytes);
      refreshLibrary();
      // An Open Master during that await set its own baseline: it stays (#696).
      if (ours && pristineMaster.current === baseline) pristineMaster.current = m;
      repaintMasterDirty((n) => n + 1);
    };
    try {
      const path = as ? null : saveTargetFor(masterFilePath.current, master.id);
      const handle = as ? null : saveTargetFor(masterFileHandle.current, master.id);
      const saved = await saveThrough((name) => packMaster(titled(name), assets), {
        name: suggested + MASTER_EXT, type: "application/zip", filter: masterFilter(), types: masterTypes(),
        target: path ? { path } : handle ? { handle } : null,
      }, saveBytes);
      if (!saved) return false;
      const ours = docRef.current.master.id === master.id;
      if (ours && saved.target && "path" in saved.target) bindMasterPath(forked.id, saved.target.path);
      else if (ours && saved.target && "handle" in saved.target) masterFileHandle.current = { id: forked.id, target: saved.target.handle };
      await commit(titled(saved.name), saved.name, ours, saved.bytes);
      if (ours) {
        notify.success(t("Saved {{file}}", { file: baseName(saved.name) }),
          written ? { description: t("{{count}} changes", { count: written }) } : undefined);
        // Its own toast: the master saved, but an image in it can't be reopened.
        if (missing) notify.warning(t("{{count}} image in {{file}} has no file to save", { count: missing, file: baseName(saved.name) }),
          { id: toastId("image-warning"), description: t("It will be blank when you reopen this master.", { count: missing }) });
      }
      return true;
    } catch (err) {
      reportLoadError(t("Could not save master: {{error}}", { error: errMsg(err) }));
      return false;
    }
  }

  const saveMasterInTurn = useSaveTurns(saveMaster);

  /** File → Save Master… and the picker's button: the review writes into the
   *  version the picker names, and both say which. */
  const saveLabel = version === null ? t("Save Master…") : t("Save Variant…");
  return { pendingSave, setPendingSave, settleReview, masterChangeList, writeMaster, requestMasterSave, saveLabel };
}
export type MasterSave = ReturnType<typeof useMasterSave>;
