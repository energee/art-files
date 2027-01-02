// src/masters.ts — the master library index: {id -> {name, path, lastSeen}}.
// A RESOLVER CACHE ONLY — .master files on disk are the source of truth
// (spec: Library index). resolveMasterById always consults a trusted hint
// (the exact file a label names), then the index, so a .master on disk wins
// even when its id is the shipped id; the built-in Starter master is used only
// as a last-resort fallback when nothing on disk resolves, guaranteeing a
// fresh install with an empty index still works. localStorage (per-operator
// app state, like the view toggles and settings.ts): the index describes this
// machine's filesystem. Untitled tabs call resolveDefaultMaster, then drop
// fill values and raster art in structureOnlyMaster (model/edit.ts).
//
// One localStorage key per master (ROW_PREFIX + id), not one blob: every
// window of the app shares localStorage, and a whole-index read-modify-write
// let one window's save drop the row another window had just written (#408).
// A row write touches only its own key. The pre-#408 blob (LEGACY_KEY) is
// still read, and the next write splits it into rows.
import { isTauri } from "@tauri-apps/api/core";
import type { Master } from "@/model/layers";
import { starterMaster } from "@/model/starterLayers";
import { isRecord, unpackMaster, type MasterAssets } from "@/model/files";
import { readNativeFile } from "@/files";
import { fileVersion, type FileVersion } from "@/fileVersions";
import { cacheMaster, cachedMaster, dropCachedMaster } from "@/masterCache";
import { readJson } from "@/settings";
import { errMsg } from "@/lib/utils";

export const SHIPPED_MASTER_ID = starterMaster().id;
const ROW_PREFIX = "labellab.master:";
const LEGACY_KEY = "labellab.masters";
const LAST_KEY = "labellab.lastMaster";

export interface MasterIndexEntry { name: string; path: string; lastSeen: string }

/** A stored index row, or undefined when absent, mangled, or missing a
 *  string name/path/lastSeen (skipped, not fatal — a row without a string
 *  path made hintTrusted's folderOf throw, #427). */
function asRow(v: unknown): MasterIndexEntry | undefined {
  return isRecord(v) && typeof v.name === "string" && typeof v.path === "string" && typeof v.lastSeen === "string"
    ? (v as unknown as MasterIndexEntry) : undefined;
}

/** The pre-#408 single-blob index, or {} when absent, mangled, or not an
 *  object (a blob of `null` must not break every later write). Its rows are
 *  unchecked: callers keep only those asRow accepts. */
function legacyIndex(): Record<string, unknown> {
  const blob = readJson(LEGACY_KEY);
  return isRecord(blob) ? blob : {};
}

/** One master's row, or undefined when absent or mangled. */
function indexRow(id: string): MasterIndexEntry | undefined {
  return asRow(readJson(ROW_PREFIX + id));
}

/** Every remembered master, ordered by name (then id). localStorage.key()
 *  order is the engine's hash order (WebKit) and ids are random, so neither
 *  gives the Master menu a stable, readable order. Built in a Map so an id
 *  such as "__proto__" stays an ordinary entry. */
export function masterIndex(): Record<string, MasterIndexEntry> {
  // A per-master row overrides its blob entry.
  const merged = new Map<string, MasterIndexEntry>();
  for (const [id, e] of Object.entries(legacyIndex())) {
    const row = asRow(e);
    if (row) merged.set(id, row);
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(ROW_PREFIX)) continue;
      const row = asRow(readJson(k));
      if (row) merged.set(k.slice(ROW_PREFIX.length), row);
    }
  } catch { /* no localStorage — same fallback as legacyIndex */ }
  // Sort the union, so ids from an unmigrated blob sort in with the rows.
  return Object.fromEntries([...merged].sort(([a, ea], [b, eb]) =>
    ea.name.localeCompare(eb.name) || (a < b ? -1 : a > b ? 1 : 0)));
}

/** Move pre-#408 blob rows to their own keys before a row write, so the
 *  blob can't resurrect a row that is later forgotten. A row another window
 *  already wrote is newer than the blob, so it is kept. The blob is checked
 *  before each copy: once another window has migrated it (and perhaps
 *  forgotten a row since), a missing row means forgotten, not unmigrated. */
function migrateLegacyIndex(): void {
  for (const [id, e] of Object.entries(legacyIndex())) {
    if (localStorage.getItem(LEGACY_KEY) === null) return;
    if (asRow(e) && localStorage.getItem(ROW_PREFIX + id) === null) localStorage.setItem(ROW_PREFIX + id, JSON.stringify(e));
  }
  localStorage.removeItem(LEGACY_KEY);
}

/** A fresh id for a forked master (Save Master As). A full UUID: the old
 *  8-hex-char suffix could collide, and a colliding id resolves the other
 *  master's file (#405). */
export function newMasterId(): string {
  return `master-${crypto.randomUUID()}`;
}

/** A Save Master target — a native path or an FS-Access handle — tagged
 *  with the id of the master it was opened from or saved as. */
export interface MasterSaveTarget<T> { id: string; target: T }

/** The bound target, but only when it was bound for `masterId`. The binding
 *  lives outside undo history, so undo past Open Master / a library pick /
 *  Save Master As puts another master back in the document while the binding
 *  still names the newer file — reusing it would overwrite that master's file
 *  (#78). A mismatch returns null, so Save Master asks where to write. */
export function saveTargetFor<T>(bound: MasterSaveTarget<T> | null, masterId: string): T | null {
  return bound && bound.id === masterId ? bound.target : null;
}

/** Register a master in the library index — and, when the caller has the
 *  file's `bytes`, keep them in the browser's master cache so a reload can
 *  resolve this master without a filesystem path (masterCache.ts). */
export async function rememberMaster(m: Master, path: string, bytes?: Uint8Array, opts?: { applied?: boolean }): Promise<void> {
  const applied = opts?.applied !== false;
  // Bytes first: LAST_KEY / lastSeen must not claim this master until a
  // reload can actually resolve it (void cacheMaster used to return while
  // IndexedDB was still empty, and the next launch fell back to the shipped master).
  if (bytes) await cacheMaster(m.id, bytes);
  // A failed migration leaves the blob in place, so masterIndex still lists
  // it; this master's own row is still attempted below.
  try { migrateLegacyIndex(); } catch { /* no localStorage / quota exceeded */ }
  const cur = indexRow(m.id) ?? asRow(legacyIndex()[m.id]);
  // An apply that has no filesystem path (a library pick of the shipped
  // master, a browser handle whose name we already stored) must not wipe a
  // real path from an earlier Open/Save. Resolving a .label is not an apply:
  // keep lastSeen so it cannot steal the next untitled document.
  const row: MasterIndexEntry = {
    name: m.name,
    path: path || cur?.path || "",
    lastSeen: applied ? new Date().toISOString() : (cur?.lastSeen ?? ""),
  };
  // Guarded like retireIndexRow: Save Master's commit awaits this after the
  // file is already written, and Open Master / library picks / readMasterAt
  // await it mid-flow, so a full or missing localStorage must not fail any of
  // them (#407). The index is a resolver cache; losing one write only costs a
  // re-locate later. Each write has its own guard: the index can outgrow the
  // quota while the short LAST_KEY still fits, and the last-applied master
  // should stay pinned for the next launch.
  try {
    localStorage.setItem(ROW_PREFIX + m.id, JSON.stringify(row));
  } catch { /* no localStorage / quota exceeded — same fallback as masterIndex */ }
  if (applied) {
    try {
      localStorage.setItem(LAST_KEY, m.id);
    } catch { /* no localStorage / quota exceeded */ }
  }
}

/** The master this operator last opened, saved, or picked — LAST_KEY when
 *  this session has applied one, otherwise the index entry with the latest
 *  lastSeen (so a library built before LAST_KEY still restores). Fresh
 *  install: the shipped id. */
function lastMasterId(): string {
  try {
    const stored = localStorage.getItem(LAST_KEY);
    if (stored) return stored;
  } catch { /* no localStorage — same fallback as masterIndex */ }
  let bestId = "";
  let bestSeen = "";
  for (const [id, e] of Object.entries(masterIndex())) {
    if (e.lastSeen > bestSeen) {
      bestSeen = e.lastSeen;
      bestId = id;
    }
  }
  // No pin needed: a resolve-only rememberMaster never bumps lastSeen, so
  // this fallback is stable until the next apply writes LAST_KEY.
  return bestId || SHIPPED_MASTER_ID;
}

/** A resolved master with its template assets — what unpackMaster returns
 *  (a legacy JSON master resolves with empty assets; a v1 file is refused,
 *  see model/files.ts). `path` is the native file it was read
 *  from, when it was read from one: the tab binds Save Master and the saved
 *  label's masterHint to that file, not to the index row for the id (#405). */
export type ResolvedMaster = { master: Master; assets: MasterAssets; path?: string; version?: FileVersion };

/** Read and parse the .master at `path`, without touching the library.
 *  `onGone` runs when the OS says the file (or a folder on its path) does
 *  not exist — "(os error 2)"/"(os error 3)" from tauri-plugin-fs — as
 *  opposed to a refused or corrupt read, which may succeed another time. */
async function readMasterFile(path: string, onGone?: () => void): Promise<{ resolved: ResolvedMaster; bytes: Uint8Array } | null> {
  if (!isTauri()) return null; // browser: no filesystem paths to read
  try {
    const bytes = await readNativeFile(path); // ZIP or legacy JSON
    const version = await fileVersion(bytes, null);
    return { resolved: { ...unpackMaster(bytes), path, version }, bytes };
  } catch (err) {
    if (/\(os error [23]\)/.test(errMsg(err))) onGone?.();
    return null; // moved/deleted/corrupt — the caller falls through
  }
}

/** readMasterFile, then register the file in the library index and cache. */
async function readMasterAt(path: string, onGone?: () => void): Promise<ResolvedMaster | null> {
  const f = await readMasterFile(path, onGone);
  if (f) await rememberMaster(f.resolved.master, path, f.bytes, { applied: false });
  return f?.resolved ?? null;
}

/** Path segments with `/` separators; an absolute posix path starts with "". */
const segmentsOf = (p: string): string[] => p.replace(/\\/g, "/").split("/");

/** Folder of a native path with `/` separators; "" for a bare name. */
const folderOf = (p: string): string => segmentsOf(p).slice(0, -1).join("/");

/** The masterHint a .label saved at `labelPath` stores for the master file at
 *  `masterPath`: relative to the label's folder (`./x.master`,
 *  `../lib/x.master`), so a shared label carries no absolute path or username
 *  (#428). The `./` keeps it apart from a bare browser file name, which
 *  hintPath leaves unresolved. Undefined when the two share nothing but the
 *  root or drive (another drive, or a path that would climb to the root and
 *  back down through the user's folders). A bare name (a browser file) is
 *  kept as is, and so is the full path when there is no label path — a
 *  crash-recovery snapshot, which never leaves this machine. */
export function labelRelativeHint(masterPath: string | undefined, labelPath?: string): string | undefined {
  if (!masterPath || !labelPath) return masterPath;
  const to = segmentsOf(masterPath);
  if (to.length === 1) return masterPath;
  const from = segmentsOf(labelPath).slice(0, -1);
  // Drive letters compare case-insensitively: a dialog may return `c:`.
  if (!from.length || from[0].toLowerCase() !== to[0].toLowerCase()) return undefined;
  let common = 1;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
  if (common === 1) return undefined;
  const up = from.length - common;
  return [...(up ? Array(up).fill("..") : ["."]), ...to.slice(common)].join("/");
}

/** A .label's masterHint as a full path: a label-relative hint (what Save
 *  writes since #428) joined to the folder of `labelPath`, in that path's
 *  separator. An absolute hint (older saves), a bare name with no separator
 *  (a browser file name, never a path beside this label), or one with no
 *  label path to resolve against or that climbs above the root, is returned
 *  unchanged — hintTrusted then decides whether it may be read. */
export function hintPath(hint: string, labelPath?: string): string {
  if (!labelPath || !/[\\/]/.test(hint) || /^([\\/]|[A-Za-z]:)/.test(hint)) return hint;
  const out = segmentsOf(labelPath).slice(0, -1);
  if (!out.length) return hint;
  for (const s of segmentsOf(hint)) {
    if (s === "..") {
      if (out.length <= 1) return hint;
      out.pop();
    } else if (s !== "." && s !== "") out.push(s);
  }
  return out.join(labelPath.includes("\\") && !labelPath.includes("/") ? "\\" : "/");
}

/** Whether a `.label`'s masterHint may be read. A .label is shared, so the
 *  hint is untrusted: it is read only when it sits lexically inside the
 *  label's own folder (`labelPath`) or the folder of a master already in the
 *  library — no `..` segments, either separator. Anything else falls through
 *  to the cache and the shipped fixture. */
export function hintTrusted(hint: string, labelPath?: string): boolean {
  const parts = segmentsOf(hint);
  if (parts.includes("..")) return false;
  const h = parts.join("/");
  const roots = Object.values(masterIndex()).map((e) => folderOf(e.path));
  if (labelPath) roots.push(folderOf(labelPath));
  return roots.some((root) => root !== "" && h.startsWith(root + "/"));
}

/** Take `id` off this computer's library. The .master file is left where it
 *  is; the index row and the remembered bytes are dropped. A new tab stops
 *  reopening this id: it reopens `replacementId` when the file at its path now
 *  holds that id (Save Master As over the same path), otherwise nothing. */
export async function forgetMaster(id: string, replacementId?: string): Promise<void> {
  retireIndexRow(id, replacementId);
  await dropCachedMaster(id);
}

/** The picker's Remove: forgetMaster, but first keep what it drops — the
 *  index row, the last-master key and the remembered bytes — and return an
 *  undo that puts all three back (#402). The .master file is never touched,
 *  so undo is only ever restoring this computer's bookkeeping. A late undo
 *  yields to what happened since: a master re-added in the meantime keeps
 *  its newer row and bytes, and a master applied since keeps the last key. */
export async function removeFromLibrary(id: string): Promise<() => Promise<void>> {
  // Restoring the row also restores its place: masterIndex sorts by name.
  const row = masterIndex()[id];
  let wasLast = false;
  try { wasLast = localStorage.getItem(LAST_KEY) === id; } catch { /* no localStorage */ }
  const bytes = await cachedMaster(id);
  await forgetMaster(id);
  return async () => {
    if (masterIndex()[id]) return; // re-added since: that copy is newer
    if (bytes) await cacheMaster(id, bytes);
    // Checked again: a re-add can land while the bytes are being written.
    if (masterIndex()[id]) return;
    try {
      if (row) localStorage.setItem(ROW_PREFIX + id, JSON.stringify(row));
      // Removal cleared the key, so a set key means a master applied since.
      if (wasLast && !localStorage.getItem(LAST_KEY)) localStorage.setItem(LAST_KEY, id);
    } catch { /* no localStorage — same fallback as masterIndex */ }
  };
}

/** forgetMaster without the remembered bytes: drops the index row and repoints
 *  the last-master key. */
function retireIndexRow(id: string, replacementId?: string): void {
  try {
    migrateLegacyIndex();
    localStorage.removeItem(ROW_PREFIX + id);
    if (localStorage.getItem(LAST_KEY) === id) {
      if (replacementId) localStorage.setItem(LAST_KEY, replacementId);
      else localStorage.removeItem(LAST_KEY);
    }
  } catch { /* no localStorage — same fallback as masterIndex */ }
}

/** `labelPath` is the native path of the .label being opened, when there is
 *  one — it widens where `hint` may be read (hintTrusted).
 *
 *  `followReplacement`: a label open. A file holding `id` wins, the hint's
 *  first. When none does, the file at the hint (or, when that is the indexed
 *  path, the file the index named) is followed even though its id changed.
 *  When no such file can be read, the remembered copy of the id stands in. A
 *  library pick passes false and gets null instead of a different master. */
async function resolveMaster(
  id: string, hint: string | undefined, labelPath: string | undefined, followReplacement: boolean,
): Promise<ResolvedMaster | null> {
  // The trusted hint is read before the index: it names the exact file this
  // label was saved against, while the index keeps one path per id, so two
  // files that share an id (a shipped master edited on two machines, legacy
  // short fork ids that collided — #405) would otherwise open the wrong one.
  // The returned `path` binds the tab to that file. The hint's file joins the
  // library only when the library has no readable file for its id: a shared
  // label must not take over the operator's entry or its remembered bytes,
  // and two labels sharing an id must not flip the row between their files on
  // every open. A row whose file was moved, deleted, or now holds another id
  // is repaired to the hint, as it was when the index was read first.
  if (hint) hint = hintPath(hint, labelPath);
  const indexPath = masterIndex()[id]?.path ?? "";
  const hinted = hint && hintTrusted(hint, labelPath) && hint !== indexPath ? hint : "";
  const hintRead = hinted ? await readMasterFile(hinted) : null;
  const hintFile = hintRead?.resolved ?? null;
  const adoptHint = async () => {
    if (!hintRead) return;
    const hid = hintRead.resolved.master.id;
    const row = masterIndex()[hid]?.path;
    if (row && (await readMasterFile(row))?.resolved.master.id === hid) return;
    await rememberMaster(hintRead.resolved.master, hinted, hintRead.bytes, { applied: false });
  };
  if (hintFile?.master.id === id) {
    await adoptHint();
    return hintFile;
  }

  let indexGone = false;
  const indexFile = indexPath ? await readMasterAt(indexPath, () => { indexGone = true; }) : null;
  if (indexFile?.master.id === id) return indexFile;

  // Any file read here holds a different id: the early returns took the match.
  // A label open follows the file it named. Otherwise the remembered bytes
  // stand in for a file that could not be read (a browser has no path, a
  // desktop read can fail: scope, a moved file) — without this a reload
  // swapped the template for the shipped fixture. They outlive the
  // stale index row that is retired. A library pick does not
  // fall back once a file was read: the cache would be the previous copy of
  // the id that file replaced.
  const named = followReplacement ? hintFile ?? (!hint || hint === indexPath ? indexFile : null) : null;
  const held = !named && (followReplacement || (!indexFile && !hintFile)) ? await cachedMaster(id) : null;
  // A remembered copy is about to stand in, so it stays for the next open.
  if (indexFile) await (held ? retireIndexRow : forgetMaster)(id, indexFile.master.id);
  // A library pick (id alone, no hint) of a row whose file no longer exists,
  // with no remembered copy to stand in, names a master that can never open:
  // drop it rather than list it forever. Only on a pick, which reports the
  // failure: a label open or the launch-time default must not silently drop
  // a row whose volume or share just isn't mounted yet. With no hint and no
  // index file, `held` was looked up, so null means nothing is remembered.
  else if (indexGone && !followReplacement && !hint && !held) retireIndexRow(id);
  if (named && named === hintFile) await adoptHint();
  if (named) return named;
  if (held) {
    try {
      const r = unpackMaster(held);
      if (r.master.id === id) return r;
    } catch { /* a stale or truncated entry falls through to the fixture */ }
  }
  // Fall back to the built-in Starter master only when nothing on disk resolved —
  // guarantees a fresh install with an empty index still works, without
  // letting the shipped id short-circuit a registered .master on disk.
  if (id === SHIPPED_MASTER_ID) return { master: starterMaster(), assets: {} };
  return null;
}

/** A read-only library preview. Unlike the open/label resolver, this never
 *  repairs, registers or removes entries, and never prompts for a missing file.
 *  Cache previews deliberately carry no path: their bytes are not proof that
 *  the file at a remembered location still contains this master. */
export interface LibraryMasterInspection {
  resolved: ResolvedMaster | null;
  source: "file" | "cache" | "built-in" | "missing";
}

export async function inspectLibraryMaster(id: string): Promise<LibraryMasterInspection> {
  const path = masterIndex()[id]?.path;
  if (path) {
    const file = await readMasterFile(path);
    if (file) {
      if (file.resolved.master.id === id) return { resolved: file.resolved, source: "file" };
      return { resolved: null, source: "missing" };
    }
  }
  const bytes = await cachedMaster(id);
  if (bytes) {
    try {
      const resolved = unpackMaster(bytes);
      if (resolved.master.id === id) return { resolved, source: "cache" };
    } catch { /* unavailable preview, not a reason to discard the library row */ }
  }
  if (id === SHIPPED_MASTER_ID) return { resolved: { master: starterMaster(), assets: {} }, source: "built-in" };
  return { resolved: null, source: "missing" };
}

export function resolveMasterById(id: string, hint?: string, labelPath?: string): Promise<ResolvedMaster | null> {
  return resolveMaster(id, hint, labelPath, false);
}

/** The master a `.label` opens against. Same as resolveMasterById when the
 *  file's id still matches. When that file was saved again under a new id,
 *  follow the file so the label keeps the template that is on disk. */
export function resolveLabelMaster(id: string, hint?: string, labelPath?: string): Promise<ResolvedMaster | null> {
  return resolveMaster(id, hint, labelPath, true);
}

/** The last-applied master an untitled tab starts from, before
 *  structureOnlyMaster drops fill values and raster art. Follows the file when
 *  it was saved again under a new id, so a restart shows the master on disk.
 *  Falls back to the shipped Starter master when the last-applied id cannot
 *  be resolved. */
export async function resolveDefaultMaster(): Promise<ResolvedMaster> {
  return (await resolveLabelMaster(lastMasterId())) ?? { master: starterMaster(), assets: {} };
}
