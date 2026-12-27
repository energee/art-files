// useMasterLibrary.ts — the masters this computer remembers (masters.ts):
// listing them for the picker, opening a .master file, switching this document
// to another master, and forgetting one.
import { useEffect, useMemo, useReducer, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { LibraryEntry } from "@/components/MasterPicker";
import { isAbort, masterFilter, masterTypes } from "@/filePickers";
import { openThrough, readNativeFile } from "@/files";
import { registerImportedFonts } from "@/fonts";
import { t as translate, useCachedT } from "@/i18n";
import { readArchiveFile } from "@/labelfile";
import { errMsg } from "@/lib/utils";
import { masterIndex, rememberMaster, removeFromLibrary, resolveMasterById, SHIPPED_MASTER_ID } from "@/masters";
import type { Doc } from "@/model/edit";
import { type MasterAssets, unpackMaster } from "@/model/files";
import type { Master } from "@/model/layers";
import { rebindLabel } from "@/model/rebindLayers";
import { starterMaster } from "@/model/starterLayers";
import { notify } from "@/notify";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { EditorToasts } from "@/useEditorToasts";
import type { LabelArt } from "@/useLabelArt";
import type { LayerSelection } from "@/useLayerSelection";
import type { MasterFile } from "@/useMasterFile";

/** The "N value(s) benched" notes a rebind reports for what didn't fit. */
export const benchedNotes = (dropped: { values: string[]; variants: string[] }): string[] => [
  ...(dropped.values.length ? [translate("{{count}} value benched: {{names}}", { count: dropped.values.length, names: dropped.values.join(", ") })] : []),
  ...(dropped.variants.length ? [translate("{{count}} variant benched: {{names}}", { count: dropped.variants.length, names: dropped.variants.join(", ") })] : []),
];

export function useMasterLibrary({ active, edits, clearSelection, adoptMasterAssets, masterFile, toasts }: {
  active: boolean;
  edits: DocumentEdits;
  clearSelection: LayerSelection["clearSelection"];
  adoptMasterAssets: LabelArt["adoptMasterAssets"];
  masterFile: MasterFile;
  toasts: EditorToasts;
}) {
  const t = useCachedT();
  const { doc, docRef, setDoc, undo, markDirty, mutating } = edits;
  const { pristineMaster, repaintMasterDirty, masterFileHandle, bindMasterPath } = masterFile;
  const { toastId, reportLoadError } = toasts;
  // The document the Switched toast's Undo applies to (commitRebind). Once the
  // document is any other, that Undo could only do nothing, so the toast goes.
  const switchedDoc = useRef<Doc | null>(null);
  useEffect(() => {
    if (!switchedDoc.current || doc === switchedDoc.current) return;
    switchedDoc.current = null;
    notify.dismiss(toastId("switched"));
  }, [doc, toastId]);
  // Bumped wherever this tab changes the library (a row remembered, removed
  // or retired): the index lives in localStorage, so nothing else in the
  // document changes. `library` below is read once per bump, not on every
  // render (a pan or wheel renders per event). Another tab's changes are
  // picked up when this tab comes to the front, another window's through
  // the storage event.
  const [libraryTick, refreshLibrary] = useReducer((n: number) => n + 1, 0);
  const masterInput = useRef<HTMLInputElement>(null);

  /** Parse a candidate .master file (ZIP or legacy JSON; a v1 file is
   *  refused), reporting a clear error and leaving the document untouched
   *  on a bad file. */
  function tryParseMaster(bytes: Uint8Array): { master: Master; assets: MasterAssets } | null {
    try {
      return unpackMaster(bytes);
    } catch (err) {
      reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
      return null;
    }
  }

  /** Re-aim THIS document at `target`: the label routed through rebindLabel
   *  (non-destructive — whatever doesn't match is benched on `dormant`) and
   *  the master swapped, in one history step. No confirm: a toast names what
   *  was set aside and offers Undo, which is ⌘Z while the switch is still the
   *  latest step. Undo restores the master and label only — art
   *  adoptMasterAssets put into an EMPTY texture, mask or image slot stays, as
   *  asset slots sit outside the undo history. `clean` says whether the
   *  freshly bound master reads as saved (Open Master / the library pick) or
   *  not (a never-written duplicate, so Save Master stays live). */
  function commitRebind(target: Master, clean = true) {
    const { master: from, label: current } = docRef.current;
    const { label: next, dropped } = rebindLabel(current, from, target);
    const switched: Doc = { master: target, label: next };
    markDirty();
    setDoc(switched, false); // async callers: never fold into a nearby edit (#702)
    if (clean) { pristineMaster.current = target; repaintMasterDirty((n) => n + 1); }
    clearSelection();
    // The texture and mask survive a master switch, and so do their load errors.
    const notes = benchedNotes(dropped);
    // One id per editor, so a second switch replaces the first one's toast. A
    // switch with nothing to report leaves switchedDoc on the earlier one, so
    // the effect above retires that toast as the document moves on.
    if (notes.length) {
      switchedDoc.current = switched;
      notify.info(t("Switched to “{{name}}”", { name: target.name }), {
        id: toastId("switched"),
        description: notes.join(" · "),
        // Still checked here: a click can land before the effect has dismissed it.
        action: { label: t("Undo"), onClick: () => { if (docRef.current === switched) mutating(undo)(); } },
      });
    }
  }

  /** Parsed bytes from any Open Master source (native path, FS-Access
   *  handle, hidden input): remembered in the library and switched to at
   *  once, like a picker pick. */
  async function openMasterBytes(
    bytes: Uint8Array, name: string, src: { handle?: FileSystemFileHandle; path?: string },
  ) {
    const r = tryParseMaster(bytes);
    if (!r) return;
    await registerImportedFonts(r.assets.fonts); // before the switch renders with them
    await rememberMaster(r.master, name, bytes);
    refreshLibrary();
    commitRebind(r.master);
    // Bind Save Master only once the doc is on this master (#81).
    const id = r.master.id;
    masterFileHandle.current = src.handle ? { id, target: src.handle } : null;
    bindMasterPath(id, src.path);
    await adoptMasterAssets(r.assets);
  }

  /** MasterPicker's library pick. The bytes are
   *  already in the master cache (the picker resolved them from disk or the
   *  cache), so only the index / last-applied record needs touching. */
  async function pickLibraryMaster(target: Master, assets: MasterAssets) {
    await registerImportedFonts(assets.fonts); // before the switch renders with them
    const path = masterIndex()[target.id]?.path ?? "";
    await rememberMaster(target, path);
    refreshLibrary();
    masterFileHandle.current = null;
    bindMasterPath(target.id, isTauri() ? path : null);
    commitRebind(target);
    await adoptMasterAssets(assets);
  }

  /** MasterPicker's library listing: the shipped master plus every master
   *  the index remembers, id → name, file path and lastSeen (resolved
   *  lazily on pick).
   *  `inLibrary` is an index row, which is what Remove can drop. Re-read
   *  only on a libraryTick bump or when this tab comes to the front — see
   *  refreshLibrary. */
  const library = useMemo(() => {
    const idx = masterIndex();
    const entries: Record<string, LibraryEntry> = {
      // Always listed; the loop below replaces it when the index has a row.
      [SHIPPED_MASTER_ID]: { name: starterMaster().name, builtIn: true },
    };
    for (const [id, e] of Object.entries(idx)) entries[id] = { ...entries[id], ...e, inLibrary: true };
    return entries;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the inputs live in localStorage; libraryTick and active say when to re-read
  }, [libraryTick, active]);
  useEffect(() => {
    window.addEventListener("storage", refreshLibrary);
    return () => window.removeEventListener("storage", refreshLibrary);
  }, []);

  /** MasterPicker's resolve. A lookup can retire an index row whose file now
   *  holds another master, or whose file is gone with no remembered copy
   *  (#428), so the menu re-reads the library afterwards. */
  async function resolveLibraryMaster(id: string) {
    const r = await resolveMasterById(id);
    refreshLibrary();
    return r;
  }

  /** Drop a remembered master from the library. The open document and the
   *  file on disk stay as they are. Returns the picker's Undo, which puts the
   *  library row back and re-lists it. */
  async function forgetLibraryMaster(id: string) {
    const undo = await removeFromLibrary(id);
    refreshLibrary();
    return async () => { await undo(); refreshLibrary(); };
  }

  /** File → Open Master…: native dialog on desktop (a real path, so the
   *  next launch can re-read the file), FS-Access picker in the browser,
   *  hidden-input fallback elsewhere. */
  async function openMasterPicker() {
    try {
      const target = await openThrough({ filter: masterFilter(), types: masterTypes() });
      if (target === undefined) { masterInput.current?.click(); return; }
      if (target === null) return;
      if ("path" in target) await openMasterBytes(await readNativeFile(target.path), target.path, target);
      else {
        const file = await target.handle.getFile();
        await openMasterBytes(await readArchiveFile(file), file.name, target);
      }
    } catch (err) {
      if (!isAbort(err)) reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
    }
  }
  return {
    library, refreshLibrary, resolveLibraryMaster, forgetLibraryMaster, pickLibraryMaster,
    tryParseMaster, openMasterPicker, openMasterBytes, masterInput,
  };
}
export type MasterLibrary = ReturnType<typeof useMasterLibrary>;
