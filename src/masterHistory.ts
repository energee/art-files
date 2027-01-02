import { strFromU8 } from "fflate";
import { nativeExists, readNativeFile, type FileTarget } from "@/files";
import { legacyJsonText, readArchiveFile, unpackArchive } from "@/labelfile";
import { t } from "@/i18n";
import { unpackMaster } from "@/model/files";
import { sameBytes } from "@/model/masterAssetManifest";
import { notify } from "@/notify";

// Separate from the resolver and crash recovery: neither an eviction nor an
// older install opening labellab v2 can make a prior revision the current one.
const STORE = "revisions";
const PER_MASTER = 10;
const TOTAL = 64;
const MAX_BYTES = 256 * 1024 * 1024;

export interface RevisionEntry {
  key: string;
  id: string;
  name: string;
  date: number;
  size: number;
}

function unavailable() {
  return new Error(t("Local master history is unavailable. Check free space and storage permissions."));
}

/** Read the small index separately from the archives. Serialize changes to
 * both in one transaction, so simultaneous tabs cannot orphan bytes and a
 * failed write never evicts the last good copy. */
function historyTransaction<T>(mode: IDBTransactionMode, start: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(unavailable());
    const open = indexedDB.open("captiva-master-history", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(unavailable());
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(STORE, mode);
        tx.onabort = () => reject(unavailable());
        const request = start(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request.result);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function masterHistory(id: string): Promise<RevisionEntry[]> {
  const entries = await historyTransaction<RevisionEntry[] | undefined>("readonly", (store) => store.get("index"));
  return entries?.filter((entry) => entry.id === id) ?? [];
}

export async function readRevision(entry: RevisionEntry) {
  const bytes = await historyTransaction<Uint8Array | undefined>("readonly", (store) => store.get(entry.key));
  if (!bytes) throw new Error(t("This revision is no longer available. Reopen history."));
  const resolved = unpackMaster(bytes);
  if (resolved.master.id !== entry.id) throw new Error(t("This file belongs to a different master. Choose the file with the expected master ID."));
  return { ...resolved, bytes };
}

/** A restore requires a committed rollback point. Ordinary saves can still
 * succeed on disk when local history is full or disabled. */
export async function keepRevision(master: { id: string; name: string }, bytes: Uint8Array): Promise<void> {
  if (bytes.byteLength > MAX_BYTES) throw unavailable();
  await historyTransaction("readwrite", (store) => {
    const index: IDBRequest<RevisionEntry[] | undefined> = store.get("index");
    index.onsuccess = () => {
      const entry = { key: crypto.randomUUID(), id: master.id, name: master.name, date: Date.now(), size: bytes.byteLength };
      let count = 1;
      let total = entry.size;
      const keep: RevisionEntry[] = [entry];
      for (const prior of index.result ?? []) {
        if ((prior.id === entry.id && ++count > PER_MASTER) || keep.length >= TOTAL || total + prior.size > MAX_BYTES) {
          store.delete(prior.key);
        } else {
          keep.push(prior);
          total += prior.size;
        }
      }
      store.add(bytes, entry.key);
      store.put(keep, "index");
    };
    return index;
  });
}

export async function clearMasterHistory(id: string): Promise<void> {
  await historyTransaction("readwrite", (store) => {
    const index: IDBRequest<RevisionEntry[] | undefined> = store.get("index");
    index.onsuccess = () => {
      const entries = index.result ?? [];
      for (const entry of entries) if (entry.id === id) store.delete(entry.key);
      store.put(entries.filter((entry) => entry.id !== id), "index");
    };
    return index;
  });
}

export async function readPreviousMaster(target: FileTarget): Promise<Uint8Array | undefined> {
  // The identity check is required even if local history is unavailable.
  if ("path" in target && !await nativeExists(target.path)) return;
  const bytes = "path" in target ? await readNativeFile(target.path) : await readArchiveFile(await target.handle.getFile());
  return bytes.length ? bytes : undefined;
}

/** Inspect the identity without inflating potentially hundreds of MiB of
 * artwork. Never mistake an unreadable or non-master file for a new one. */
export function masterIdentity(bytes: Uint8Array): { id: string; name: string } {
  let master: { id?: unknown; name?: unknown } | undefined;
  try {
    const json = legacyJsonText(bytes) ?? strFromU8(unpackArchive(bytes, (key) => key === "master.json")["master.json"]);
    master = JSON.parse(json);
  } catch { /* no usable master header */ }
  if (typeof master?.id !== "string" || !master.id || typeof master.name !== "string" || !master.name)
    throw new Error(t("Cannot identify the master in this file. Choose a new file instead."));
  return { id: master.id, name: master.name };
}

export async function recordReplacedMaster(previous: Uint8Array | undefined, next: Uint8Array | undefined,
  identity?: ReturnType<typeof masterIdentity>): Promise<void> {
  if (!previous || !next || sameBytes(previous, next)) return;
  try {
    await keepRevision(identity ?? masterIdentity(previous), previous);
  } catch {
    notify.warning(t("Master saved, but the previous version could not be kept in local history."));
  }
}
