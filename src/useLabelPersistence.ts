import { useEffect, type RefObject } from "react";
import { imageBundle, slotAsset, type CustomFile, type LoadedRaster } from "@/assets/io";
import { importedFontBundle } from "@/fonts";
import { LABEL_EXT } from "@/labelfile";
import { labelRelativeHint, masterIndex, saveTargetFor, type MasterSaveTarget } from "@/masters";
import { heldAssetIds, masterFontIds, referencedFontIds, type Doc } from "@/model/edit";
import { packLabel, packMaster } from "@/model/files";
import type { Master } from "@/model/layers";
import { notify } from "@/notify";
import { discardCount, dropRecovery, keepRecovery, type RecoveredMaster } from "@/recovery";
import { useProjectSave } from "@/useProjectSave";
import { unsaved, type TabMeta } from "@/tabs";

type Inputs = {
  docRef: RefObject<Doc>;
  savedAssetsRef: RefObject<{
    texture: LoadedRaster | null;
    mask: LoadedRaster | null;
    customImages: Record<string, CustomFile>;
  }>;
  liveImages: Record<string, CustomFile>;
  masterFilePath: RefObject<MasterSaveTarget<string> | null>;
  pristineMaster: RefObject<Master>;
  templateMoved: boolean;
  exportBase: string;
  forgetExportPaths: () => void;
  setDirty: (dirty: boolean) => void;
  saveErrorId: string;
  recoveryKey?: string;
  dirty: boolean;
  edited: boolean;
  contentTitle: string;
  onMeta: (meta: TabMeta) => void;
  fileHandleSlot?: RefObject<(() => FileSystemFileHandle | null) | null>;
  onPacked: () => void;
};

/** A save and a recovery snapshot must pack the same document and assets.
 * Only the master hint differs: a shared file uses a relative path, while
 * recovery stays on this machine and keeps the absolute path. */
export function useLabelPersistence({ docRef, savedAssetsRef, liveImages, masterFilePath,
  pristineMaster, templateMoved, exportBase, forgetExportPaths, setDirty, saveErrorId,
  recoveryKey, dirty, edited, contentTitle, onMeta, fileHandleSlot, onPacked }: Inputs) {
  const doc = docRef.current;
  const { master, label } = doc;
  const { texture, mask, customImages } = savedAssetsRef.current;
  const hintedLabel = (labelPath?: string) => ({
    ...label,
    masterHint: labelRelativeHint(
      saveTargetFor(masterFilePath.current, master.id) ?? masterIndex()[master.id]?.path, labelPath),
  });
  const pack = (labelPath?: string) => packLabel(hintedLabel(labelPath), {
    texture: slotAsset(texture), mask: slotAsset(mask),
    customImages: imageBundle(customImages, label.dormant ? heldAssetIds(master, label) : Object.keys(liveImages)),
    fonts: importedFontBundle(referencedFontIds(master, label)),
  });
  const project = useProjectSave({
    pack, exportBase,
    onError: text => notify.error(text, { id: saveErrorId }),
    onSaved(pathChanged) {
      if (pathChanged) forgetExportPaths();
      // A close waiting on Save must not discard edits made during the write.
      const now = savedAssetsRef.current;
      const unchanged = docRef.current === doc && now.texture === texture
        && now.mask === mask && now.customImages === customImages;
      if (unchanged) onPacked();
      setDirty(!unchanged);
      notify.dismiss(saveErrorId);
      return unchanged;
    },
  });
  const { filePath, bindingRevision, captureBaseline } = project;
  // The close prompt and recovery must agree. An override can be promoted
  // in Save Master, but is saved with the label until explicitly shared.
  const hasUnsaved = unsaved({ dirty, edited, masterUnsaved: templateMoved });
  const title = project.fileStem || contentTitle;
  useEffect(() => {
    onMeta({ title, dirty, edited, masterUnsaved: templateMoved, filePath });
  }, [title, dirty, edited, templateMoved, filePath, onMeta]);
  if (fileHandleSlot) fileHandleSlot.current = project.boundHandle;

  // Never delete on unmount: a render crash unmounts too. The shell owns
  // deliberate tab closure. Repack artwork only if an asset or font changed.
  useEffect(() => {
    if (!recoveryKey) return;
    if (!hasUnsaved) { void dropRecovery(recoveryKey); return; }
    const armedAt = discardCount();
    // Capture this binding, not a later Open/Save's baseline. Never wait for
    // its fingerprint: an unknown version prevents reconnect, not recovery.
    const baseline = captureBaseline();
    const timer = setTimeout(() => {
      if (discardCount() !== armedAt) return;
      let bytes: Uint8Array;
      let edits: RecoveredMaster | undefined;
      try {
        bytes = packLabel(hintedLabel(), {});
        const withFonts = (m: Master) => packMaster(m, { fonts: importedFontBundle(masterFontIds(m)) });
        if (templateMoved) edits = { edited: withFonts(master), base: withFonts(pristineMaster.current) };
      } catch { return; } // Above the size caps, Save cannot write it either.
      const usedFonts = [...referencedFontIds(master, label)].sort().join(",");
      const known = baseline();
      const version = filePath && known && typeof known !== "number" ? known : undefined;
      void keepRecovery(recoveryKey, {
        name: exportBase + LABEL_EXT, bytes, savedAt: Date.now(),
        filePath: filePath ?? undefined,
        fileModifiedAt: version?.modifiedAt ?? undefined, fileVersion: version,
        master: edits,
      }, { ids: [texture, mask, liveImages, label.dormant, usedFonts], pack });
    }, 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot reads this render's doc/assets
  }, [hasUnsaved, templateMoved, doc, texture, mask, customImages, recoveryKey, filePath, bindingRevision]);
  return { ...project, title };
}
