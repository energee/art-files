import { isTauri } from "@tauri-apps/api/core";
import type { DirEntry, FileInfo } from "@tauri-apps/plugin-fs";
import { isAbort, labelFilter, openPicker, savePicker, writeHandle } from "./filePickers";
import { fileVersion, type FileBaseline, type FileVersion } from "@/fileVersions";
import { t } from "@/i18n";
import { baseName, errMsg } from "@/lib/utils";
import { COARSE } from "@/usePhoneLayout";
import { saveArtifactPath } from "@/saveArtifacts";
import { acquireSaveLock } from "@/nativeSaveLock";
// files.ts — native desktop file-dialog and file I/O boundary. All
// @tauri-apps/plugin-* imports stay here so the app's native surface is
// visible in one place. Open and save both live here; the capability
// scope allows reading, writing, renaming and removing .label and .master
// paths, reading picked fonts and ICC profiles, plus writing an export pair's
// `-mask.pdf`/`-mask.psd` beside the art file and checking whether a stale
// `-mask.pdf` sits beside a print PDF.

/** Read a file's bytes through Tauri's fs plugin — the read half of this
 *  boundary. The capability scope (src-tauri/capabilities/default.json)
 *  limits reads to .label, .master, .ttf and .otf paths (including inside hidden folders:
 *  tauri.conf.json sets plugins.fs.requireLiteralLeadingDot false). */
export async function readNativeFile(path: string): Promise<Uint8Array> {
  const { readFile } = await import("@tauri-apps/plugin-fs");
  return readFile(path);
}

/** Directory operations have no permanent filesystem glob. Their scope comes
 * only from the explicit recursive directory dialog used by usage review. */
export async function openNativeDirectory(title: string): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({ directory: true, recursive: true, multiple: false, canCreateDirectories: false, title });
  return typeof selected === "string" ? selected : null;
}

export async function readNativeDirectory(path: string): Promise<DirEntry[]> {
  const { readDir } = await import("@tauri-apps/plugin-fs");
  return readDir(path);
}

/** Unlike stat, lstat describes the link itself so scans can refuse it. */
export async function nativeLinkInfo(path: string): Promise<FileInfo> {
  const { lstat } = await import("@tauri-apps/plugin-fs");
  return lstat(path);
}

/** When a desktop file was last written (ms since the epoch), or null when it
 *  no longer exists. Crash recovery records it when a tab binds or saves a
 *  file, and rebinds a restored tab only to a file still carrying that mtime
 *  (useProjectSave, recovery.ts canRebind). Scoped by
 *  fs:allow-stat in src-tauri/capabilities/default.json. */
export async function nativeModifiedAt(path: string): Promise<number | null> {
  const { exists, stat } = await import("@tauri-apps/plugin-fs");
  if (!await exists(path)) return null;
  return (await stat(path)).mtime?.getTime() ?? null;
}

export async function targetVersion(target: FileTarget): Promise<FileVersion | null> {
  if ("path" in target) {
    if (!await nativeExists(target.path)) return null;
    return fileVersion(await readNativeFile(target.path), await nativeModifiedAt(target.path));
  }
  const file = await target.handle.getFile();
  return fileVersion(new Uint8Array(await file.arrayBuffer()), file.lastModified);
}

function sameVersion(a: FileVersion | null, b: FileVersion | null): boolean {
  return a === b || !!a && !!b && a.digest === b.digest
    && (a.modifiedAt === null || b.modifiedAt === null || a.modifiedAt === b.modifiedAt);
}

function destinationChanged(): Error {
  return new Error(t("The destination changed during review. Choose the file again."));
}

/** What a Save does with a bound file that may have changed under it. */
type OverwriteChoice = "overwrite" | "save-as" | "cancel";

/** Before a Save rewrites `path` in place, compare it with `seen`, the mtime
 *  this tab last read or wrote. Tabs hold their own copy of a master, and a
 *  sync tool can rewrite a label, so a blind write would erase that work
 *  (#682). A missing file has nothing to protect. A failed stat must stop
 *  the save: write access does not prove that newer work is safe to replace.
 *
 *  A native alert, so it can sit over the close prompt's Save without two
 *  modals fighting for focus. NSAlert's first button answers Return, so that
 *  is Save As; Overwrite is never the accidental choice. A custom button
 *  returns its label, and anything else means cancel. */
export async function confirmOverwrite(path: string, seen: FileBaseline): Promise<{ choice: OverwriteChoice; version: FileVersion | null }> {
  const now = await targetVersion({ path }).catch((error: unknown) => {
    throw new Error(t("Could not check whether {{file}} changed. Restore access or use Save As to save a separate copy. {{error}}", {
      file: baseName(path), error: errMsg(error),
    }));
  });
  const unchanged = typeof seen === "number" ? now?.modifiedAt === seen
    : seen !== undefined && sameVersion(now, seen);
  if (now === null || unchanged) return { choice: "overwrite", version: now };
  const saveAs = t("Save As…");
  const overwrite = t("Overwrite");
  const answer = await (await import("@tauri-apps/plugin-dialog")).message(
    t("Another tab or app changed it after you opened it. Overwriting replaces those changes."),
    {
      title: t("{{file}} has changed", { file: baseName(path) }), kind: "warning",
      buttons: { yes: saveAs, no: overwrite, cancel: t("Cancel") },
    },
  );
  if (answer === overwrite) {
    // An alert can remain open while a sync tool or another window saves.
    // The approval covers the version shown, never a later replacement.
    if (!sameVersion(now, await targetVersion({ path }))) throw destinationChanged();
    return { choice: "overwrite", version: now };
  }
  return { choice: answer === saveAs ? "save-as" : "cancel", version: now };
}

/** Whether a desktop file exists. Scoped by fs:allow-exists (.label, .master
 *  and an export's `-mask.pdf`) in src-tauri/capabilities/default.json. */
export async function nativeExists(path: string): Promise<boolean> {
  const { exists } = await import("@tauri-apps/plugin-fs");
  return exists(path);
}

type Filter = { name: string; extensions: string[] };

/** Open a native file dialog and return the selected path, or with
 *  `multiple` every selected path. Null is an ordinary cancellation,
 *  matching saveThrough. */
export async function openNativeFile(options: { filter: Filter; multiple?: false }): Promise<string | null>;
export async function openNativeFile(options: { filter: Filter; multiple: true }): Promise<string[] | null>;
export async function openNativeFile(options: { filter: Filter; multiple?: boolean }): Promise<string | string[] | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const multiple = options.multiple ?? false;
  const selected = await open({ multiple, filters: [options.filter] });
  if (multiple) return Array.isArray(selected) && selected.length ? selected : null;
  return typeof selected === "string" ? selected : null;
}

/** A reusable save destination; downloads deliberately have no destination. */
export type FileTarget = { path: string } | { handle: FileSystemFileHandle };
type FileOptions = {
  filter: Filter;
  types: { description: string; accept: Record<string, string[]> }[];
};

/** Null means cancelled; undefined means use the caller's file-input fallback.
 *  With `multiple` the user may pick several files, and every one comes back.
 *  On a touch screen the browser picker is given no `types`: a phone's picker
 *  filters by MIME type and can grey out a .label or .master it has no type
 *  for. The loaders refuse a wrong file with a message. */
export async function openThrough(options: FileOptions & { multiple?: false }): Promise<FileTarget | null | undefined>;
export async function openThrough(options: FileOptions & { multiple: true }): Promise<FileTarget[] | null | undefined>;
export async function openThrough(options: FileOptions & { multiple?: boolean }): Promise<FileTarget | FileTarget[] | null | undefined> {
  try {
    let targets: FileTarget[];
    if (isTauri()) {
      const picked = options.multiple
        ? await openNativeFile({ filter: options.filter, multiple: true })
        : await openNativeFile({ filter: options.filter });
      targets = [picked ?? []].flat().map((path) => ({ path }));
    } else {
      const pick = openPicker();
      if (!pick) return undefined;
      const handles = await pick({
        ...window.matchMedia(COARSE).matches ? {} : { types: options.types },
        ...options.multiple ? { multiple: true } : {},
      });
      targets = handles.map((handle) => ({ handle }));
    }
    if (!targets.length) return null;
    return options.multiple ? targets : targets[0];
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
}

/** A picked file's name and bytes: read by path on desktop (within the read
 *  scope in src-tauri/capabilities/default.json) or from the browser handle. */
export async function readTarget(target: FileTarget): Promise<{ name: string; bytes: Uint8Array }> {
  if ("path" in target) return { name: baseName(target.path), bytes: await readNativeFile(target.path) };
  return fileAsset(await target.handle.getFile());
}

/** A browser File's name and bytes. */
export async function fileAsset(file: File): Promise<{ name: string; bytes: Uint8Array }> {
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}

/** Choose once, build bytes with the chosen name, and write once. Cancellation
 *  is null; a browser picker that fails to open downloads instead, but write
 *  failures always propagate rather than becoming downloads.
 *  On desktop a dialog-chosen path is writable because the dialog plugin adds
 *  it to the runtime scope for the rest of the session (so a remembered
 *  export path can be rewritten); a reused `target.path` (Finder/argv opens,
 *  remembered masters), an export pair's mask beside its art file, and the
 *  document helpers are writable through the globs in
 *  src-tauri/capabilities/default.json. An export lease grants its one staged
 *  sibling only after checking the chosen destination. Dynamic imports keep both plugins out
 *  of the browser's initial chunk. */
export async function saveThrough(
  content: Uint8Array | ((name: string) => Uint8Array),
  options: FileOptions & {
    name: string;
    type: string;
    target?: FileTarget | null;
    /** Exact version approved/read by the caller. Null means a new file.
     *  Checked again under the writer lock and immediately before commit. */
    expectedVersion?: FileVersion | null;
    /** The dialog-chosen art file authorizing this pair's exact mask sibling. */
    pairedWith?: string;
    /** Return false to cancel after inspecting the destination. Errors
     *  abort the save, never falling back to a download. */
    beforeWrite?: (target: FileTarget) => Promise<void | boolean>;
  },
  download: (bytes: Uint8Array, name: string, type: string) => void,
): Promise<{ name: string; bytes: Uint8Array; target?: FileTarget; version?: FileVersion } | null> {
  let target: FileTarget | undefined;
  let name = options.name;
  try {
    if (isTauri()) {
      const path = options.target && "path" in options.target ? options.target.path
        : await (await import("@tauri-apps/plugin-dialog")).save({ defaultPath: name, filters: [options.filter] });
      if (!path) return null;
      target = { path }; name = path;
    } else {
      const pick = savePicker();
      const existing = options.target && "handle" in options.target ? options.target.handle : undefined;
      // A picker that refuses for any reason but cancel (e.g. SecurityError
      // once a long export build outlives Chrome's user-activation window)
      // falls through to a download, as the old export path did.
      const handle = existing ?? await pick?.({ suggestedName: name, types: options.types })
        .catch((error: unknown) => { if (isAbort(error)) throw error; });
      if (handle) { target = { handle }; name = handle.name; }
    }
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
  // AbortError means cancellation only while choosing a destination. A
  // browser can also reject createWritable or the write with AbortError.
  const bytes = typeof content === "function" ? content(name) : content;
  let version: FileVersion | undefined;
  try {
    if (target && "path" in target) {
      const destination = target;
      const saved = await withNativeWriter(destination.path, async (sync, temp) => {
        // The native lease checks an export's destination and grants only its
        // staged sibling before any export filesystem operation can run.
        const expected = options.expectedVersion === undefined ? await targetVersion(destination) : options.expectedVersion;
        const verify = async () => {
          if (!sameVersion(expected, await targetVersion(destination))) throw destinationChanged();
        };
        await verify();
        if (await options.beforeWrite?.(destination) === false) return false;
        version = await writeNativeAtomic(destination.path, bytes, verify, sync, temp, /\.(label|master)$/i.test(name));
        return true;
      }, options.pairedWith);
      if (!saved) return null;
    } else if (target && /\.(label|master)$/i.test(name)) {
      const destination = target;
      const expected = options.expectedVersion === undefined ? await targetVersion(destination) : options.expectedVersion;
      const verify = async () => {
        if (!sameVersion(expected, await targetVersion(destination))) throw destinationChanged();
      };
      const write = async () => {
        await verify();
        if (await options.beforeWrite?.(destination) === false) return false;
        // Review/cancellation must not request write permission or open a
        // stream. Revalidate AFTER acquiring the exclusive stream as well.
        await writeHandle(destination.handle, bytes, verify, verify);
        version = await fileVersion(bytes, (await destination.handle.getFile()).lastModified);
        return true;
      };
      // Handles have no stable path key. One origin-wide document lock
      // covers different handle objects/windows, including browsers that
      // predate createWritable's exclusive mode and ignore that option.
      const saved = typeof navigator !== "undefined" && navigator.locks
        ? await navigator.locks.request("label-lab:document-save", write) : await write();
      if (!saved) return null;
    } else {
      if (target && await options.beforeWrite?.(target) === false) return null;
      if (target) await writeHandle(target.handle, bytes);
      else download(bytes, name, options.type);
    }
  } catch (error) {
    const detail = errMsg(error);
    if ((error instanceof DOMException && error.name === "QuotaExceededError") || /ENOSPC|no space left|disk full/i.test(detail)) {
      throw new Error(t("Storage is full. Free space or use Save As to choose another drive. Your edits are still open. {{error}}", { error: detail }));
    }
    if ((error instanceof DOMException && error.name === "NotAllowedError") || /EACCES|EPERM|permission denied|access denied/i.test(detail)) {
      throw new Error(t("Write access was denied. Restore permission or use Save As to choose another location. Your edits are still open. {{error}}", { error: detail }));
    }
    throw error;
  }
  return { name, bytes, target, ...version && { version } };
}

/** Usage repair creates a sibling only. Exclusive creation protects existing
 * labels, including the source, from a stale picker or an overwrite choice.
 * Build after the dialog so callers can recheck reviewed bytes before writing. */
export async function saveNativeLabelCopy(name: string, build: () => Promise<Uint8Array>): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({ defaultPath: name, filters: [labelFilter()] });
  if (!path) return null;
  const normalized = (value: string) => {
    const slashes = value.replace(/\\/g, "/");
    return /^(?:[a-z]:|\/\/)/i.test(slashes) ? slashes.toLowerCase() : slashes;
  };
  const parent = (value: string) => normalized(value.slice(0, Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"))));
  if (!/\.label$/i.test(path) || parent(path) !== parent(name)) {
    throw new Error(t("Save the repaired copy as a new .label in the original label folder."));
  }
  const bytes = await build();
  return withNativeWriter(path, async () => {
    await (await import("@tauri-apps/plugin-fs")).writeFile(path, bytes, { createNew: true });
    return path;
  });
}

export class SaveBusy extends Error {
  async offerCopy(): Promise<boolean> {
    const copy = t("Save As…");
    const answer = await (await import("@tauri-apps/plugin-dialog")).message(this.message, {
      kind: "warning", buttons: { ok: copy, cancel: t("Cancel") },
    });
    return answer === copy;
  }
}

/** Never infer abandonment from age. The native process holds an OS lock
 * through the prompt, version recheck, write and rename. */
async function withNativeWriter<T>(path: string,
  write: (sync: (temp: string) => Promise<void>, temp: string) => Promise<T>, pairedWith?: string): Promise<T | null> {
  const temp = saveArtifactPath(path, crypto.randomUUID());
  const lease = await acquireSaveLock(saveArtifactPath(path, "lock"), temp, pairedWith);
  const file = baseName(path);
  if (!lease) throw new SaveBusy(t("Another save may be using {{file}}. Wait for it to finish or use Save As to keep a separate copy.", { file }));
  try {
    if (lease.interrupted) {
      const resume = t("Resume save");
      const answer = await (await import("@tauri-apps/plugin-dialog")).message(
        t("An earlier save of {{file}} was interrupted. Save your current edits? Captiva will check the original again before replacing it.", { file }),
        { kind: "warning", buttons: { ok: resume, cancel: t("Cancel") } },
      );
      if (answer !== resume) return null;
    }
    return await write(lease.sync, temp);
  } finally {
    try { await lease.lock.close(); } catch { /* A committed file must not be reported as a failed write. */ }
  }
}

/** Write `bytes` beside `path` as `<stem>.saving-<random>.<ext>`, then rename
 *  it over `path`, so a crash or full disk mid-write never truncates the
 *  only copy. Flush the staged bytes before replacement so delayed storage
 *  errors also leave the original untouched. This does not guarantee survival
 *  of power loss or storage hardware failure. Document temps keep their existing
 *  extension scope; export leases grant only their exact staged sibling. The random suffix plus
 *  `createNew` (O_EXCL) means a pre-planted
 *  file or symlink at the temp path fails the open instead of being
 *  followed. Only a successful exclusive open establishes ownership:
 *  cleanup must never delete a colliding file. */
async function writeNativeAtomic(path: string, bytes: Uint8Array, verify: () => Promise<void>,
  sync: (temp: string) => Promise<void>, temp: string, recordVersion: boolean): Promise<FileVersion | undefined> {
  const { open, rename, remove, stat } = await import("@tauri-apps/plugin-fs");
  const file = await open(temp, { write: true, createNew: true });
  let closed = false;
  try {
    let at = 0;
    while (at < bytes.length) {
      const written = await file.write(bytes.subarray(at));
      if (written <= 0 || written > bytes.length - at) {
        throw new Error(t("The file write stopped before all bytes were saved. Try again or use Save As."));
      }
      at += written;
    }
    await file.close();
    closed = true;
    await sync(temp);
    // Capture OUR baseline before the rename releases the destination to
    // another writer; a later stat(path) can accidentally adopt their save.
    const version = recordVersion ? await fileVersion(bytes, (await stat(temp)).mtime?.getTime() ?? null) : undefined;
    await verify();
    await rename(temp, path);
    return version;
  } catch (error) {
    if (!closed) {
      try { await file.close(); } catch { /* preserve the write or close failure */ }
    }
    try { await remove(temp); } catch { /* cleanup is best effort */ }
    throw error;
  }
}
