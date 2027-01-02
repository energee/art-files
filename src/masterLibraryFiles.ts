import { isTauri } from "@tauri-apps/api/core";
import { saveBytes } from "@/assets/io";
import { masterFilter, masterTypes, openPicker } from "@/filePickers";
import { cachedMaster, run } from "@/masterCache";
import { fileAsset, nativeExists, openThrough, readTarget, saveThrough, type FileTarget } from "@/files";
import { fileVersion } from "@/fileVersions";
import { t } from "@/i18n";
import { masterIndex, newMasterId, rememberMaster, type ResolvedMaster } from "@/masters";
import { packMaster, unpackMaster } from "@/model/files";
import type { MasterRevision } from "@/masterUpdates";
import { keepRevision, readRevision, recordReplacedMaster, type RevisionEntry } from "@/masterHistory";
import { sameBytes } from "@/model/masterAssetManifest";
import { validateMasterSave } from "@/model/masterPromotion";

// Browser handles remain session-local, just like the editor's save binding.
// A cached filename is never treated as permission to overwrite a file.
const handles = new Map<string, FileSystemFileHandle>();

function checked(bytes: Uint8Array, expectedId: string): ResolvedMaster {
  const resolved = unpackMaster(bytes);
  if (resolved.master.id !== expectedId)
    throw new Error(t("This file belongs to a different master. Choose the file with the expected master ID."));
  return resolved;
}

function options() {
  return { filter: masterFilter(), types: masterTypes(), type: "application/zip" };
}

/** Undefined requests the caller's ordinary file-input fallback. */
export async function locateLibraryMaster(id: string): Promise<ResolvedMaster | null | undefined> {
  const target = await openThrough(options());
  if (!target) return target;
  const { bytes } = await readTarget(target);
  const resolved = checked(bytes, id);
  const path = "path" in target ? target.path : target.handle.name;
  await rememberMaster(resolved.master, path, bytes, { applied: false });
  if ("handle" in target) handles.set(id, target.handle);
  return { ...resolved, ...("path" in target ? { path } : {}), version: await fileVersion(bytes, null) };
}

export async function locateLibraryFile(id: string, file: File): Promise<ResolvedMaster> {
  const { bytes, name } = await fileAsset(file);
  const resolved = checked(bytes, id);
  await rememberMaster(resolved.master, name, bytes, { applied: false });
  handles.delete(id);
  return resolved;
}

/** An independent file, including the caller's live unsaved master/assets.
 *  An existing destination is never replaced, even when it has the same ID. */
export async function duplicateLibraryMaster(source: ResolvedMaster): Promise<ResolvedMaster | null> {
  const master = { ...source.master, id: newMasterId(), name: t("{{name}} copy", { name: source.master.name }) };
  await validateMasterSave(master, source.assets);
  const bytes = packMaster(master, source.assets);
  const saved = await saveThrough(bytes, {
    ...options(), name: `${master.name.replace(/[\\/:*?"<>|]/g, "-")}.master`,
    beforeWrite: async (target) => {
      const filename = "path" in target ? target.path : target.handle.name;
      if (!/\.master$/i.test(filename)) throw new Error(t("Choose a file with the .master extension."));
      if ("path" in target) {
        if (await nativeExists(target.path)) throw new Error(t("Choose a new file. Duplicating never replaces an existing file."));
      } else if ((await target.handle.getFile()).size !== 0) {
        throw new Error(t("Choose a new file. Duplicating never replaces an existing file."));
      }
    },
  }, saveBytes);
  if (!saved) return null;
  const path = saved.target && "path" in saved.target ? saved.target.path : undefined;
  const location = path ?? saved.name;
  await rememberMaster(master, location, saved.bytes, { applied: false });
  if (saved.target && "handle" in saved.target) handles.set(master.id, saved.target.handle);
  return { master, assets: source.assets, ...(path ? { path } : {}), version: saved.version };
}

function libraryTarget(id: string): FileTarget | undefined {
  const path = masterIndex()[id]?.path;
  if (isTauri()) return path ? { path } : undefined;
  const handle = handles.get(id);
  return handle && { handle };
}

/** Only a download-only browser can restore the library copy itself.
 * Never infer permission to overwrite a real file from cached bytes. */
export async function readHistoryTarget(id: string, bound?: FileTarget) {
  const target = bound ?? libraryTarget(id);
  if (target) {
    const { name, bytes } = await readTarget(target);
    return { ...checked(bytes, id), target, name, bytes };
  }
  if (isTauri() || openPicker()) return null;
  const bytes = await cachedMaster(id);
  if (!bytes) return null;
  const resolved = checked(bytes, id);
  const name = `${resolved.master.name.replace(/[\\/:*?"<>|]/g, "-")}.master`;
  return { ...resolved, target: null, name, bytes };
}

type HistoryTarget = NonNullable<Awaited<ReturnType<typeof readHistoryTarget>>>;

export async function restoreLibraryRevision(before: HistoryTarget, entry: RevisionEntry): Promise<MasterRevision> {
  if (entry.id !== before.master.id) throw new Error(t("This file belongs to a different master. Choose the file with the expected master ID."));
  const revision = await readRevision(entry);
  await validateMasterSave(revision.master, revision.assets);
  const { target, name } = before;
  const { master, assets } = revision;
  if (!target) {
    await keepRevision(before.master, before.bytes);
    // A second browser tab may have saved during review. Test the actual
    // stored bytes and replace them in the same transaction.
    let matched = false;
    const updated = await run("readwrite", (store) => {
      const read = store.get(master.id);
      read.onsuccess = () => {
        const bytes = read.result instanceof ArrayBuffer ? new Uint8Array(read.result) : read.result;
        if (bytes && sameBytes(bytes, before.bytes)) {
          matched = true;
          store.put(revision.bytes, master.id);
        }
      };
      return read;
    });
    if (!matched) throw new Error(t("The label or master changed. Review it again."));
    if (!updated) throw new Error(t("Local master history is unavailable. Check free space and storage permissions."));
    await rememberMaster(master, name, undefined, { applied: false });
    saveBytes(revision.bytes, name, options().type);
    return { master, assets };
  }
  const verify = async () => {
    if (!sameBytes((await readTarget(target)).bytes, before.bytes))
      throw new Error(t("The label or master changed. Review it again."));
  };
  await verify();
  await keepRevision(before.master, before.bytes);
  // Storage may have yielded to another write. Do not replace a newer file,
  // even another save of the same master ID.
  const saved = await saveThrough(revision.bytes, { ...options(), name, target, beforeWrite: verify }, saveBytes);
  if (!saved) throw new Error(t("The label or master changed. Review it again."));
  await rememberMaster(master, "path" in target ? target.path : name, saved.bytes, { applied: false });
  if ("handle" in target) handles.set(master.id, target.handle);
  return { master, assets, ...target, version: saved.version };
}

/** Rename only the display name in the current file, preserving all of its
 *  other contents. Never writes a cached preview back over a newer disk copy. */
export async function renameLibraryMaster(id: string, name: string): Promise<MasterRevision | null> {
  let target = libraryTarget(id);
  if (!target) {
    const picked = await openThrough(options());
    if (picked === null) return null;
    if (!picked) throw new Error(t("Locate this master in a browser with file access to rename it in place."));
    target = picked;
  }
  const before = await readTarget(target);
  const source = checked(before.bytes, id);
  const master = { ...source.master, name: name.trim() };
  if (!master.name) throw new Error(t("Enter a master name."));
  const saved = await saveThrough(packMaster(master, source.assets), {
    ...options(), name: before.name, target,
    beforeWrite: async (destination) => {
      const latest = (await readTarget(destination)).bytes;
      if (!sameBytes(latest, before.bytes))
        throw new Error(t("This master changed while you were renaming it. Try again to use the latest file."));
      checked(latest, id);
    },
  }, saveBytes);
  if (!saved) return null;
  const nativePath = "path" in target ? target.path : undefined;
  await recordReplacedMaster(before.bytes, saved.bytes);
  await rememberMaster(master, nativePath ?? before.name, saved.bytes, { applied: false });
  if ("handle" in target) handles.set(id, target.handle);
  return { master, assets: source.assets, ...target, version: saved.version };
}
