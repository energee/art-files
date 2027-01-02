import { lazy, Suspense, useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import { DialogLoadFailed, DialogLoading } from "@/components/LazyDialog";
import type { LibraryEntry } from "@/components/MasterPicker";
import { isAbort, masterFilter, masterTypes } from "@/filePickers";
import { nativeModifiedAt, openThrough, readNativeFile } from "@/files";
import { fileVersion } from "@/fileVersions";
import { importedFontBundle, registerImportedFonts } from "@/fonts";
import { t as translate, useCachedT } from "@/i18n";
import { readArchiveFile } from "@/labelfile";
import { baseName, errMsg } from "@/lib/utils";
import { packArtwork, prepareArtwork, type EditorArtwork } from "@/masterArtwork";
import { atRead, type MasterRevision } from "@/masterUpdates";
import {
  masterIndex, rememberMaster, resolveMasterById, saveTargetFor, SHIPPED_MASTER_ID, type ResolvedMaster,
} from "@/masters";
import { referencedFontIds, type Doc } from "@/model/edit";
import { MASTER_EXT, unpackMaster, type MasterAssets } from "@/model/files";
import type { Master } from "@/model/layers";
import { planMasterSwitch } from "@/model/masterSwitch";
import { starterMaster } from "@/model/starterLayers";
import { notify } from "@/notify";
import type { useDocumentEdits } from "@/useDocumentEdits";
import type { useMasterSession } from "@/useMasterSession";
import { useStableCallback } from "@/useStableCallback";

const MasterLibrary = lazy(() => import("@/components/MasterLibrary").then(
  (module) => ({ default: module.MasterLibrary }),
  (err: unknown) => ({ default: ({ onClose }: { onClose: () => void }) =>
    <DialogLoadFailed title={translate("Master Library")} what={translate("Master Library")} err={err}
      open onOpenChange={(open) => { if (!open) onClose(); }} /> })));
const MasterSwitchReview = lazy(() => import("@/components/MasterSwitchReview").then(
  (module) => ({ default: module.MasterSwitchReview }),
  (err: unknown) => ({ default: ({ onCancel }: { onCancel: () => void }) =>
    <DialogLoadFailed title={translate("Switch master")} what={translate("Switch master")} err={err}
      open onOpenChange={(open) => { if (!open) onCancel(); }} /> })));

type SwitchRequest = {
  current: Doc;
  plan: ReturnType<typeof planMasterSwitch>;
  target: MasterRevision;
  update: boolean;
  source?: { name: string; bytes: Uint8Array };
};

/** The "N value(s) benched" notes a rebind reports for what didn't fit. */
export const benchedNotes = (dropped: { values: string[]; variants: string[] }): string[] => [
  ...(dropped.values.length ? [translate("{{count}} value benched: {{names}}", { count: dropped.values.length, names: dropped.values.join(", ") })] : []),
  ...(dropped.variants.length ? [translate("{{count}} variant benched: {{names}}", { count: dropped.variants.length, names: dropped.variants.join(", ") })] : []),
];

function useMasterLibrary(active: boolean) {
  // Bumped wherever this tab changes the library (a row remembered, removed
  // or retired): the index lives in localStorage, so nothing else in the
  // document changes. `library` below is read once per bump, not on every
  // render (a pan or wheel renders per event). Another tab's changes are
  // picked up when this tab comes to the front, another window's through
  // the storage event.
  const [libraryTick, refreshLibrary] = useReducer((n: number) => n + 1, 0);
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

  return { library, refreshLibrary, resolveLibraryMaster };
}

interface SwitchOptions {
  session: ReturnType<typeof useMasterSession>;
  edits: Pick<ReturnType<typeof useDocumentEdits>, "doc" | "docRef" | "editedRef" | "setDoc" | "markDirty" | "mutating">;
  active: boolean;
  coarse: boolean;
  fileStem: string;
  templateMoved: boolean;
  savedAssetsRef: RefObject<EditorArtwork>;
  liveImages: EditorArtwork["customImages"];
  labelAssets: () => MasterAssets;
  alive: RefObject<boolean>;
  installArtwork: (next: EditorArtwork) => void;
  cancelAdopt: () => void;
  adoptMasterAssets: (assets: MasterAssets) => Promise<void>;
  clearSelection: () => void;
  undo: () => void;
  switchedId: string;
  reportLoadError: (message: string) => void;
}

/** File opens, library picks and cross-tab updates all use the same guarded
 * proposal. Only its commit may replace the editor's artwork and binding. */
export function useMasterSwitch({ session, edits, active, coarse, fileStem, templateMoved,
  savedAssetsRef, liveImages, labelAssets, alive, installArtwork, cancelAdopt, adoptMasterAssets,
  clearSelection, undo, switchedId, reportLoadError }: SwitchOptions) {
  const t = useCachedT();
  const { doc, docRef, editedRef, setDoc, markDirty, mutating } = edits;
  const { master, label } = doc;
  const { origins } = session;
  const libraryState = useMasterLibrary(active);
  const { library, refreshLibrary } = libraryState;
  const [switchRequest, setSwitchRequest] = useState<SwitchRequest | null>(null);
  const [applyingSwitch, setApplyingSwitch] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const masterInput = useRef<HTMLInputElement>(null);
  // The document the Switched toast's Undo applies to. Once the
  // document is any other, that Undo could only do nothing, so the toast goes.
  const switchedDoc = useRef<Doc | null>(null);
  useEffect(() => {
    if (!switchedDoc.current || doc === switchedDoc.current) return;
    switchedDoc.current = null;
    notify.dismiss(switchedId);
  }, [doc, switchedId]);

  /** Parse a candidate .master file (ZIP or legacy JSON; a v1 file is
   *  refused), reporting a clear error and leaving the document untouched
   *  on a bad file. */
  function tryParseMaster(bytes: Uint8Array, name: string): { master: Master; assets: MasterAssets } | null {
    try {
      return unpackMaster(bytes);
    } catch (err) {
      reportLoadError(t("Could not open {{name}}: {{error}}", { name: baseName(name), error: errMsg(err) }));
      return null;
    }
  }

  /** A file picker or a library read may outlast the edit that opened it.
   * Build the proposal against the live label, without rebinding a file,
   * registering fonts or filling any well until the operator accepts. */
  const offerSwitch = useStableCallback((target: MasterRevision, update = false, source?: SwitchRequest["source"]) => {
    try {
      const { texture, mask } = savedAssetsRef.current;
      const before = packArtwork({ texture, mask, customImages: liveImages }, importedFontBundle(referencedFontIds(master, label)));
      const plan = planMasterSwitch(doc, target.master, target.assets, before, labelAssets());
      const request = { current: doc, target: atRead(target), plan, update, source };
      const pristine = !editedRef.current && !fileStem;
      if (update || templateMoved || plan.displaced.artwork.length || (!pristine && plan.needsReview)) setSwitchRequest(request);
      else return applySwitch(request);
    } catch (err) {
      reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
    }
  });

  useEffect(() => {
    if (!switchRequest?.update || switchRequest.target === session.update) return;
    setSwitchRequest(null);
    if (session.update) void offerSwitch(session.update, true);
  }, [switchRequest, session.update, offerSwitch]);

  async function applySwitch(request: SwitchRequest) {
    const { current, target, update, plan, source } = request;
    const generation = session.generation.current;
    const art = savedAssetsRef.current;
    const valid = () => alive.current && generation === session.generation.current && current === docRef.current
      && (!update || target === session.currentUpdate.current);
    setApplyingSwitch(true);
    try {
      if (!valid()) throw new Error(t("The label or master changed. Review it again."));
      await registerImportedFonts(target.assets.fonts);
      const modified = await target.modified;
      // Replacing inherited art is transactional. For an empty well we can
      // keep the usual asynchronous adoption, so a concurrent user drop wins.
      const prepared = update || plan.displaced.artwork.length
        ? await prepareArtwork(target.assets, origins.current.local(art), origins.current) : undefined;
      if (!valid()) throw new Error(t("The label or master changed. Review it again."));
      if (!update) await rememberMaster(target.master, source?.name ?? target.path ?? "", source?.bytes);
      if (!valid() || (prepared && (savedAssetsRef.current.texture !== art.texture || savedAssetsRef.current.mask !== art.mask
        || savedAssetsRef.current.customImages !== art.customImages))) throw new Error(t("The label or master changed. Review it again."));
      const switched = plan.next;
      session.rememberSwitch(switched, savedAssetsRef.current);
      const baseline = target.version ? { ...target.version, modifiedAt: target.version.modifiedAt ?? modified ?? null } : modified;
      session.resetMaster(target.master, target.assets, target.path, target.handle, baseline, source?.bytes);
      refreshLibrary();
      cancelAdopt();
      if (prepared) installArtwork(prepared());
      markDirty();
      // Use a fresh key so a following quick edit cannot coalesce away the
      // history entry that owns the artwork and file binding.
      setDoc(switched, `master-switch:${session.generation.current}`);
      clearSelection();
      setSwitchRequest(null);
      const notes = benchedNotes(plan.dropped);
      if (notes.length) {
        switchedDoc.current = switched;
        notify.info(t("Switched to “{{name}}”", { name: target.master.name }), {
          id: switchedId, description: notes.join(" · "),
          action: { label: t("Undo"), onClick: () => { if (docRef.current === switched) mutating(undo)(); } },
        });
      }
      if (!prepared) await adoptMasterAssets(target.assets);
    } catch (err) {
      if (alive.current) reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
    } finally {
      if (alive.current) setApplyingSwitch(false);
    }
  }

  async function openMasterBytes(
    bytes: Uint8Array, name: string, src: { handle?: FileSystemFileHandle; path?: string }, modified?: number,
  ) {
    const r = tryParseMaster(bytes, name);
    if (!r) return;
    const at = src.path ? await nativeModifiedAt(src.path) : modified ?? null;
    const version = await fileVersion(bytes, at);
    await offerSwitch({ ...r, ...src, version }, false, { name, bytes });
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
        await openMasterBytes(await readArchiveFile(file), file.name, target, file.lastModified);
      }
    } catch (err) {
      if (!isAbort(err)) reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
    }
  }

  function closeMasterPicker() {
    setSwitchRequest(null);
    setLibraryOpen(false);
  }
  const dialogs = <>
    {active && libraryOpen && (
      <Suspense fallback={<DialogLoading />}>
        <MasterLibrary open library={library} current={master} currentAssets={session.pristineAssets.current}
          currentPath={saveTargetFor(session.masterFilePath.current, master.id) ?? undefined}
          currentHandle={saveTargetFor(session.masterFileHandle.current, master.id) ?? undefined}
          dirty={templateMoved} onClose={() => setLibraryOpen(false)} onRefresh={refreshLibrary}
          onChoose={(target: ResolvedMaster) => { setLibraryOpen(false); void offerSwitch(target); }}
          onSaved={(target: ResolvedMaster) => session.publish(target, true)} />
      </Suspense>
    )}
    {active && switchRequest && (
      <Suspense fallback={<DialogLoading />}>
        <MasterSwitchReview current={switchRequest.current} plan={switchRequest.plan}
          update={switchRequest.update} dirty={templateMoved} busy={applyingSwitch}
          onCancel={() => setSwitchRequest(null)} onApply={() => void applySwitch(switchRequest)} />
      </Suspense>
    )}
  </>;
  // A touch picker can grey out custom extensions if given an accept list.
  const input = (
    <input ref={masterInput} type="file" accept={coarse ? undefined : MASTER_EXT} hidden
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        void readArchiveFile(f).then((bytes) => openMasterBytes(bytes, f.name, {}))
          .catch((err) => reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) })));
      }} />
  );
  return { ...libraryState, dialogs, input, openMasterPicker, tryParseMaster, offerSwitch,
    openLibrary: () => setLibraryOpen(true), closeMasterPicker, choosing: libraryOpen || !!switchRequest };
}
