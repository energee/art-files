import { useRef, useState, type RefObject } from "react";
import { ArtworkOrigins, type EditorArtwork } from "@/masterArtwork";
import type { FileBaseline, FileVersion } from "@/fileVersions";
import { saveTargetFor, type MasterSaveTarget } from "@/masters";
import { type MasterRevision, useMasterUpdates } from "@/masterUpdates";
import type { Doc } from "@/model/edit";
import type { MasterAssets } from "@/model/files";
import type { Master } from "@/model/layers";
import { useFileBaseline } from "@/useProjectSave";

interface Snapshot {
  baseline: Master;
  assets: MasterAssets;
  path: MasterSaveTarget<string> | null;
  handle: MasterSaveTarget<FileSystemFileHandle> | null;
  modified?: number;
  version?: FileBaseline;
  artwork: EditorArtwork;
  adopting: MasterAssets | null;
  origins: ArtworkOrigins;
  update: MasterRevision | null;
}

/** History owns document order. Only a master switch crosses an artwork and
 * save-target boundary; ordinary undo steps continue to share the live wells.
 * Weak keys release both snapshots as the undo stack drops the switch. */
export function useMasterSession(docRef: RefObject<Doc>) {
  const pristineMaster = useRef(docRef.current.master);
  const pristineAssets = useRef<MasterAssets>({});
  const [initialOrigins] = useState(() => new ArtworkOrigins());
  const origins = useRef(initialOrigins);
  const masterFileHandle = useRef<MasterSaveTarget<FileSystemFileHandle> | null>(null);
  const masterFilePath = useRef<MasterSaveTarget<string> | null>(null);
  const masterBaseline = useFileBaseline();
  const [savedTick, repaintMasterDirty] = useState(0);
  const [switches] = useState(() => new WeakMap<Doc, { before: Snapshot; after?: Snapshot }>());
  const generation = useRef(0);
  const adopting = useRef<MasterAssets | null>(null);
  // History snapshots need the pending assets synchronously. Save and print
  // also need a render when the last decode finishes, even on failure.
  const [isAdopting, setIsAdopting] = useState(false);
  function setAdopting(assets: MasterAssets | null) {
    adopting.current = assets;
    setIsAdopting(assets !== null);
  }
  const [update, setUpdate] = useState<MasterRevision | null>(null);
  const currentUpdate = useRef<MasterRevision | null>(null);
  const checking = useRef<MasterRevision | null>(null);
  const offerUpdate = (next: MasterRevision | null) => {
    checking.current = null;
    currentUpdate.current = next;
    setUpdate(next);
  };
  const publish = useMasterUpdates(async (revision) => {
    const id = docRef.current.master.id;
    if (id !== revision.master.id) return;
    const path = saveTargetFor(masterFilePath.current, id);
    if (path && revision.path && path !== revision.path) return;
    const handle = saveTargetFor(masterFileHandle.current, id);
    if (handle && revision.handle && handle !== revision.handle) {
      // Equal filenames in different directories are not the same binding.
      checking.current = revision;
      const same = await handle.isSameEntry(revision.handle).catch(() => false);
      if (!same || checking.current !== revision) return;
    }
    offerUpdate(revision);
  });
  function bindMasterPath(id: string, path?: string | null, modified?: number | FileVersion, bytes?: Uint8Array) {
    masterFilePath.current = path ? { id, target: path } : null;
    masterBaseline.record(path ?? null, modified, bytes);
  }
  function resetMaster(master: Master, assets: MasterAssets, path?: string, handle?: FileSystemFileHandle,
    modified?: number | FileVersion, bytes?: Uint8Array) {
    generation.current++;
    setAdopting(null);
    offerUpdate(null);
    pristineMaster.current = master;
    pristineAssets.current = assets;
    masterFileHandle.current = handle ? { id: master.id, target: handle } : null;
    bindMasterPath(master.id, path, modified, bytes);
    if (handle) masterBaseline.recordHandle(handle, bytes, typeof modified === "object" ? modified : undefined);
    repaintMasterDirty((n) => n + 1);
  }
  const snapshot = (artwork: EditorArtwork): Snapshot => ({
    baseline: pristineMaster.current, assets: pristineAssets.current,
    path: masterFilePath.current, handle: masterFileHandle.current, modified: masterBaseline.at(), version: masterBaseline.current(),
    origins: origins.current, artwork, adopting: adopting.current, update: currentUpdate.current,
  });
  function rememberSwitch(switched: Doc, previous: EditorArtwork) {
    switches.set(switched, { before: snapshot(previous) });
  }
  function crossSwitch(boundary: Doc, redo: boolean, artwork: EditorArtwork): EditorArtwork | undefined {
    const step = switches.get(boundary);
    if (!step) return;
    const destination = redo ? step.after : step.before;
    if (!destination) return;
    if (redo) step.before = snapshot(artwork);
    else step.after = snapshot(artwork);
    // A still newer save can arrive after we accepted the previous update.
    // Undo should offer the newest copy, not revive an obsolete notification.
    const newer = currentUpdate.current;
    const sameFile = destination.baseline.id === pristineMaster.current.id
      && destination.path?.target === masterFilePath.current?.target
      && destination.handle?.target === masterFileHandle.current?.target;
    const restored = destination.origins.restore(destination.artwork, artwork);
    // Never take a fresh mtime for a stale snapshot: an external edit made
    // while away must still go through the overwrite check or a new picker.
    resetMaster(destination.baseline, destination.assets);
    masterFileHandle.current = destination.handle;
    if (destination.path && (destination.version !== undefined || destination.modified !== undefined))
      bindMasterPath(destination.path.id, destination.path.target, destination.version ?? destination.modified);
    else if (destination.handle && typeof destination.version === "object")
      masterBaseline.recordHandle(destination.handle.target, undefined, destination.version);
    origins.current = destination.origins;
    setAdopting(destination.adopting);
    offerUpdate(sameFile && newer && newer.master !== destination.baseline ? newer : destination.update);
    return restored;
  }
  return { pristineMaster, pristineAssets, masterFileHandle, masterFilePath, masterBaseline,
    bindMasterPath, savedTick, repaintMasterDirty, resetMaster, origins, generation,
    update, currentUpdate, offerUpdate, publish, rememberSwitch, crossSwitch, adopting, setAdopting, isAdopting };
}
