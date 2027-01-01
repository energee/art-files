// useOpenLabel.ts — putting a document into this tab: the last master on a new
// tab, and a .label the shell hands down, with its quiet retries, its
// different-master question and its crash-recovery copy. One runs at a time.
import { type RefObject, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { basename } from "@tauri-apps/api/path";
import { imageBundle, mintCustomAssetId, readCustomImage, readPacked, readRaster } from "@/assets/io";
import { legacyCollabEnabled, parseConfigFile } from "@/defaults";
import { isAbort, masterFilter, masterTypes } from "@/filePickers";
import { openThrough, readNativeFile } from "@/files";
import { importedFontBundle, registerImportedFonts } from "@/fonts";
import { t as translate, useCachedT } from "@/i18n";
import { type LabelAsset, readArchiveFile } from "@/labelfile";
import { baseName, errMsg } from "@/lib/utils";
import {
  hintPath, hintTrusted, masterIndex, rememberMaster, resolveDefaultMaster, type ResolvedMaster,
  resolveLabelMaster, resolveMasterById, saveTargetFor, SHIPPED_MASTER_ID,
} from "@/masters";
import { convertConfigV1, convertLabelV2 } from "@/model/convert";
import { type Doc, masterAssetIds, masterDiff, masterFontIds, setValue, structureOnlyMaster } from "@/model/edit";
import { type MasterAssets, unpackLabel, unpackMaster } from "@/model/files";
import { type LabelFile, validateLayer } from "@/model/layers";
import { rebindLabel } from "@/model/rebindLayers";
import { foldLabelScale } from "@/model/resolveLayers";
import { layerRows } from "@/model/rows";
import { notify } from "@/notify";
import { dropRecovery, keepRecovery, type RecoveredMaster } from "@/recovery";
import { type DocumentEdits, newLabel } from "@/useDocumentEdits";
import type { EditorToasts } from "@/useEditorToasts";
import type { LabelArt } from "@/useLabelArt";
import type { LabelPersistence } from "@/useLabelPersistence";
import type { LayerSelection } from "@/useLayerSelection";
import type { MasterFile } from "@/useMasterFile";
import { benchedNotes, type MasterLibrary } from "@/useMasterLibrary";

/** What every open path hands to openProject. Each entry point converts
 *  to this shape itself (fileSource for picked Files), so the shared
 *  pipeline never branches on where the bytes came from. The one exception
 *  is `path`, set only when the label came off disk (desktop): its folder
 *  is where the label's masterHint may be read from (masters.ts hintTrusted).
 *  `master` is a crash-recovery snapshot's own master (FileToOpen). */
type LabelSource = { name: string; bytes: Uint8Array; path?: string; master?: RecoveredMaster };
const fileSource = async (f: File): Promise<LabelSource> =>
  ({ name: f.name, bytes: await readArchiveFile(f) });

/** A file the shell wants this editor to open. seq is monotonic — a new
 *  value triggers the open, so a re-render can never re-open. Exactly one
 *  of path (Tauri), handle (FS-Access picker), or file (hidden-input
 *  fallback, a window-dropped .label, or a crash-recovery snapshot — no
 *  save identity) is set. `recovered` is that snapshot's recovery.ts key:
 *  the opened tab stays unsaved, and takes the snapshot over from the key.
 *  `recoveredPath` is the file that tab was bound to (desktop): Save binds
 *  back to it when the shell found that safe (recovery.ts canRebind), and
 *  otherwise a note names it while Save asks where. Its `modifiedAt` is the
 *  snapshot's baseline mtime, carried into the rebound tab's snapshots.
 *  `recoveredMaster` is the snapshot's unsaved master, opened in place of the
 *  one on disk. */
export type FileToOpen = {
  seq: number;
  path?: string;
  handle?: FileSystemFileHandle;
  file?: File;
  recovered?: string;
  recoveredPath?: { path: string; rebind: boolean; modifiedAt?: number };
  recoveredMaster?: RecoveredMaster;
};

export function useOpenLabel({
  fileToOpen, onOpenSettled, recoveryKey, activeRef, edits, clearSelection, art, masterFile, masters, persistence,
  forgetExportPaths, toasts,
}: {
  /** The next three are DocumentEditor's props. */
  fileToOpen: FileToOpen | null;
  onOpenSettled: (seq: number, cancelled: boolean) => void;
  recoveryKey?: string;
  activeRef: RefObject<boolean>;
  edits: DocumentEdits;
  clearSelection: LayerSelection["clearSelection"];
  art: LabelArt;
  masterFile: MasterFile;
  masters: Pick<MasterLibrary, "refreshLibrary" | "tryParseMaster">;
  persistence: LabelPersistence;
  forgetExportPaths: () => void;
  toasts: EditorToasts;
}) {
  const t = useCachedT();
  const { docRef, resetDoc, editedRef, restoringRef, setDirty, setEdited } = edits;
  const { savedAssetsRef, alive, adoptMasterAssets, clearArt, installArt } = art;
  const { pristineMaster, masterFileHandle, masterFilePath, bindMasterPath } = masterFile;
  const { refreshLibrary, tryParseMaster } = masters;
  const { bindPath, bindHandle, forgetProjectFile } = persistence;
  const { toastId, reportLoadError } = toasts;
  const fileToOpenRef = useRef(fileToOpen);
  fileToOpenRef.current = fileToOpen;
  /** Shared by boot-restore and File/OS open so they cannot interleave
   *  resetDocument / asset writes. openedSeq !== 0 means an open has claimed
   *  this editor — restore must not run (or continue) after that. */
  const openedSeq = useRef(0);
  // Set by missingMasterChoice when the operator cancels; reset by each
  // fileToOpen attempt and reported through onOpenSettled.
  const openCancelled = useRef(false);
  const openChain = useRef<Promise<void>>(Promise.resolve());
  /** A finished fileToOpen attempt, until the effect below reports it. */
  const [openSettled, setOpenSettled] = useState<{ seq: number; cancelled: boolean } | null>(null);
  const [bootReady, setBootReady] = useState(false);
  // A .label whose master can't be found asks what to open it on; openProject
  // awaits `choose` (missingMasterChoice).
  const [missingMaster, setMissingMaster] = useState<{
    id: string; where: string; current: string; choose: (c: "current" | "locate" | null) => void;
  } | null>(null);

  /** Full-document replacement for Open: swap the whole Doc in (resetting
   *  history) and clear every asset slot — an open is a full restore.
   *  `masterPath` is the file the master was read from (ResolvedMaster.path);
   *  without one, Save Master binds to the library's path for the id. */
  function resetDocument(next: Doc, masterPath?: string) {
    resetDoc(next);
    // Another document: the next export asks where, beside its own .label.
    forgetExportPaths();
    pristineMaster.current = next.master;
    masterFileHandle.current = null;
    bindMasterPath(next.master.id, isTauri() ? masterPath ?? masterIndex()[next.master.id]?.path : undefined);
    clearSelection();
    clearArt();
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
          resetDocument({ master: nextMaster, label: newLabel(nextMaster) });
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
    if (choice === null) openCancelled.current = true;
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
    let bytes: Uint8Array, path: string;
    try {
      const target = await openThrough({ filter: masterFilter(), types: masterTypes() });
      if (target === undefined) { reportLoadError(t("Could not open master: this browser has no file picker. Use File → Open Master… first.")); return null; }
      if (target === null) { openCancelled.current = true; return null; }
      if ("path" in target) {
        [bytes, path] = [await readNativeFile(target.path), target.path];
      } else {
        const file = await target.handle.getFile();
        [bytes, path] = [await readArchiveFile(file), ""];
      }
    } catch (err) {
      if (!isAbort(err)) reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
      return null;
    }
    const r = tryParseMaster(bytes);
    if (r) await rememberMaster(r.master, path, bytes, { applied: false });
    return r && { ...r, path: path || undefined };
  }

  /** Open a .label with quiet retries — shared by ALL entry points. The
   *  first read of a freshly saved, cloud-synced, or large just-downloaded
   *  file can fail while the OS materializes the bytes. */
  async function openWithRetry(getFile: () => Promise<LabelSource>): Promise<boolean> {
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
      const quiet = i < delays.length - 1;
      try {
        const r = await openProject(await getFile(), { quiet, unchanged });
        if (r !== false) return r === true; // "cancelled": the operator said no — don't ask again
      } catch (err) {
        if (!quiet) reportOpenError(err);
      }
    }
    return false;
  }

  /** File → Open Label…: unzip a .label of any generation (model/files.ts
   *  — v3 label.json direct, v2 through convertLabelV2 against the resolved
   *  master, a v1 config.json through convertConfigV1), decode its images,
   *  then put the document and its art into the tab together. */
  async function openProject(f: LabelSource, opts: { quiet: boolean; unchanged: () => boolean }): Promise<boolean | "cancelled"> {
    try {
      const unpacked = unpackLabel(f.bytes);
      const recoveredEdited = f.master && unpackMaster(f.master.edited);
      const recovered = f.master && { edited: recoveredEdited!.master, base: unpackMaster(f.master.base).master };
      let notes: string[] = [];
      let masterAssets: MasterAssets = {};
      let masterPath: string | undefined;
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
      if (unpacked.legacy !== undefined) {
        // A v1 config.json has no master concept: it converts onto this
        // tab's master, its Collab checkbox becoming the variant where that
        // master has one. The master keeps its own images and Save target.
        const current = docRef.current.master;
        const cfg = parseConfigFile(unpacked.legacy);
        const r = convertConfigV1(cfg, legacyCollabEnabled(unpacked.legacy), current);
        notes = r.warnings;
        // From the ref: this open's render can predate a boot restore's images (#706).
        masterAssets = {
          customImages: imageBundle(savedAssetsRef.current.customImages, masterAssetIds(current)),
          fonts: importedFontBundle(masterFontIds(current)),
        };
        masterPath = saveTargetFor(masterFilePath.current, current.id) ?? undefined;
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
      const [tex, msk, images] = await Promise.all([
        t && readPacked(t, readRaster),
        m && readPacked(m, readRaster),
        Promise.all(Object.entries(ci).map(async ([id, a]) => [id, await readPacked(a, readCustomImage)] as const)),
      ]);
      if (!alive.current) return "cancelled"; // the tab closed: no retry
      // Open leaves the editor live while reading and decoding. Never replace
      // work done during those awaits, nor clear its history or bind its file.
      if (!opts.unchanged()) {
        openCancelled.current = true;
        notify.warning(translate("Open cancelled because this label changed. Open the file again to retry."),
          { id: toastId("load-error") });
        return "cancelled";
      }
      resetDocument(next, masterPath);
      if (recovered) pristineMaster.current = recovered.base; // the edits stay unsaved
      installArt({ texture: tex, mask: msk, images });
      setDirty(benched);
      setEdited(benched);
      if (notes.length) notify.warning(translate("Opened {{file}} with changes", { file: baseName(f.name) }),
        { id: toastId("label-warning"), description: notes.join(" · ") });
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
    const { path, handle, file, recovered, recoveredPath, recoveredMaster } = fileToOpen;
    openChain.current = openChain.current.then(async () => {
      if (openedSeq.current !== mySeq) return; // a newer open superseded us
      openCancelled.current = false;
      try {
        if (path) {
          if (await openWithRetry(async () => ({ name: await basename(path), bytes: await readNativeFile(path), path })))
            bindPath(path);
        } else if (handle) {
          if (await openWithRetry(async () => fileSource(await handle.getFile())))
            bindHandle(handle);
        } else if (file) {
          if (await openWithRetry(async () => ({ ...await fileSource(file), master: recoveredMaster }))) {
            forgetProjectFile(recovered ? undefined : file.name);
            if (recovered) {
              // Still unsaved work: Save stays live, a close prompts, and the
              // snapshot moves to this tab's key before the old one goes —
              // a failed copy leaves it for the next launch to offer again.
              setDirty(true);
              setEdited(true);
              if (recoveredPath?.rebind) bindPath(recoveredPath.path, recoveredPath.modifiedAt);
              else if (recoveredPath) {
                // A warning of its own, beside the open's (benched values).
                notify.warning(t("Restored from {{file}}", { file: baseName(recoveredPath.path) }),
                  { id: toastId("restore-warning"), description: t("It moved, changed or is open in another tab, so Save asks where") });
              }
              const bytes = new Uint8Array(await file.arrayBuffer());
              // The path (and its baseline mtime) rides along only once
              // rebound, so a refused path stays refused after a second crash.
              const rebound = recoveredPath?.rebind ? recoveredPath : undefined;
              if (!recoveryKey || await keepRecovery(recoveryKey, {
                name: file.name, bytes, savedAt: Date.now(),
                filePath: rebound?.path, fileModifiedAt: rebound?.modifiedAt, master: recoveredMaster,
              }))
                void dropRecovery(recovered);
            }
          }
        }
      } catch (err) {
        reportOpenError(err);
      } finally {
        setBootReady(true);
        setOpenSettled({ seq: mySeq, cancelled: openCancelled.current });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileToOpen]);
  // App calls this hook after its onMeta effect, so in a shared commit this
  // runs second: the queued open keeps claiming the tab until its meta has
  // taken over (#694).
  useEffect(() => {
    if (!openSettled) return;
    onOpenSettled(openSettled.seq, openSettled.cancelled);
    setOpenSettled(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSettled]);
  return { bootReady, missingMaster };
}
export type OpenLabel = ReturnType<typeof useOpenLabel>;
