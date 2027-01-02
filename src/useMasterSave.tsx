import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { saveBytes } from "@/assets/io";
import { DialogLoadFailed, DialogLoading } from "@/components/LazyDialog";
import { useMasterReplacement } from "@/components/MasterReplacement";
import { masterFilter, masterTypes } from "@/filePickers";
import { confirmOverwrite, SaveBusy, saveThrough } from "@/files";
import type { FileVersion } from "@/fileVersions";
import { importedFamilies, importedFontBundle } from "@/fonts";
import { t as translate, useCachedT } from "@/i18n";
import { baseName, errMsg } from "@/lib/utils";
import { packArtwork, type EditorArtwork } from "@/masterArtwork";
import { cachedMaster } from "@/masterCache";
import { masterIdentity, readPreviousMaster, recordReplacedMaster } from "@/masterHistory";
import type { MasterRevision } from "@/masterUpdates";
import { newMasterId, rememberMaster, saveTargetFor } from "@/masters";
import {
  adoptMaster, applyPromotions, masterAssetIds, masterChanges, masterFontIds, pinPromoted, type MasterChange,
} from "@/model/edit";
import { MASTER_EXT, masterNameFromFile, packMaster } from "@/model/files";
import type { LabelFile, Master } from "@/model/layers";
import { sameBytes } from "@/model/masterAssetManifest";
import { assetChoices, masterAssetsForSave, masterSaveProblem, validateMasterSave, type MasterAssetChange } from "@/model/masterPromotion";
import { notify } from "@/notify";
import { machineName } from "@/qr";
import type { LengthUnit } from "@/rulers";
import type { useDocumentEdits } from "@/useDocumentEdits";
import type { useMasterSession } from "@/useMasterSession";
import { useSaveTurns } from "@/useProjectSave";

type MasterSaveReviewProps = Parameters<typeof import("@/components/MasterSaveReview").MasterSaveReview>[0];
const MasterSaveReview = lazy<ComponentType<MasterSaveReviewProps>>(() => import("@/components/MasterSaveReview").then(
  (m) => ({ default: m.MasterSaveReview }),
  (err: unknown) => ({
    default: ({ open, onCancel }: MasterSaveReviewProps) => (
      <DialogLoadFailed title={translate("Save Master")} what={translate("The Save Master review")} err={err}
        open={open} onOpenChange={(o) => { if (!o) onCancel(); }} />
    ),
  })));

type ReviewedMaster = {
  doc: ReturnType<typeof useDocumentEdits>["doc"];
  version: string | null;
  defaults?: LabelFile;
};

interface SaveOptions {
  session: ReturnType<typeof useMasterSession>;
  edits: Pick<ReturnType<typeof useDocumentEdits>, "doc" | "docRef" | "edit">;
  artwork: EditorArtwork;
  version: string | null;
  templateMoved: boolean;
  active: boolean;
  unit: LengthUnit;
  hasKnownLabels: (id: string) => boolean;
  offerSwitch: (revision: MasterRevision, update: boolean) => void;
  refreshLibrary: () => void;
  reportLoadError: (text: string) => void;
  imageWarningId: string;
}

/** Called after the editor's onMeta effect: close waits for both the write
 * and the commit reporting that this tab has no unsaved master edits. */
export function useMasterSave({ session, edits, artwork, version, templateMoved, active, unit,
  hasKnownLabels, offerSwitch, refreshLibrary, reportLoadError, imageWarningId }: SaveOptions) {
  const t = useCachedT();
  const { edit, docRef, doc: { master, label } } = edits;
  const { pristineMaster, pristineAssets, masterFileHandle, masterFilePath, masterBaseline,
    bindMasterPath, savedTick, repaintMasterDirty } = session;
  // The designer supplies a blank label with only the preview variant.
  // Its review cannot promote private values, local images or overrides.
  const [pendingSave, setPendingSave] = useState<{ as: boolean; defaults?: LabelFile } | null>(null);
  const reviewLabel = pendingSave?.defaults ?? label;
  const reviewVersion = pendingSave?.defaults ? reviewLabel.enabledVariants.at(-1) : version ?? undefined;
  const [reviewError, setReviewError] = useState<string>();
  const replacement = useMasterReplacement(active);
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
  const saveRendered = useRef<{ tick: number; done: () => void } | null>(null);
  useEffect(() => {
    const pending = saveRendered.current;
    if (!pending || savedTick <= pending.tick) return;
    saveRendered.current = null;
    pending.done();
  }, [savedTick]);
  // What a Save Master would write: the structural and fill-contract edits
  // already in the master, plus this label's overrides offered for promotion.
  // Itemised ONLY while the dialog is up — every property edit is a label
  // override now, so this memo's inputs change on every pointermove of a drag,
  // and walking the whole master and its variants at pointer rate to answer
  // "is anything dirty" was most of a drag's work.
  const masterChangeList = useMemo(
    () => (pendingSave
      ? masterChanges(pristineMaster.current, master, reviewLabel, reviewVersion) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- savedTick re-reads the ref
    [pendingSave, master, reviewLabel, reviewVersion, savedTick]);
  const hasValues = useMemo(() => Object.keys(label.values).length > 0, [label.values]);
  const { texture, mask, customImages } = artwork;
  const live = useRef({ version, texture, mask, customImages });
  live.current = { version, texture, mask, customImages };
  const assetsFor = (m: Master) => packArtwork(artwork, importedFontBundle(masterFontIds(m)), masterAssetIds(m));
  const assetsChanged = useMemo(() => assetChoices(pristineMaster.current, pristineAssets.current, assetsFor(master), master).length > 0,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- savedTick tracks baseline writes; artwork is a fresh wrapper
    [master, texture, mask, customImages, savedTick]);
  const canSaveMaster = templateMoved || assetsChanged || hasValues || Object.keys(label.overrides ?? {}).length > 0;

  const saveBeforeClose = () => new Promise<boolean>((done) => {
    settleReview(false);
    reviewDone.current = done;
    requestMasterSave(false);
  });
  // Declared after the onMeta effect, so in a shared commit it runs second:
  // the shell decides the close on meta that already says the master saved.
  useEffect(() => {
    if (reviewEnded === null) return;
    settleReview(reviewEnded);
    setReviewEnded(null);
  }, [reviewEnded]);
  // An unmounted editor will never finish the review: don't leave the shell
  // (or a quit sweep) waiting on it.
  useEffect(() => () => {
    settleReview(false);
    saveRendered.current?.done();
    saveRendered.current = null;
  }, []);

  /** Start a master write. Only the save the close prompt is waiting on
   *  (reviewDone) reports back: a plain Save Master still writing when a
   *  later close prompt's Save starts must not settle that newer one. A
   *  throw before saveMaster's own try still ends it (unsaved), then
   *  rejects as before. */
  function writeMaster(as: boolean, promote: readonly MasterChange[] = [], files: readonly MasterAssetChange[] = [],
    reviewed?: ReviewedMaster) {
    const waiting = reviewDone.current;
    const report = (saved: boolean) => {
      if (waiting && waiting === reviewDone.current) setReviewEnded(saved);
    };
    void saveMasterInTurn(session.generation.current, as, promote, files, reviewed).then(report, (err: unknown) => {
      report(false);
      throw err;
    });
  }

  /** Review promotions and possible effects on other labels before writing.
   *  Save As forks the ID. Check the actual destination after the picker. */
  function requestMasterSave(as: boolean, defaults?: LabelFile) {
    if (replacement.dialog) return settleReview(false);
    setReviewError(undefined);
    const problem = masterSaveProblem(master, masterAssetsForSave(master, pristineAssets.current, []).assets,
      { master: pristineMaster.current, assets: pristineAssets.current });
    const promotable = !defaults && masterChanges(pristineMaster.current, master, label, version ?? undefined)
      .some((c) => c.kind === "promote");
    // Explicit saves offer a visual check even for a purely structural edit.
    // A close already confirmed by the operator needs a second decision only
    // when there are choices or another label to consider.
    if (!as && session.currentUpdate.current) {
      if (!reviewDone.current) offerSwitch(session.currentUpdate.current, true);
      settleReview(false);
      return;
    }
    if (problem || promotable || assetsChanged || (!as && (!reviewDone.current || !templateMoved || hasKnownLabels(master.id))))
      setPendingSave({ as, defaults });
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
  async function saveMaster(generation: number, as: boolean, promote: readonly MasterChange[],
    files: readonly MasterAssetChange[], reviewed?: ReviewedMaster): Promise<boolean> {
    // A queued approval belongs to one document, never the next label to
    // occupy the tab, even if both documents use the same master ID.
    if (session.generation.current !== generation) return false;
    const rejectProposal = (error: unknown) => {
      if (session.generation.current !== generation) return false;
      const message = errMsg(error);
      reportLoadError(t("Could not save master: {{error}}", { error: message }));
      setReviewError(message);
      setPendingSave({ as, defaults: reviewed?.defaults });
      return false;
    };
    if (reviewed && (reviewed.doc.master !== master || reviewed.doc.label !== label || reviewed.version !== version))
      return rejectProposal(new Error(t("The label or master changed. Review it again.")));
    const assertCurrent = () => {
      const current = live.current;
      if (session.generation.current !== generation || docRef.current.master !== master || docRef.current.label !== label
        || current.version !== version || current.texture !== texture || current.mask !== mask || current.customImages !== customImages
        || !as && session.currentUpdate.current?.master.id === master.id)
        throw new Error(t("The label or master changed. Review it again."));
    };
    // A second tab can save while this review is open. Preserve the newer
    // revision and the operator's edits rather than overwriting either.
    if (!as && session.currentUpdate.current) {
      offerSwitch(session.currentUpdate.current, true);
      return false;
    }
    let expectedVersion: FileVersion | null | undefined;
    const boundPath = as ? null : saveTargetFor(masterFilePath.current, master.id);
    try {
      if (boundPath) {
        const checked = await confirmOverwrite(boundPath, await masterBaseline.version());
        if (checked.choice === "cancel") return false;
        as = checked.choice === "save-as";
        if (!as) expectedVersion = checked.version;
      } else if (!as && saveTargetFor(masterFileHandle.current, master.id)) {
        const baseline = await masterBaseline.version();
        if (baseline && typeof baseline !== "number") expectedVersion = baseline;
      }
    } catch (err) {
      return rejectProposal(err);
    }
    // A promotion re-validates through parseMaster; surface a rejection as an
    // error toast like the write failures below instead of an unhandled
    // rejection from the `void saveMasterInTurn(...)` caller (#92).
    let promoted: ReturnType<typeof applyPromotions>;
    try {
      promoted = applyPromotions(master, label, promote, version ?? undefined, new Set(importedFamilies().keys()));
    } catch (err) {
      return rejectProposal(err);
    }
    /** What goes into the file, for the Saved toast: the master's own
     *  changes since its last open/save, plus each promotion. */
    const written = masterChanges(pristineMaster.current, master, label, version ?? undefined)
      .filter((c) => c.kind !== "promote").length + promote.length + files.length;
    const forked = as
      ? { ...promoted.master, id: newMasterId() }
      : promoted.master;
    const { assets, missing } = masterAssetsForSave(forked, pristineAssets.current, files);
    try {
      await validateMasterSave(forked, assets, { master: pristineMaster.current, assets: pristineAssets.current });
      assertCurrent();
    } catch (err) {
      return rejectProposal(err);
    }
    const suggested = machineName(forked.name) || "master";
    /** A fork takes its initial display name from the file it was saved as.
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
    let previous: Uint8Array | undefined;
    let identity: ReturnType<typeof masterIdentity> | undefined;
    const commit = async (m: Master, where: string, ours: boolean, targetChosen: boolean, bytes: Uint8Array) => {
      if (ours) edit((d) => {
        if (d.master.id !== master.id) return d;
        let rebased = m;
        if (d.master !== master) {
          const target = version === null ? undefined : d.master.variants.find((v) => v.id === version);
          const surviving = promote.filter((c) =>
            (version === null || target) && (c.source === "layer"
              ? !d.master.layers.some((l) => l.id === c.layerId)
                && !d.master.variants.some((v) => Object.hasOwn(v.layers, c.layerId))
              : d.master.layers.some((l) => l.id === c.layerId)
                || target && Object.hasOwn(target.layers, c.layerId)));
          rebased = applyPromotions(d.master, label, surviving, version ?? undefined, new Set(importedFamilies().keys())).master;
        }
        const liveMaster = as ? { ...rebased, id: m.id, name: m.name } : rebased;
        // Keep newer label edits, including a newly changed promoted field.
        // Redundant overrides can be promoted again on the next master save.
        return { master: liveMaster, label: adoptMaster(d.label === label ? promoted.label : pinPromoted(d.label, promote), liveMaster) };
      }, false); // the write ends whenever it ends: never fold into a nearby edit (#702)
      // The file is already written. Commit its baseline with the document,
      // before a pending library write can race an Open or a second review.
      let rendered = Promise.resolve();
      if (ours) {
        // A queued Save must start with the render that adopted this file,
        // not the previous render while its state update is still batched.
        // Reuse the baseline repaint; do not add another render per save.
        rendered = new Promise<void>((done) => { saveRendered.current = { tick: savedTick, done }; });
        pristineMaster.current = m;
        pristineAssets.current = assets;
        if (as) session.offerUpdate(null);
        repaintMasterDirty((n) => n + 1);
      }
      if (!as && !previous && !targetChosen) previous = await cachedMaster(master.id) ?? undefined;
      await recordReplacedMaster(previous, bytes, identity);
      await rememberMaster(m, where, bytes);
      refreshLibrary();
      await rendered;
    };
    try {
      const path = as ? null : saveTargetFor(masterFilePath.current, master.id);
      const handle = as ? null : saveTargetFor(masterFileHandle.current, master.id);
      const saved = await saveThrough((name) => {
        assertCurrent(); // also protects the download path, which has no beforeWrite
        return packMaster(titled(name), assets);
      }, {
        name: suggested + MASTER_EXT, type: "application/zip", filter: masterFilter(), types: masterTypes(),
        expectedVersion,
        target: path ? { path } : handle ? { handle } : null,
        beforeWrite: async (target) => {
          previous = await readPreviousMaster(target);
          assertCurrent();
          if (!previous) return;
          identity = masterIdentity(previous);
          if (identity.id === forked.id) return;
          const file = "path" in target ? target.path : target.handle.name;
          if (!await replacement.confirm({ file, before: identity, after: titled(file) })) return false;
          // Approval covers these exact bytes, not whatever now has this path.
          const latest = await readPreviousMaster(target);
          assertCurrent();
          if (!latest || !sameBytes(latest, previous))
            throw new Error(t("The destination changed during review. Choose the file again."));
        },
      }, saveBytes);
      if (!saved) return false;
      const ours = docRef.current.master.id === master.id && session.generation.current === generation;
      if (!as) session.publish({ master: titled(saved.name), assets, ...saved.target, version: saved.version });
      if (ours && saved.target && "path" in saved.target) bindMasterPath(forked.id, saved.target.path, saved.version, saved.bytes);
      else if (ours && saved.target && "handle" in saved.target) {
        masterFileHandle.current = { id: forked.id, target: saved.target.handle };
        masterBaseline.recordHandle(saved.target.handle, undefined, saved.version);
      }
      await commit(titled(saved.name), saved.name, ours, !!saved.target, saved.bytes);
      if (ours && session.generation.current === generation) {
        notify.success(t("Saved {{file}}", { file: baseName(saved.name) }),
          written ? { description: t("{{count}} changes", { count: written }) } : undefined);
        // Its own toast: the master saved, but an image in it can't be reopened.
        if (missing) notify.warning(t("{{count}} image in {{file}} has no file to save", { count: missing, file: baseName(saved.name) }),
          { id: imageWarningId, description: t("It will be blank when you reopen this master.", { count: missing }) });
      }
      return true;
    } catch (err) {
      if (!as && boundPath && err instanceof SaveBusy && await err.offerCopy()) {
        return saveMaster(generation, true, promote, files, reviewed);
      }
      return rejectProposal(err);
    }
  }

  const saveMasterInTurn = useSaveTurns(saveMaster);

  function cancelReview() {
    settleReview(false);
    replacement.cancel();
    setPendingSave(null);
  }
  // Keep this tab's selections mounted but inaccessible behind another tab.
  const review = replacement.dialog || pendingSave && (
    <Suspense fallback={active ? <DialogLoading /> : null}>
      <MasterSaveReview open={active} as={pendingSave.as} changes={masterChangeList} unit={unit}
        file={pendingSave.as ? undefined : saveTargetFor(masterFilePath.current, master.id)
          ?? saveTargetFor(masterFileHandle.current, master.id)?.name}
        impact={{ before: pristineMaster.current, master, label: reviewLabel, version: reviewVersion,
          beforeAssets: pristineAssets.current,
          assetsFor: pendingSave.defaults
            ? m => ({ ...pristineAssets.current, fonts: importedFontBundle(masterFontIds(m)) }) : assetsFor,
          importedFonts: new Set(importedFamilies().keys()) }}
        target={master.variants.find((v) => v.id === reviewVersion)?.name}
        error={reviewError}
        onCancel={cancelReview}
        onConfirm={(promote, files) => {
          const { as } = pendingSave;
          setPendingSave(null);
          setReviewError(undefined);
          writeMaster(as, promote, files, { doc: edits.doc, version, defaults: pendingSave.defaults });
        }} />
    </Suspense>
  );
  return { canSaveMaster, requestMasterSave, review, cancelReview, saveBeforeClose };
}
