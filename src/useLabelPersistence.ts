// useLabelPersistence.ts — keeping this label: what a .label holds, what a
// finished Save means for the document, and the crash-recovery copy kept while
// anything is unsaved (recovery.ts). The file it is bound to and the write are
// useProjectSave.ts.
import { useEffect, useMemo } from "react";
import { imageBundle, slotAsset } from "@/assets/io";
import { importedFontBundle } from "@/fonts";
import { LABEL_EXT } from "@/labelfile";
import { labelRelativeHint, masterIndex, saveTargetFor } from "@/masters";
import { masterFontIds, referencedFontIds } from "@/model/edit";
import { packLabel, packMaster } from "@/model/files";
import type { Master } from "@/model/layers";
import { notify } from "@/notify";
import { discardCount, dropRecovery, keepRecovery, type RecoveredMaster } from "@/recovery";
import { unsaved } from "@/tabs";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { EditorToasts } from "@/useEditorToasts";
import type { LabelArt } from "@/useLabelArt";
import type { MasterFile } from "@/useMasterFile";
import { useProjectSave } from "@/useProjectSave";

export function useLabelPersistence({ edits, art, masterFile, exportBase, forgetExportPaths, toastId, recoveryKey }: {
  edits: DocumentEdits;
  art: LabelArt;
  masterFile: MasterFile;
  /** The suggested file name, without the extension. */
  exportBase: string;
  forgetExportPaths: () => void;
  toastId: EditorToasts["toastId"];
  /** Where the recovery copy lives; without one, none is kept. */
  recoveryKey?: string;
}) {
  const { doc, docRef, dirty, edited, setDirty } = edits;
  const { master, label } = doc;
  const { texture, mask, customImages, liveImages, savedAssetsRef } = art;
  const { pristineMaster, templateMoved, masterFilePath } = masterFile;
  // A failed label Save has a toast of its own, so the next Save that works can
  // dismiss it without touching an open or load failure.
  const reportSaveError = (text: string) => { notify.error(text, { id: toastId("save-error") }); };

  /** This document's label with its master hint. The hint names this tab's
   *  own master file: another tab may have opened a different file with the
   *  same id since (#405). Saved to `labelPath`, it is written relative to that
   *  label, so a shared .label carries no absolute path (#428); a snapshot (no
   *  labelPath) stays on this machine and keeps it. */
  const hintedLabel = (labelPath?: string) => ({
    ...label,
    masterHint: labelRelativeHint(
      saveTargetFor(masterFilePath.current, master.id) ?? masterIndex()[master.id]?.path, labelPath),
  });
  /** This document as .label bytes: the v3 label plus its embedded art and
   *  the imported fonts its layers name (a font no layer uses any more is
   *  left out) — what Save writes and what a crash-recovery snapshot stores
   *  as its art. */
  const packProject = (labelPath?: string) => packLabel(hintedLabel(labelPath), {
    texture: slotAsset(texture), mask: slotAsset(mask),
    customImages: imageBundle(customImages, Object.keys(liveImages)),
    fonts: importedFontBundle(referencedFontIds(master, label)),
  });

  /** What a completed Save means here: the document reads saved unless it
   *  changed during the write. */
  const onProjectSaved = (pathChanged: boolean) => {
    if (pathChanged) forgetExportPaths();
    const current = savedAssetsRef.current;
    const unchanged = docRef.current === doc && current.texture === texture
      && current.mask === mask && current.customImages === customImages;
    setDirty(!unchanged);
    notify.dismiss(toastId("save-error")); // a Save that works ends an earlier Save's failure
    // A Save leaves the texture and mask load errors on screen: the art that
    // failed to load is still not loaded, and saving does not change that.
    // The close-tab caller must not close over edits made during this write.
    return unchanged;
  };
  const { filePath, fileStem, bindPath, bindHandle, forgetProjectFile, saveProject, boundModifiedAt, boundHandle } = useProjectSave({
    pack: packProject, exportBase, onSaved: onProjectSaved, onError: reportSaveError,
  });

  // Crash recovery (#394): while this tab holds unsaved work, keep a packed
  // label of it, and any unsaved master, a moment after each change; drop it
  // once the work is saved. The art is packed apart, only when it changes
  // (recovery.ts): an edit keeps these objects, so typing never re-zips it.
  // Never dropped on unmount — a render crash unmounts too, and that is the
  // snapshot the next launch must find. The shell drops it on a tab close.
  const hasUnsaved = unsaved({ dirty, edited, masterUnsaved: templateMoved });
  /** The imported fonts the art packs, as one string: the snapshot repacks its
   *  art when this changes, like when an image does. */
  const usedFonts = useMemo(() => [...referencedFontIds(master, label)].sort().join(","), [master, label]);
  useEffect(() => {
    if (!recoveryKey) return;
    if (!hasUnsaved) { void dropRecovery(recoveryKey); return; }
    const armedAt = discardCount();
    const timer = setTimeout(() => {
      if (discardCount() !== armedAt) return; // Discard All landed while this was armed (#697)
      let bytes: Uint8Array;
      let unsavedMaster: RecoveredMaster | undefined;
      try {
        bytes = packLabel(hintedLabel(), {});
        // A master carries the fonts its layers name: unpackMaster refuses it without them.
        const withFonts = (m: Master) => packMaster(m, { fonts: importedFontBundle(masterFontIds(m)) });
        if (templateMoved) unsavedMaster = { edited: withFonts(master), base: withFonts(pristineMaster.current) };
      } catch { return; } // over the size caps: nothing Save could write either
      void keepRecovery(recoveryKey, {
        name: exportBase + LABEL_EXT, bytes, savedAt: Date.now(),
        filePath: filePath ?? undefined, fileModifiedAt: filePath ? boundModifiedAt() : undefined,
        master: unsavedMaster,
      }, { ids: [texture, mask, liveImages, usedFonts], pack: packProject });
    }, 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot reads this render's doc/assets
  }, [hasUnsaved, templateMoved, doc, texture, mask, customImages, recoveryKey, filePath]);
  return { filePath, fileStem, bindPath, bindHandle, forgetProjectFile, saveProject, boundHandle };
}
export type LabelPersistence = ReturnType<typeof useLabelPersistence>;
