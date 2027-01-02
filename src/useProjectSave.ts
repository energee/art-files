// useProjectSave.ts — File → Save / Save As… for a .label, split out of
// App.tsx (#416): the file the document is bound to (a native path on
// desktop, a File System Access handle in the browser, or none) and the
// three-way platform save that writes to it. What is written (pack) and what
// a completed save means for the dirty flags (onSaved) stay with the editor
// state that owns them.
import { useRef, useState } from "react";
import { saveBytes } from "@/assets/io";
import { confirmOverwrite, nativeModifiedAt, SaveBusy, saveThrough } from "@/files";
import { fileVersion, type FileBaseline, type FileVersion } from "@/fileVersions";
import { labelFilter, labelTypes } from "@/filePickers";
import { isLabelName, LABEL_EXT } from "@/labelfile";
import { baseName, errMsg } from "@/lib/utils";
import { t } from "@/i18n";

type ProjectSaveInputs = {
  /** This document as .label bytes (App.tsx packProject), for the file at
   *  `labelPath` — the native path on desktop, a bare file name in a browser
   *  — so the master hint can be written relative to it (#428). Called with
   *  the bound path (or nothing) before any dialog, to fail an oversized
   *  label early; those bytes are written only when that is the target. */
  pack: (labelPath?: string) => Uint8Array;
  /** The suggested file name, without the extension. */
  exportBase: string;
  /** Marks the document saved; returns whether it was unchanged during the
   *  write — the close-tab caller must not close over edits made meanwhile. */
  onSaved: (pathChanged: boolean) => boolean;
  /** Reports a failed save (App.tsx passes notify.error). */
  onError: (error: string) => void;
};

/** The fingerprint of the bytes actually opened/saved, shared by saves and
 * recovery. A pending baseline is awaited; neither a failed check nor a
 * legacy mtime-only binding supplies trusted content for recovery. */
export function useFileBaseline() {
  type Entry = { at?: number; value: FileBaseline; ready: Promise<FileBaseline> };
  const seen = useRef<Entry>({ value: undefined, ready: Promise.resolve(undefined) });
  function remember(known: FileBaseline, read?: () => Promise<FileBaseline>) {
    const entry: Entry = {
      at: typeof known === "number" ? known : known?.modifiedAt ?? undefined,
      value: known, ready: Promise.resolve(known),
    };
    seen.current = entry;
    if (!read) return;
    entry.ready = read().then((value) => {
      entry.value = value;
      entry.at = typeof value === "number" ? value : value?.modifiedAt ?? undefined;
      return value;
    });
    // Record runs during Open, outside Save's error handler. Keep the rejection
    // for version() to surface without creating an unhandled background error.
    void entry.ready.catch(() => {});
  }
  function record(path: string | null, known?: number | FileVersion, bytes?: Uint8Array) {
    const modified = typeof known === "number" ? known : known?.modifiedAt;
    if (!path || known && typeof known !== "number") return remember(known);
    remember(known, async () => {
      const at = modified ?? await nativeModifiedAt(path);
      return bytes ? fileVersion(bytes, at) : at ?? undefined;
    });
  }
  function recordHandle(handle: FileSystemFileHandle, bytes?: Uint8Array, known?: FileVersion) {
    if (known) return remember(known);
    remember(undefined, async () => {
      const file = await handle.getFile();
      return fileVersion(bytes ?? new Uint8Array(await file.arrayBuffer()), file.lastModified);
    });
  }
  /** Read this binding's latest result without waiting for a fingerprint.
   *  Recovery must keep unsaved work even while that optional check is pending. */
  function capture() {
    const entry = seen.current;
    return () => entry.value;
  }
  return { record, recordHandle, capture, at: () => seen.current.at, current: () => seen.current.value, version: () => seen.current.ready };
}

/** `save`, one call at a time, in call order: a later Save can't finish
 *  before an earlier one and leave the older bytes on disk (#690). A turn runs
 *  the latest render's `save`, so a Save queued behind a write writes what the
 *  document holds when its turn comes. A failed turn doesn't stop the next. */
export function useSaveTurns<A extends unknown[]>(save: (...args: A) => Promise<boolean>) {
  const latest = useRef(save);
  latest.current = save;
  const last = useRef<Promise<boolean>>(Promise.resolve(true));
  return (...args: A) => {
    const turn = () => latest.current(...args);
    last.current = last.current.then(turn, turn);
    return last.current;
  };
}

function fileTitle(name: string): string {
  return isLabelName(name) && name.length > LABEL_EXT.length ? name.slice(0, -LABEL_EXT.length) : name;
}

export function useProjectSave({
  pack, exportBase, onSaved, onError,
}: ProjectSaveInputs) {
  /** The file Save rewrites in place: set by Save As and picker-based Open.
   *  Null until then, so plain Save falls through to the Save As dialog. */
  const projectHandle = useRef<FileSystemFileHandle | null>(null);
  /** Tauri's equivalent of projectHandle. */
  const projectPath = useRef<string | null>(null);
  /** State mirror of projectPath (a ref, which can't drive onMeta). */
  const [filePath, setFilePath] = useState<string | null>(null);
  // A dropped file or browser handle also has a name, but no desktop path.
  const [fileStem, setFileStem] = useState("");
  /** projectPath's baseline. Save checks it before rewriting the file (#682),
   *  and a restore rebinds only a file nothing else has written since
   *  (recovery.ts canRebind); a snapshot without it never rebinds. */
  const baseline = useFileBaseline();
  /** Counts bindings, so a Save can tell an Open landed while it ran. */
  const binds = useRef(0);
  const [bindingRevision, setBindingRevision] = useState(0);

  /** Bind Save to the bytes an Open read or a Save wrote (desktop).
   *  Recovery supplies its verified saved version, never its edited bytes. */
  function bindPath(path: string, known?: number | FileVersion, bytes?: Uint8Array) {
    setBindingRevision(++binds.current);
    projectPath.current = path;
    setFilePath(path);
    setFileStem(fileTitle(baseName(path)));
    baseline.record(path, known, bytes);
  }
  /** Bind Save to a file picked through File System Access. */
  function bindHandle(handle: FileSystemFileHandle, bytes?: Uint8Array, known?: FileVersion) {
    setBindingRevision(++binds.current);
    projectHandle.current = handle;
    setFileStem(fileTitle(handle.name));
    baseline.recordHandle(handle, bytes, known);
  }
  /** A plain File can name the tab, but the next Save still asks where. */
  function forgetProjectFile(name = "") {
    setBindingRevision(++binds.current);
    projectHandle.current = null;
    projectPath.current = null;
    setFilePath(null);
    setFileStem(fileTitle(name));
    baseline.record(null);
  }

  /** File → Save / Save As…: the v3 label plus its embedded art, zipped as
   *  <name-slug>.label (model/files.ts). Resolves false when the user
   *  cancels the dialog or the write fails, or when an Open replaced the
   *  document meanwhile. A bound file that changed since this tab last saw it
   *  stops for confirmOverwrite first. Saves take turns: see useSaveTurns. */
  const saveProject = useSaveTurns(async function save(as = false): Promise<boolean> {
    const bindsAtStart = binds.current;
    try {
      let expectedVersion: FileVersion | null | undefined;
      if (!as && projectPath.current) {
        const checked = await confirmOverwrite(projectPath.current, await baseline.version());
        if (checked.choice === "cancel") return false;
        as = checked.choice === "save-as";
        if (!as) expectedVersion = checked.version;
      } else if (!as && projectHandle.current) {
        const version = await baseline.version();
        if (version && typeof version !== "number") expectedVersion = version;
      }
      if (binds.current !== bindsAtStart) return false;
      // Inside the try: packing throws past the archive size caps, and a
      // rejection would leave the close-tab Save neither closing nor
      // cancelling. Packed before any dialog, so an oversized label fails
      // first; packed again for a newly chosen destination, because the
      // master hint is written relative to the file actually saved.
      const bound = projectPath.current ?? undefined;
      const zip = pack(bound);
      const saved = await saveThrough((name) => name === bound ? zip : pack(name), {
        name: exportBase + LABEL_EXT, type: "application/zip", filter: labelFilter(), types: labelTypes(),
        expectedVersion,
        target: as ? null : projectPath.current ? { path: projectPath.current }
          : projectHandle.current ? { handle: projectHandle.current } : null,
      }, saveBytes);
      if (!saved) return false;
      // An Open reused this tab during the save (#693): the tab now holds that
      // document, and these bytes were the old one. Its binding and its clean
      // state stay, or ⌘S would send it to the wrong file.
      if (binds.current !== bindsAtStart) return false;
      if (saved.target && "path" in saved.target) bindPath(saved.target.path, saved.version, saved.bytes);
      else if (saved.target && "handle" in saved.target) bindHandle(saved.target.handle, undefined, saved.version);
      return onSaved(projectPath.current !== (bound ?? null));
    } catch (err) {
      if (!as && projectPath.current && err instanceof SaveBusy) {
        if (await err.offerCopy() && binds.current === bindsAtStart) return save(true);
        return false;
      }
      onError(t("Could not save label: {{error}}", { error: errMsg(err) }));
      return false;
    }
  });

  return {
    filePath, fileStem, bindPath, bindHandle, forgetProjectFile, saveProject,
    bindingRevision, boundVersion: baseline.version, captureBaseline: baseline.capture,
    boundHandle: () => projectHandle.current,
  };
}
