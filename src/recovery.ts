// src/recovery.ts — crash recovery for unsaved tabs (#394). Each editor with
// unsaved work keeps a packed .label snapshot here (IndexedDB, via
// masterCache's store helper), keyed `<launch id>:<tab id>`. A clean save
// or a tab close drops its snapshot; a crash, a WebView kill or a forced
// quit leaves it behind, and the next launch offers it back (TabsShell).
// A desktop snapshot also records the file its tab was bound to, and the
// content version actually opened or saved, which canRebind checks before
// the restored tab may take the file back. A tab with unsaved master edits
// also keeps its master, since a .label only names one (#692).
// A snapshot written with SnapshotArt holds only label.json; its art sits in a
// record of its own under `<key>:art`, written when the art changes, so a pause
// after typing neither re-zips nor rewrites it (#717). Older snapshots are one
// record holding a whole .label; earlierSnapshots hands back either as that.
// Best-effort like masterCache: a failed write just means nothing to offer.
import type { FileVersion } from "@/fileVersions";
import { RECOVERY_STORE, run } from "@/masterCache";
import { joinLabel } from "@/model/files";
import { t } from "@/i18n";
import { baseName, errMsg } from "@/lib/utils";
import { notify } from "@/notify";

/** A tab's unsaved master edits as packMaster bytes: `edited` is the master
 *  the tab held, `base` the one it was last opened or saved as, which keeps
 *  the edits unsaved after a restore. Neither carries art: the snapshot's label
 *  packs every image the master names. Each does carry the imported fonts its
 *  layers name, since unpackMaster refuses a master without them. */
export type RecoveredMaster = { edited: Uint8Array; base: Uint8Array };

/** `filePath`: the desktop file the tab was bound to, if any. Optional
 *  because snapshots written before it, and every browser snapshot, have none.
 *  `fileVersion`: the content digest and mtime actually opened or saved.
 *  `fileModifiedAt`: the legacy mtime-only baseline. Kept for older snapshots,
 *  but never enough to authorize reconnecting a file.
 *  `master`: set while the master has unsaved edits; absent, and on snapshots
 *  from before it, the master reopens from disk.
 *  `splitArt`: `bytes` is a ZIP containing only label.json, with the art
 *  in a separate archive at artKey. */
export type RecoverySnapshot = {
  name: string; bytes: Uint8Array; savedAt: number; filePath?: string; fileModifiedAt?: number; fileVersion?: FileVersion;
  master?: RecoveredMaster; splitArt?: boolean;
};
/** A snapshot an earlier launch left, with the key that drops it. */
export type Recoverable = RecoverySnapshot & { key: string };

/** This launch's id: snapshots under any other id are from an earlier run. */
export const LAUNCH_ID = crypto.randomUUID();

export const recoveryKey = (tabId: number) => `${LAUNCH_ID}:${tabId}`;

// Every launch holds a Web Lock named for its id until its page goes away,
// so a second window of the browser build (same IndexedDB) can tell a live
// window's snapshots from ones a crashed launch left. The desktop app is
// single-instance; there the lock only ever covers this launch.
const LOCK_PREFIX = "labellab-launch:";
void navigator.locks?.request(LOCK_PREFIX + LAUNCH_ID, () => new Promise<never>(() => {}))
  .catch(() => {});

/** Keys whose launch is not live — the ones worth offering back. */
export const fromEarlierLaunch = (keys: readonly string[], live: readonly string[] = [LAUNCH_ID]) =>
  keys.filter((k) => !live.includes(k.slice(0, k.indexOf(":"))));

/** Launch ids still running: this one plus any window holding its lock. */
async function liveLaunches(): Promise<string[]> {
  const held = (await navigator.locks?.query().catch(() => undefined))?.held ?? [];
  return [LAUNCH_ID, ...held.flatMap((l) =>
    l.name?.startsWith(LOCK_PREFIX) ? [l.name.slice(LOCK_PREFIX.length)] : [])];
}

/** The art behind a snapshot: `ids` are compared by identity to spot a change,
 *  and `pack` builds the whole .label that is stored when they differ. */
export type SnapshotArt = { ids: readonly unknown[]; pack: () => Uint8Array };

const ART_SUFFIX = ":art";
const artKey = (key: string) => key + ART_SUFFIX;

/** Art known to be on disk for each key. Only a queued operation may read or
 *  change this: a pending put isn't evidence that another snapshot can reuse it. */
const committedArt = new Map<string, readonly unknown[]>();

// Writes run one at a time, in call order: each opens its own connection,
// so without this a snapshot still in flight could land after the drop a
// save just issued and be offered back as unsaved work.
let writes: Promise<unknown> = Promise.resolve();
const enqueue = <T>(operation: () => Promise<T>) => {
  const done = writes.then(operation, operation);
  writes = done;
  return done;
};

/** Resolves once every write issued so far has landed. */
export const recoveryWritten = () => writes;

/** Store a snapshot; false when it could not be written. */
export function keepRecovery(key: string, snap: RecoverySnapshot, art?: SnapshotArt): Promise<boolean> {
  return enqueue(async () => {
    const held = committedArt.get(key);
    let packed: Uint8Array | undefined;
    if (art && !(held?.length === art.ids.length && art.ids.every((id, i) => id === held[i]))) {
      try { packed = art.pack(); } catch { return false; } // over the size caps: leave the last snapshot
    }
    const kept = await run("readwrite", (s) => {
      if (packed) s.put(packed, artKey(key));
      return s.put(art ? { ...snap, splitArt: true } : snap, key);
    }, RECOVERY_STORE);
    if (kept === null) return false;
    if (packed && art) committedArt.set(key, art.ids);
    return true;
  });
}

/** Discard All bumps this: a snapshot timer armed before it must skip its
 *  write, or a tab that stays mounted until the app goes brings the discarded
 *  work back (#697). A later edit arms a fresh timer, so a quit that gets
 *  abandoned (a failed export, a failed update) keeps its crash protection. */
let discards = 0;
export const discardCount = () => discards;
export const noteDiscard = () => { discards += 1; };

export function dropRecovery(key: string): Promise<void> {
  return enqueue(async () => {
    committedArt.delete(key);
    await run("readwrite", (s) => {
      s.delete(artKey(key));
      return s.delete(key);
    }, RECOVERY_STORE);
  });
}

/** Snapshots an earlier launch left behind, oldest first. */
export async function earlierSnapshots(): Promise<Recoverable[]> {
  const keys = (await run("readonly", (s) => s.getAllKeys(), RECOVERY_STORE)) ?? [];
  const live = await liveLaunches();
  const offered = fromEarlierLaunch(keys.map(String), live).filter((k) => !k.endsWith(ART_SUFFIX));
  const snaps = await Promise.all(offered.map(async (key) => {
    const snap = await run<RecoverySnapshot>("readonly", (s) => s.get(key), RECOVERY_STORE);
    if (!snap?.bytes) return null;
    const art = snap.splitArt ? await run<Uint8Array>("readonly", (s) => s.get(artKey(key)), RECOVERY_STORE) : null;
    // A write that aborted can leave the label without its art record; a label
    // missing its art is not worth offering. The record stays for a later launch.
    if (snap.splitArt && !art) return null;
    try {
      return { ...snap, key, bytes: art ? joinLabel(art, snap.bytes) : snap.bytes };
    } catch (error) {
      // One damaged document must not prevent the other tabs from recovering.
      // Keep its records untouched rather than opening a label without its art.
      notify.error(t("Could not restore {{file}}. Its recovery copy has been kept.", { file: baseName(snap.name) }),
        { id: `recovery:${key}`, description: errMsg(error) });
      return null;
    }
  }));
  return snaps.filter((s) => s !== null).sort((a, b) => a.savedAt - b.savedAt);
}

/** Reconnect only the exact file last opened or saved, not the unsaved
 *  snapshot's bytes. Both content and a known mtime must match, and no open
 *  tab may hold the path. Legacy mtime-only snapshots still restore their
 *  work, but Save asks where. Unknown checks never grant an overwrite target. */
export const canRebind = (
  snap: Pick<RecoverySnapshot, "filePath" | "fileVersion">,
  version: FileVersion | null | undefined,
  openPaths: readonly string[],
) =>
  !!snap.filePath && !!snap.fileVersion?.digest && !!version?.digest
  && Number.isFinite(snap.fileVersion.modifiedAt) && snap.fileVersion.modifiedAt !== null
  && version.modifiedAt === snap.fileVersion.modifiedAt && version.digest === snap.fileVersion.digest
  && !openPaths.includes(snap.filePath);
