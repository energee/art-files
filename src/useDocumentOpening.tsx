import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { basename } from "@tauri-apps/api/path";
import type { FileToOpen } from "@/App";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { legacyCollabEnabled, parseConfigFile } from "@/defaults";
import { masterFilter, masterTypes, isAbort } from "@/filePickers";
import { nativeModifiedAt, openThrough, readNativeFile, targetVersion } from "@/files";
import { fileVersion, type FileBaseline } from "@/fileVersions";
import { importedFontBundle, registerImportedFonts } from "@/fonts";
import { t as translate, useCachedT } from "@/i18n";
import { readArchiveFile, type LabelAsset } from "@/labelfile";
import { baseName, errMsg } from "@/lib/utils";
import { cacheMaster } from "@/masterCache";
import { SHIPPED_MASTER_ID, hintPath, hintTrusted, rememberMaster, resolveDefaultMaster, resolveLabelMaster, resolveMasterById, saveTargetFor, type ResolvedMaster } from "@/masters";
import { mintCustomAssetId } from "@/model/clipboard";
import { convertConfigV1, convertLabelV2 } from "@/model/convert";
import { masterDiff, masterFontIds, setValue, structureOnlyMaster, type Doc } from "@/model/edit";
import { unpackLabel, unpackMaster, type MasterAssets } from "@/model/files";
import { validateLayer, type LabelFile } from "@/model/layers";
import { rebindLabel } from "@/model/rebindLayers";
import { foldLabelScale } from "@/model/resolveLayers";
import { layerRows } from "@/model/rows";
import { notify } from "@/notify";
import { isPortableProjectName, readPortableProject } from "@/portableProject";
import { canRebind, dropRecovery, keepRecovery, type RecoveredMaster } from "@/recovery";
import type { useDocumentArtwork } from "@/useDocumentArtwork";
import { newLabel, type useDocumentEdits } from "@/useDocumentEdits";
import type { useLabelPersistence } from "@/useLabelPersistence";
import type { useMasterSession } from "@/useMasterSession";
import { benchedNotes, type useMasterSwitch } from "@/useMasterSwitch";

/** What every open path hands to openProject. Each entry point converts
 *  to this shape itself (fileSource for picked Files), so the shared
 *  pipeline never branches on where the bytes came from. The one exception
 *  is `path`, set only when the label came off disk (desktop): its folder
 *  is where the label's masterHint may be read from (masters.ts hintTrusted).
 *  `master` is a crash-recovery snapshot's own master (FileToOpen). */
type LabelSource = { name: string; bytes: Uint8Array; path?: string; master?: RecoveredMaster; portable?: boolean };
const fileSource = async (f: File): Promise<LabelSource> =>
  ({ name: f.name, bytes: await readArchiveFile(f) });

type Inputs = {
  active: boolean;
  fileToOpen: FileToOpen | null;
  onOpenSettled: (seq: number) => void;
  recoveryKey?: string;
  edits: Pick<ReturnType<typeof useDocumentEdits>,
    "docRef" | "resetDoc" | "setDirty" | "setEdited" | "editedRef" | "restoringRef">;
  session: Pick<ReturnType<typeof useMasterSession>,
    "pristineMaster" | "pristineAssets" | "masterFilePath" | "masterBaseline" | "bindMasterPath" | "resetMaster">;
  artwork: ReturnType<typeof useDocumentArtwork>;
  project: Pick<ReturnType<typeof useLabelPersistence>, "bindPath" | "bindHandle" | "forgetProjectFile">;
  refreshLibrary: () => void;
  closeMasterPicker: () => void;
  cancelReview: () => void;
  tryParseMaster: ReturnType<typeof useMasterSwitch>["tryParseMaster"];
  clearSelection: () => void;
  forgetExportPaths: () => void;
  reportLoadError: (message: string) => void;
  toastId: (source: string) => string;
};

/** Serializes startup, browser/native file opens and recovery takeover. Call
 * after publishing document metadata: a settled open must not release its tab
 * claim before the new document's metadata has taken over. */
export function useDocumentOpening({ active, fileToOpen, onOpenSettled, recoveryKey,
  edits, session, artwork, project, refreshLibrary, closeMasterPicker, cancelReview,
  tryParseMaster, clearSelection, forgetExportPaths, reportLoadError, toastId }: Inputs) {
  const t = useCachedT();
  const { docRef, resetDoc, setDirty, setEdited, editedRef, restoringRef } = edits;
  const { pristineMaster, masterFilePath, bindMasterPath } = session;
  const { savedAssetsRef, alive, adoptMasterAssets } = artwork;
  const { bindPath, bindHandle, forgetProjectFile } = project;
  const activeRef = useRef(active);
  activeRef.current = active;
  const labelWarningId = toastId("label-warning");
  const restoreWarningId = toastId("restore-warning");
  useEffect(() => () => {
    notify.dismiss(labelWarningId);
    notify.dismiss(restoreWarningId);
  }, [labelWarningId, restoreWarningId]);
  const fileToOpenRef = useRef(fileToOpen);
  fileToOpenRef.current = fileToOpen;
  /** Shared by boot-restore and File/OS open so they cannot interleave
   *  resetDocument / asset writes. openedSeq !== 0 means an open has claimed
   *  this editor — restore must not run (or continue) after that. */
  const openedSeq = useRef(0);
  const openChain = useRef<Promise<void>>(Promise.resolve());
  /** Last settled request. The editor can now snapshot this document. */
  const [openSettled, setOpenSettled] = useState<number | null>(null);
  const [bootReady, setBootReady] = useState(false);
  // A .label whose master can't be found asks what to open it on; openProject
  // awaits `choose` (missingMasterChoice).
  const [missingMaster, setMissingMaster] = useState<{
    id: string; where: string; current: string; choose: (c: "current" | "locate" | null) => void;
  } | null>(null);
  /** Full-document replacement for Open: swap the whole Doc in (resetting
   *  history) and clear every asset slot — an open is a full restore.
   *  Only a file actually read for this label is a safe overwrite target. */
  function resetDocument(next: Doc, masterPath?: string, assets: MasterAssets = {}, localFonts?: MasterAssets["fonts"],
    masterVersion?: FileBaseline) {
    resetDoc(next);
    closeMasterPicker();
    cancelReview();
    forgetExportPaths();
    session.resetMaster(next.master, assets, isTauri() ? masterPath : undefined, undefined, masterVersion);
    clearSelection();
    artwork.resetArtwork(localFonts);
  }

  /** A new untitled tab starts on the hardcoded fixture (useHistory is sync)
   *  and then swaps in the last master this operator applied — layers and
   *  positions only; fill values and raster assets stay off so the canvas
   *  is not the last beer. Queued on openChain so a File/OS open cannot
   *  interleave resetDocument with this swap; skipped once openedSeq is
   *  claimed or the operator has edited. */
  useEffect(() => {
    if (fileToOpen) return;
    let cancelled = false;
    openChain.current = openChain.current.then(async () => {
      // An open has claimed this editor (or it unmounted): stand down.
      const claimed = () => cancelled || fileToOpenRef.current || openedSeq.current !== 0;
      try {
        if (claimed()) return;
        const r = await resolveDefaultMaster();
        refreshLibrary(); // a resolve can remember or retire library rows
        if (claimed() || editedRef.current) return;
        const current = docRef.current;
        const untouched = current.master.id === SHIPPED_MASTER_ID
          && Object.keys(current.label.values).length === 0
          && !current.label.overrides
          && (current.label.enabledVariants?.length ?? 0) === 0;
        if (!untouched) return;
        const nextMaster = structureOnlyMaster(r.master);
        if (!masterDiff(current.master, nextMaster)) return;
        await registerImportedFonts(r.assets.fonts);
        if (claimed() || editedRef.current) return;
        restoringRef.current = true;
        try {
          resetDocument({ master: nextMaster, label: newLabel(nextMaster) }, undefined,
            { customImages: r.assets.customImages, fonts: r.assets.fonts });
          // Untitled restore is not an Open/Save of this document — do not
          // bind Save Master to the last file's path or a restart overwrites it.
          bindMasterPath(nextMaster.id, null);
        } finally {
          restoringRef.current = false;
        }
        if (claimed() || editedRef.current) return;
        // The template images structureOnlyMaster kept need their bytes. Not
        // the texture or mask: those are the last beer's, stripped above.
        await adoptMasterAssets({ customImages: r.assets.customImages });
        if (claimed() || editedRef.current) return;
        setEdited(false);
        setDirty(true);
      } catch (err) {
        if (!claimed()) reportLoadError(t("Could not restore master: {{error}}", { error: errMsg(err) }));
      } finally {
        if (!cancelled) setBootReady(true);
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boot restore once
  }, []);

  const reportOpenError = (err: unknown) => {
    if (!isAbort(err)) reportLoadError(t("Could not open label: {{error}}", { error: errMsg(err) }));
  };

  /** A .label's master couldn't be resolved: ask the operator. "Use current"
   *  opens it on this tab's master (as last saved); "Locate…" registers a picked .master and
   *  opens on that. Either way openProject rebinds the label onto the result
   *  (values the master lacks are benched, not lost). null = cancelled. */
  async function missingMasterChoice(id: string, hint: string | undefined, labelPath?: string): Promise<ResolvedMaster | null> {
    // An untrusted hint was never read, so it must not read as a file that
    // was looked for and found missing. A label-relative hint is shown as
    // the full path it was looked for at.
    if (hint) hint = hintPath(hint, labelPath);
    const where = !hint ? "" : hintTrusted(hint, labelPath) ? ` (last seen at ${hint})` : ` (remembered at ${hint}, which was not read)`;
    const choice = await new Promise<"current" | "locate" | null>((choose) =>
      setMissingMaster({ id, where, current: docRef.current.master.name, choose }));
    setMissingMaster(null);
    // Read after the dialog: the tab may have switched masters meanwhile.
    const current = docRef.current.master;
    // Through this tab's own file: the library may name another file with the
    // same id (#405). That file is its own trust root (hintTrusted).
    if (choice === "current") {
      const own = saveTargetFor(masterFilePath.current, current.id) ?? undefined;
      return (await resolveMasterById(current.id, own, own))
        ?? { master: current, assets: { fonts: importedFontBundle(masterFontIds(current)) } };
    }
    if (choice !== "locate") return null;
    // Failures are reported here, never thrown: openWithRetry would swallow
    // one on a quiet attempt and ask again with no explanation.
    let bytes: Uint8Array, path: string, name: string;
    try {
      const target = await openThrough({ filter: masterFilter(), types: masterTypes() });
      if (target === undefined) { reportLoadError(t("Could not open master: this browser has no file picker. Use File → Open Master… first.")); return null; }
      if (target === null) return null;
      if ("path" in target) {
        path = name = target.path;
        bytes = await readNativeFile(path);
      } else {
        const file = await target.handle.getFile();
        path = "";
        name = file.name;
        bytes = await readArchiveFile(file);
      }
    } catch (err) {
      if (!isAbort(err)) reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
      return null;
    }
    const r = tryParseMaster(bytes, name);
    if (r) await rememberMaster(r.master, path, bytes, { applied: false });
    const version = path ? await fileVersion(bytes, await nativeModifiedAt(path)) : undefined;
    return r && { ...r, path: path || undefined, version };
  }

  /** Open a .label with quiet retries — shared by ALL entry points. The
   *  first read of a freshly saved, cloud-synced, or large just-downloaded
   *  file can fail while the OS materializes the bytes. */
  async function openWithRetry(getFile: () => Promise<LabelSource>, current: () => boolean,
    beforeCommit?: () => Promise<void>): Promise<boolean> {
    const start = docRef.current;
    const assets = savedAssetsRef.current;
    // Changing a layer image edits its asset id in the document. The image
    // store alone can also change as the boot restore finishes decoding.
    const unchanged = () => docRef.current === start
      && savedAssetsRef.current.texture === assets.texture
      && savedAssetsRef.current.mask === assets.mask
      && !(activeRef.current && document.activeElement?.matches("[data-draft]"));
    const delays = [0, 300, 1200];
    for (let i = 0; i < delays.length; i++) {
      if (delays[i]) await new Promise((r) => setTimeout(r, delays[i]));
      if (!current()) return false;
      const quiet = i < delays.length - 1;
      try {
        const r = await openProject(await getFile(), { quiet, unchanged, current, beforeCommit });
        if (r !== false) return r === true; // "cancelled": the operator said no — don't ask again
      } catch (err) {
        if (!quiet) reportOpenError(err);
      }
    }
    return false;
  }

  /** File → Open Label…: unzip a .label of any generation (model/files.ts
   *  — v3 label.json direct, v2 through convertLabelV2 against the resolved
   *  master, a v1 config.json through convertConfigV1), then feed each
   *  embedded image through the exact handler a manual drop uses. */
  async function openProject(f: LabelSource, opts: {
    quiet: boolean; unchanged: () => boolean; current: () => boolean; beforeCommit?: () => Promise<void>;
  }): Promise<boolean | "cancelled"> {
    try {
      const portable = f.portable || isPortableProjectName(f.name) ? await readPortableProject(f.bytes) : undefined;
      const unpacked = portable
        ? { label: portable.label, assets: portable.labelAssets, v2: undefined, legacy: undefined }
        : unpackLabel(f.bytes);
      const recoveredEdited = f.master && unpackMaster(f.master.edited);
      const recovered = f.master && { edited: recoveredEdited!.master, base: unpackMaster(f.master.base) };
      let notes: string[] = [];
      let masterAssets: MasterAssets = {};
      let masterPath: string | undefined;
      let masterVersion: FileBaseline;
      let benched = false;
      // Legacy fixed collab ZIP roles (collab-left/, collab-center/) stay
      // READABLE: each is minted an id in the per-id store and becomes the
      // matching image layer's fill value.
      const legacyAssets: Record<string, LabelAsset> = {};
      const adoptLegacyCollab = (l: LabelFile): LabelFile => {
        let out = l;
        for (const slot of ["collabLeft", "collabCenter"] as const) {
          const a = unpacked.assets[slot];
          if (!a) continue;
          const id = mintCustomAssetId();
          legacyAssets[id] = a;
          out = setValue(out, slot, id);
        }
        return out;
      };
      let next: Doc;
      if (portable) {
        masterAssets = portable.masterAssets;
        next = { master: portable.master, label: portable.label };
      } else if (unpacked.legacy !== undefined) {
        // A v1 config.json has no master concept: it converts onto this
        // tab's master, its Collab checkbox becoming the variant where that
        // master has one. The master keeps its own images and Save target.
        const current = docRef.current.master;
        const cfg = parseConfigFile(unpacked.legacy);
        const r = convertConfigV1(cfg, legacyCollabEnabled(unpacked.legacy), current);
        notes = r.warnings;
        masterAssets = {
          customImages: session.pristineAssets.current.customImages,
          fonts: importedFontBundle(masterFontIds(current)),
        };
        masterPath = saveTargetFor(masterFilePath.current, current.id) ?? undefined;
        masterVersion = session.masterBaseline.current();
        next = { master: current, label: adoptLegacyCollab(r.label) };
      } else {
        const ref = unpacked.label ?? unpacked.v2!;
        const hint = ref.masterHint;
        // A recovered master needs no file: one found only supplies the Save
        // Master target and the template art the label doesn't embed.
        const resolved = recovered
          ? { assets: {}, ...await resolveMasterById(ref.masterId, hint, f.path), master: recovered.edited }
          : await resolveLabelMaster(ref.masterId, hint, f.path)
            ?? await missingMasterChoice(ref.masterId, hint, f.path);
        refreshLibrary(); // resolving (or the missing-master prompt) can remember or retire library rows
        if (!resolved) return "cancelled";
        // A recovered master's fonts come from its snapshot, not the file found.
        masterAssets = recoveredEdited
          ? { ...resolved.assets, fonts: { ...resolved.assets.fonts, ...recoveredEdited.assets.fonts } }
          : resolved.assets;
        masterPath = resolved.path;
        masterVersion = resolved.version;
        let l: LabelFile;
        // An old label's image scale folds into w/h against this master.
        if (unpacked.label) l = foldLabelScale(unpacked.label, resolved.master);
        else {
          const r = convertLabelV2(unpacked.v2!, resolved.master);
          l = r.label;
          notes = r.warnings;
        }
        // Bind to the master actually resolved — always, not only when the
        // id changed (the file was saved again under a new id): the label's
        // own master may since have dropped a layer or variant, and those
        // orphan ids are benched and reported instead of carried forever (#409).
        // Legacy collab roles are adopted first so they get the same check.
        // On its own master, a bench the FILE already carries (a collab
        // rebind) is not news on every open; checked against the file as
        // written, since convertLabelV2 benches a v2 label's orphans silently.
        const { label: bound, dropped } = rebindLabel(adoptLegacyCollab(l), undefined, resolved.master);
        const old = ref.masterId === resolved.master.id ? ref.dormant : undefined;
        const fresh = {
          values: dropped.values.filter((id) =>
            !old || !Object.hasOwn(old.values, id) || Object.hasOwn(ref.values, id)),
          variants: dropped.variants.filter((id) =>
            !old?.variants.includes(id) || ref.enabledVariants.includes(id)),
        };
        notes.push(...benchedNotes(fresh));
        // What was just benched is not in the file yet: Save stays live and a
        // close asks, so the cleaned label reaches disk.
        benched = fresh.values.length + fresh.variants.length > 0;
        next = { master: resolved.master, label: bound };
      }
      // Resolve untrusted overrides/values before installing the document or
      // decoding its assets; a malformed label must leave the old tab intact.
      // Resolving is not enough: the resolver tolerates layers the UI can't
      // draw (an unknown kind, a required field nulled), which would crash
      // the list or inspector past the open — so each resolved layer must
      // pass the master's own layer check (an off variant's raw diff rows
      // were checked by parseMaster already).
      // An imported font may be carried by the label or by its master. Each is
      // checked against its id and registered here, before the first render
      // that draws with it; a damaged one refuses the open.
      const importedFonts = new Set([...Object.keys(unpacked.assets.fonts ?? {}), ...Object.keys(masterAssets.fonts ?? {})]);
      await Promise.all([registerImportedFonts(masterAssets.fonts), registerImportedFonts(unpacked.assets.fonts)]);
      for (const { layer, variant } of layerRows(next.master, next.label).rows) {
        if (variant && !variant.enabled) continue;
        try { validateLayer(structuredClone(layer), "label", importedFonts); }
        catch (err) {
          // validateLayer's message carries the translated master prefix.
          const prefix = translate("Invalid master file: {{message}}", { message: "" });
          const message = errMsg(err);
          throw new Error(message.startsWith(prefix)
            ? translate("invalid override: {{message}}", { message: message.slice(prefix.length) }) : message);
        }
      }
      // Label-delta rule: the label's own embedded role wins; a missing one
      // falls back to the master's template asset. Image bytes merge the
      // same way, per id (spread order: master first, label last).
      const t = unpacked.assets.texture ?? masterAssets.texture;
      const m = unpacked.assets.mask ?? masterAssets.mask;
      const ci = { ...masterAssets.customImages, ...unpacked.assets.customImages, ...legacyAssets };
      // Decode every asset before resetDocument: a failed decode must leave
      // the previous doc and its Save target (rebound by the caller only on
      // success) intact (#81). Decoding mints no thumbnail URL (the commit
      // below does), so a failure here, or a tab closed meanwhile, has none
      // to release (#432).
      const decoded = await artwork.decodeArtwork({ texture: t, mask: m, customImages: ci });
      if (!opts.current()) return "cancelled"; // closed or superseded: no retry
      if (opts.beforeCommit) {
        await opts.beforeCommit();
        if (!opts.current()) return "cancelled";
      }
      // Open leaves the editor live while reading and decoding. Never replace
      // work done during those awaits, nor clear its history or bind its file.
      if (!opts.unchanged()) {
        notify.warning(translate("Open cancelled because this label changed. Open the file again to retry."),
          { id: toastId("load-error") });
        return "cancelled";
      }
      artwork.invalidateDocument();
      resetDocument(next, masterPath, masterAssets, unpacked.assets.fonts, masterVersion);
      if (recovered) {
        // The edited snapshot supplies render fonts, not permission to share
        // them. A new imported family still needs approval after recovery.
        pristineMaster.current = recovered.base.master;
        session.pristineAssets.current = { ...masterAssets, fonts: recovered.base.assets.fonts };
      }
      artwork.installDecodedArtwork(decoded, unpacked.assets, legacyAssets);
      setDirty(!!portable || benched);
      setEdited(!!portable || benched);
      // The fork has no library row or path. Remember only its own bytes,
      // after every validation/decode and the document commit succeeded, so a
      // later ordinary .label Save can reopen without trusting package hints.
      if (portable) await cacheMaster(portable.master.id, portable.masterBytes);
      if (notes.length) notify.warning(translate("Opened {{file}} with changes", { file: baseName(f.name) }),
        { id: labelWarningId, description: notes.join(" · ") });
      return true;
    } catch (err) {
      if (!opts.quiet) reportLoadError(t("Could not open {{name}}: {{error}}", { name: f.name, error: errMsg(err) }));
      return false;
    }
  }

  /** Opens handed down by the shell — OS file-opens and File → Open both
   *  land here. seq-gated so a re-render can never re-open; serialized so
   *  two opens never interleave their resetDocument/asset writes (including
   *  the boot-restore job queued on the same chain). */
  useEffect(() => {
    if (!fileToOpen || fileToOpen.seq === openedSeq.current) return;
    openedSeq.current = fileToOpen.seq;
    const mySeq = fileToOpen.seq;
    const { path, handle, file, recovered, recoveredPath, recoveredMaster, portable } = fileToOpen;
    const current = () => alive.current && openedSeq.current === mySeq && fileToOpenRef.current?.seq === mySeq;
    openChain.current = openChain.current.then(async () => {
      if (openedSeq.current !== mySeq) return; // a newer open superseded us
      try {
        if (path) {
          const name = await basename(path);
          let opened: LabelSource | undefined;
          if (await openWithRetry(async () => (opened = { name, bytes: await readNativeFile(path), path, portable }), current) && current()) {
            if (portable || isPortableProjectName(name)) forgetProjectFile(name.replace(/\.zip$/i, ""));
            else bindPath(path, undefined, opened!.bytes);
          }
        } else if (handle) {
          let opened: LabelSource | undefined;
          if (await openWithRetry(async () => (opened = { ...await fileSource(await handle.getFile()), portable }), current) && current()) {
            if (portable || isPortableProjectName(handle.name)) forgetProjectFile(handle.name.replace(/\.zip$/i, ""));
            else bindHandle(handle, opened!.bytes);
          }
        } else if (file) {
          let opened: LabelSource | undefined;
          let rebound = false;
          const checkRebind = recovered && recoveredPath?.rebind ? async () => {
            const version = await targetVersion({ path: recoveredPath.path }).catch(() => null);
            rebound = canRebind({ filePath: recoveredPath.path, fileVersion: recoveredPath.version }, version, [])
              && (recoveredPath.available?.() ?? true);
          } : undefined;
          if (await openWithRetry(async () => (opened = {
            ...await fileSource(file), master: recoveredMaster, portable,
          }), current, checkRebind) && current()) {
            const name = isPortableProjectName(file.name) ? file.name.replace(/\.zip$/i, "") : file.name;
            forgetProjectFile(recovered ? undefined : name);
            if (recovered) {
              // Still unsaved work: Save stays live, a close prompts, and the
              // snapshot moves to this tab's key before the old one goes —
              // a failed copy leaves it for the next launch to offer again.
              setDirty(true);
              setEdited(true);
              rebound = rebound && (recoveredPath?.available?.() ?? true);
              if (rebound && recoveredPath) bindPath(recoveredPath.path, recoveredPath.version);
              else if (recoveredPath) {
                // A warning of its own, beside the open's (benched values).
                notify.warning(t("Restored from {{file}}", { file: baseName(recoveredPath.path) }),
                  { id: restoreWarningId, description: t("The saved file could not be verified as unchanged, or it is open in another tab, so Save asks where") });
              }
              // Queue the copy before yielding again. A later edit's snapshot
              // must follow it, never be overwritten by this older document.
              // Refused paths stay refused after another crash; the baseline
              // is the saved file's version, not the unsaved snapshot's bytes.
              const bound = rebound ? recoveredPath : undefined;
              if (recoveryKey && await keepRecovery(recoveryKey, {
                name: file.name, bytes: opened!.bytes, savedAt: Date.now(),
                filePath: bound?.path, fileModifiedAt: bound?.version?.modifiedAt ?? undefined,
                fileVersion: bound?.version, master: recoveredMaster,
              }))
                void dropRecovery(recovered);
            }
          }
        }
      } catch (err) {
        reportOpenError(err);
      } finally {
        setBootReady(true);
        if (openedSeq.current === mySeq) setOpenSettled(mySeq);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileToOpen]);
  // Declared after the onMeta effect, so in a shared commit it runs second:
  // the queued open keeps claiming the tab until its meta has taken over (#694).
  useEffect(() => {
    if (openSettled === null) return;
    onOpenSettled(openSettled);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSettled]);


  const readingFile = !!fileToOpen && fileToOpen.seq !== openSettled;
  return { bootReady, readingFile, missingMaster: !!missingMaster, dialog: (
      <Dialog open={!!missingMaster} onOpenChange={(open) => !open && missingMaster?.choose(null)}>
        <DialogContent bar="lock" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("This label was made with a different master")}</DialogTitle>
            <DialogDescription>
              {t("Master “{{id}}”{{where}} isn’t in your library. Open the label on “{{current}}”, or locate its .master file.", { id: missingMaster?.id, where: missingMaster?.where, current: missingMaster?.current })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => missingMaster?.choose(null)}>{t("Cancel")}</Button>
            <Button variant="outline" onClick={() => missingMaster?.choose("locate")}>{t("Locate .master…")}</Button>
            <Button onClick={() => missingMaster?.choose("current")}>{t("Use “{{name}}”", { name: missingMaster?.current })}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
  ) };
}
