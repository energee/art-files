import { isTauri } from "@tauri-apps/api/core";
import { isAbort, openPicker, savePicker, writeHandle } from "./filePickers";
import { t } from "@/i18n";
import { baseName } from "@/lib/utils";
import { COARSE } from "@/usePhoneLayout";
// files.ts — native desktop file-dialog and file I/O boundary. All
// @tauri-apps/plugin-* imports stay here so the app's native surface is
// visible in one place. Open and save both live here; the capability
// scope allows reading, writing, renaming and removing .label and .master
// paths, reading picked .ttf/.otf fonts (Import Font…) (rename/remove serve the atomic save), plus writing an export pair's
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

/** What a Save does with a bound file that may have changed under it. */
type OverwriteChoice = "overwrite" | "save-as" | "cancel";

/** Before a Save rewrites `path` in place, compare it with `seen`, the mtime
 *  this tab last read or wrote. Tabs hold their own copy of a master, and a
 *  sync tool can rewrite a label, so a blind write would erase that work
 *  (#682). With no baseline, a missing file or a failed stat there is nothing
 *  to protect, and any real problem surfaces in the write.
 *
 *  A native alert, so it can sit over the close prompt's Save without two
 *  modals fighting for focus. NSAlert's first button answers Return, so that
 *  is Save As; Overwrite is never the accidental choice. A custom button
 *  returns its label, and anything else means cancel. */
export async function confirmOverwrite(path: string, seen: number | undefined): Promise<OverwriteChoice> {
  if (seen === undefined) return "overwrite";
  const now = await nativeModifiedAt(path).catch(() => null);
  if (now === null || now === seen) return "overwrite";
  const saveAs = t("Save As…");
  const overwrite = t("Overwrite");
  const answer = await (await import("@tauri-apps/plugin-dialog")).message(
    t("Another tab or app changed it after you opened it. Overwriting replaces those changes."),
    {
      title: t("{{file}} has changed", { file: baseName(path) }), kind: "warning",
      buttons: { yes: saveAs, no: overwrite, cancel: t("Cancel") },
    },
  );
  if (answer === overwrite) return "overwrite";
  return answer === saveAs ? "save-as" : "cancel";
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
 *  atomic-save temp beside a .label/.master are writable only through the
 *  globs in
 *  src-tauri/capabilities/default.json. Dynamic imports keep both plugins out
 *  of the browser's initial chunk. */
export async function saveThrough(
  content: Uint8Array | ((name: string) => Uint8Array),
  options: FileOptions & { name: string; type: string; target?: FileTarget | null },
  download: (bytes: Uint8Array, name: string, type: string) => void,
): Promise<{ name: string; bytes: Uint8Array; target?: FileTarget } | null> {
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
  if (target && "path" in target) await writeNative(target.path, bytes);
  else if (target && "handle" in target) await writeHandle(target.handle, bytes);
  else download(bytes, name, options.type);
  return { name, bytes, target };
}

/** Write a desktop save. .label/.master paths go through the atomic temp +
 *  rename; anything else (PDF/PSD exports) is written directly, because the
 *  dialog scopes only the exact file it returned and the capability globs
 *  cover only .label/.master and `-mask.pdf`/`-mask.psd` (no rename/remove),
 *  so a temp beside an export would be forbidden. */
async function writeNative(path: string, bytes: Uint8Array): Promise<void> {
  if (/\.(label|master)$/i.test(path)) return writeNativeAtomic(path, bytes);
  await (await import("@tauri-apps/plugin-fs")).writeFile(path, bytes);
}

/** Write `bytes` beside `path` as `<stem>.saving-<random>.<ext>`, then rename
 *  it over `path`, so a crash or full disk mid-write never truncates the
 *  only copy. (plugin-fs exposes no fsync, so the temp's bytes are not
 *  forced to disk before the rename; power loss is not fully covered.) The temp keeps the extension so the .label/.master capability globs
 *  cover it; the random suffix plus `createNew` (O_EXCL) means a pre-planted
 *  file or symlink at the temp path fails the write instead of being
 *  followed. A failed write or rename removes the temp (best effort) and
 *  rethrows. */
async function writeNativeAtomic(path: string, bytes: Uint8Array): Promise<void> {
  const { writeFile, rename, remove } = await import("@tauri-apps/plugin-fs");
  const temp = path.replace(/(\.[^./\\]+)?$/, `.saving-${crypto.randomUUID()}$1`);
  try {
    await writeFile(temp, bytes, { createNew: true });
    await rename(temp, path);
  } catch (error) {
    try { await remove(temp); } catch { /* temp may not exist */ }
    throw error;
  }
}
