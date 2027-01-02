// TabsShell.tsx — the workspace: a tab strip over one mounted DocumentEditor
// per open .label project, inactive ones hidden (display:none), their state
// intact but their rendered previews dropped: empty plates, and decoded
// bitmaps only on the last few tabs shown (TabsState.recent; see App.tsx's
// active gating), plus the 3D view's last label textures, one set app-wide
// (CanView's lastBuilt).
// The shell owns everything that outlives or spans documents: the tab list
// (src/tabs.ts), OS file-open and dropped-.label routing, the File → Open
// picker (an open must be able to target a new tab), File → Open Recent
// (src/recent.ts), the dirty-close confirm
// flow, shared render settings (persisted per operator — see settings.ts),
// the desktop updater, and window title/close integration.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation, t as translate } from "@/i18n";
import { createPortal } from "react-dom";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { DocumentTabs } from "@/components/DocumentTabs";
import { RecoveryDialog } from "@/components/RecoveryDialog";
import { BatchExportDialog } from "@/components/BatchExportDialog";
import type { BatchDocument, BatchDocumentHandle } from "@/batchExport";
import { DocumentEditor, type DocumentMeta, type FileToOpen } from "@/App";
import { exportFailures, exportsRunning, useAnyExporting } from "@/exportsRunning";
import { labelFilter, labelTypes, packageFilter, packageTypes, isAbort } from "@/filePickers";
import { nativeExists, openThrough, targetVersion } from "@/files";
import {
  activateTab, addTab, closeTab, initialTabs, isPristine, routeFileOpen, unsaved, updateTabMeta,
  type Tab, type TabsState,
} from "@/tabs";
import { LABEL_EXT, isLabelName } from "@/labelfile";
import { isPortableProjectName } from "@/portableProject";
import { COARSE, useMedia } from "@/usePhoneLayout";
import { commitFieldDraft } from "@/keys";
import { notify } from "@/notify";
import { canRebind, dropRecovery, earlierSnapshots, noteDiscard, recoveryKey, recoveryWritten, type Recoverable } from "@/recovery";
import { loadRenderSettings, RENDER_KEY, saveRenderSettings, type RenderSettings } from "@/settings";
import { forgetRecent, rememberRecent, setRecentOpener } from "@/recent";
import { DesktopUpdater } from "@/components/DesktopUpdater";
import { KnownLabelsProvider } from "@/masterImpact";
import { MasterUpdatesProvider } from "@/masterUpdates";
import { isFieldDrop } from "@/components/AssetDropOverlay";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { errMsg } from "@/lib/utils";

/** The one spelling of the window-module import its three consumers
 *  (destroy, close-requested, title) share. The registry caches the load. */
const currentWindow = () =>
  import("@tauri-apps/api/window").then((m) => m.getCurrentWindow());

/** The one toast the shell's open failures share (a File → Open or Open Recent
 *  that fails, an OS-opened file that isn't a .label), so a repeat replaces it
 *  instead of stacking another. No tab exists yet to own such a failure, so
 *  unlike the editors' toasts it has no per-tab id. */
const OPEN_ERROR_TOAST = "shell:open-error";
const reportOpenError = (text: string) => { notify.error(text, { id: OPEN_ERROR_TOAST }); };

/** The notice that a quit is waiting on an export, dismissed when the wait ends. */
const EXIT_WAIT_TOAST = "shell:exit-wait";

/** The shell-side per-tab objects that must stay identity-stable for the
 *  editor's memo bail to hold (see DocumentEditor): the save slots its
 *  editor assigns into, and the callbacks that close over the tab id. */
type TabExtras = {
  saveSlot: { current: (() => Promise<boolean>) | null };
  masterSaveSlot: { current: (() => Promise<boolean>) | null };
  fileHandleSlot: { current: (() => FileSystemFileHandle | null) | null };
  batchSlot: { current: BatchDocumentHandle | null };
  onMeta: (meta: DocumentMeta) => void;
  onCloseTab: () => void;
  onOpenSettled: (seq: number) => void;
};

export default function TabsShell() {
  const { t } = useTranslation();
  const [state, setState] = useState(() => initialTabs(translate("Untitled")));
  // The OS-open listener and window-close handler are registered once but
  // route against the current tabs; same pattern as App.tsx's commandsRef.
  // The ref, not `state`, is the authority: EVERY transition goes through
  // apply(), which advances it before React re-renders, so a second caller
  // in the same task (the OS drain loop) already sees the first one's
  // result instead of the pre-render state — two file-opens racing there
  // used to mint the same tab id and drop one of the files.
  const stateRef = useRef(state);
  /** Advance the tab state and return the new value. */
  const apply = useCallback((fn: (s: TabsState) => TabsState) => {
    const next = fn(stateRef.current);
    stateRef.current = next;
    setState(next);
    return next;
  }, []);
  // Opens queued per tab. An entry lives from queueOpen until the editor
  // reports the open settled (onOpenSettled) or the tab closes; while it
  // lives it marks its tab as spoken-for so openRouted never "reuses" a tab
  // whose open is still in flight (see the pendingRef check there). It must
  // NOT outlive the attempt: routeFileOpen also dedupes by a queued entry's
  // path, so a stale entry made a FAILED open permanently un-retryable (the
  // re-open just focused the empty tab) and let a Save-As'd tab keep
  // claiming its original path. After success tab.filePath (path opens) or
  // the cleared dirty flag (every open) carries the claim; after failure
  // the tab is legitimately pristine again.
  const [pending, setPending] = useState<Record<number, FileToOpen & { provisional?: boolean }>>({});
  // Mirror for the routing path: two opens can arrive in one task (the OS
  // drain loop), before the state above has flushed.
  const pendingRef = useRef(pending);
  const seq = useRef(1);
  const clearPending = (id: number) => {
    if (!pendingRef.current[id]) return;
    const { [id]: _settled, ...rest } = pendingRef.current;
    pendingRef.current = rest;
    setPending(rest);
  };
  // Per-tab extras (save slot + id-closing callbacks), created once per tab
  // so inactive editors see identity-stable props and memo-bail. Dropped in
  // doClose. The callbacks reach the CURRENT handlers through `api` below —
  // a stable closure over a ref, the same pattern as stateRef.
  const extras = useRef(new Map<number, TabExtras>());
  const [batchDocuments, setBatchDocuments] = useState<BatchDocument[] | null>(null);
  const batchOpen = useRef(false);
  const api = useRef<{ requestClose: (id: number) => void }>(null!);
  const removeTab = (id: number, rollback = false) => {
    void dropRecovery(recoveryKey(id));
    extras.current.delete(id);
    clearPending(id);
    apply(s => {
      // A rejected open returns to the tab that was visible, not necessarily
      // the rightmost neighbour. Don't steal focus after a manual switch.
      const previous = rollback && s.active === id ? s.recent[0] : undefined;
      return closeTab(previous === undefined ? s : activateTab(s, previous), id, translate("Untitled"));
    });
  };
  const extrasFor = (id: number): TabExtras => {
    let e = extras.current.get(id);
    if (!e) extras.current.set(id, (e = {
      saveSlot: { current: null },
      masterSaveSlot: { current: null },
      fileHandleSlot: { current: null },
      batchSlot: { current: null },
      onMeta: (meta) => {
        // A tab bound to a new path (an open, or a Save As) goes to the top
        // of File → Open Recent; repeat reports of the same path don't.
        const before = stateRef.current.tabs.find((t) => t.id === id)?.filePath;
        if (meta.filePath && meta.filePath !== before) rememberRecent(meta.filePath);
        apply((s) => updateTabMeta(s, id, meta));
      },
      onCloseTab: () => api.current.requestClose(id),
      // The editor reports its open attempt finished (success or failure).
      // seq-guarded: a newer open queued to this tab owns the entry now.
      onOpenSettled: (settledSeq) => {
        const entry = pendingRef.current[id];
        if (entry?.seq !== settledSeq) return;
        clearPending(id);
        if (!entry.provisional) return;
        // Successful opens have already reported saved content or an edited
        // draft (portable/recovery). Only discard an untouched empty shell.
        const { active, tabs } = stateRef.current;
        const tab = tabs.find(t => t.id === id);
        if (tab && isPristine(tab) && !(active === id && document.activeElement?.matches("[data-draft]")))
          removeTab(id, true);
      },
    }));
    return e;
  };
  // The dirty-close dialog: which tab it is deciding, and whether a Save
  // click is in flight (disables the buttons; a cancelled save dialog
  // resolves false and leaves this dialog up).
  const [confirmClose, setConfirmClose] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  // The prompt's Save hands the screen to the tab's master save (its review,
  // or the OS save dialog); the prompt hides until that ends, so only one
  // dialog is ever up.
  const [reviewing, setReviewing] = useState(false);
  // A sweep walks every unsaved tab through the same dialog before the app
  // goes away — a window close or quit, or the updater's Restart Now — and
  // hears true once each is saved or discarded, false on any Cancel. A ref,
  // not state: it is set before the setConfirmClose that shows the dialog,
  // so that render reads it for the quit wording (#552), and doClose reads it
  // to move the sweep on.
  const sweep = useRef<((finished: boolean) => void) | null>(null);
  /** A quit is waiting on an export (exportsFinished); `exportsIdle` resumes it. */
  const exiting = useRef(false);
  const exportsIdle = useRef<(() => void)[]>([]);
  // How many tabs the one-time prompt before a sweep names (more than one
  // unsaved tab only), or 0 while it is down.
  const [sweepCount, setSweepCount] = useState(0);
  const [checkRequest, setCheckRequest] = useState(0);
  // Set once an update is installed on disk: the app menu's Check for
  // Updates… becomes Restart to Update (same click, DesktopUpdater decides).
  const [updateInstalled, setUpdateInstalled] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const packageInput = useRef<HTMLInputElement>(null);
  const coarse = useMedia(COARSE);

  const anyUnsaved = state.tabs.some(unsaved);
  const anyExporting = useAnyExporting();
  const activeTab = state.tabs.find((t) => t.id === state.active)!;

  // ---- shared, formerly per-document surfaces (moved from App.tsx) ----

  // One context-menu blocker for the whole window (right-click means "pan"
  // over the preview; nothing in this tool uses the browser menu).
  useEffect(() => {
    const block = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", block);
    return () => window.removeEventListener("contextmenu", block);
  }, []);

  // Render settings (Document Settings knobs): shared across tabs — they
  // describe the press's die and stock, not one label. Read from this
  // operator's saved settings at boot and written straight back on every
  // change: localStorage is synchronous and cheap, so there is no debounce
  // and nothing for the window-close paths to flush. Lifted here so
  // per-editor copies can't diverge and stomp the shared layout globals (see
  // App.tsx's RenderSettings note).
  const [render, setRender] = useState<RenderSettings>(loadRenderSettings);
  useEffect(() => { saveRenderSettings(render); }, [render]);
  // A browser window sharing this storage: take its change, so this window's
  // next write can't put its stale copy back over it (#701).
  useEffect(() => {
    const adopt = (e: StorageEvent) => { if (e.key === RENDER_KEY) setRender(loadRenderSettings()); };
    window.addEventListener("storage", adopt);
    return () => window.removeEventListener("storage", adopt);
  }, []);

  // ---- crash recovery (#394) ----

  // Unsaved tabs an earlier launch left behind (a crash, a WebView kill, a
  // forced quit — a clean close drops them). Offered once at boot.
  const [recoverable, setRecoverable] = useState<Recoverable[]>([]);
  useEffect(() => { void earlierSnapshots().then(setRecoverable); }, []);
  const finishRecovery = (restore: boolean) => {
    const snaps = recoverable;
    setRecoverable([]);
    if (!restore) { for (const r of snaps) void dropRecovery(r.key); return; }
    void (async () => {
      for (const r of snaps) {
        // Reserve only a matching saved file. Recheck after loading/decoding
        // too: an external write or another tab can claim it during recovery.
        const openPaths = () => [
          ...stateRef.current.tabs.flatMap((t) => t.filePath ? [t.filePath] : []),
          ...Object.values(pendingRef.current).flatMap((p) => {
            if (p.recovered === r.key) return [];
            const path = p.path ?? (p.recoveredPath?.rebind ? p.recoveredPath.path : undefined);
            return path ? [path] : [];
          }),
        ];
        const recoveredPath = isTauri() && r.filePath ? {
          path: r.filePath,
          version: r.fileVersion,
          rebind: canRebind(r, await targetVersion({ path: r.filePath }).catch(() => null), openPaths()),
          available: () => !openPaths().includes(r.filePath!),
        } : undefined;
        openRouted({ file: new File([r.bytes as BlobPart], r.name), recovered: r.key, recoveredPath, recoveredMaster: r.master });
      }
    })();
  };

  // ---- open routing ----

  /** Queue an open for tab `id`; the editor's fileToOpen effect runs it.
   *  pendingRef is written synchronously so a second open arriving in the
   *  same task already sees this tab as taken. */
  const queueOpen = (id: number, fo: Omit<FileToOpen, "seq">, provisional = false) => {
    const entry = { ...fo, seq: seq.current++, provisional };
    pendingRef.current = { ...pendingRef.current, [id]: entry };
    setPending(pendingRef.current);
  };

  /** Both open entry points land here; tabs.ts's routeFileOpen is the one
   *  spelling of the rule (focus the tab already holding the path, reuse a
   *  pristine UNCLAIMED active tab, else a new tab — which addTab
   *  self-activates). The busy predicate is "has a queued open": see
   *  routeFileOpen's doc for why such tabs are never reused. */
  const openRouted = (fo: Omit<FileToOpen, "seq">) => {
    const s = stateRef.current;
    const route = routeFileOpen(
      s, fo.path,
      (id) => !!pendingRef.current[id],
      // Dedupe against queued-but-uncompleted opens too: tab.filePath stays
      // null until the async open finishes, and the OS re-delivers rapid
      // double-clicks (the Rust side queues them). A restore cleared to
      // rebind claims its file the same way.
      (id) => {
        const p = pendingRef.current[id];
        return p?.path ?? (p?.recoveredPath?.rebind ? p.recoveredPath.path : undefined);
      },
    );
    if ("focus" in route) { apply((st) => activateTab(st, route.focus)); return; }
    if ("reuse" in route) {
      queueOpen(route.reuse, fo);
      apply((st) => activateTab(st, route.reuse));
      return;
    }
    // addTab self-activates, so the new tab's id is the applied state's
    // `active` — never re-derived here.
    const id = apply((s) => addTab(s, translate("Untitled"))).active;
    queueOpen(id, fo, true);
  };

  /** OS file-opens (Finder / Explorer double-click, second-instance argv):
   *  the Rust side stores the path and emits (see take_opened_file in
   *  src-tauri/src/main.rs); pulled once the listener registers — a
   *  launch-by-file beats the webview loading — and again per emit. Routed
   *  by path identity: already open → focus, pristine active tab → reuse,
   *  else a new tab. */
  useEffect(() => {
    if (!isTauri()) return;
    async function openFromOs() {
      // Drain, don't take-once: the Rust side queues paths (rapid double-
      // clicks, multi-file opens) and one emit can cover several.
      for (;;) {
        const path = await invoke<string | null>("take_opened_file");
        if (!path) return;
        // The Rust side passes macOS opens through unfiltered and resolved
        // (a .label symlink arrives as its target), so a file that isn't a
        // .label says so here instead of vanishing (#554). Never read.
        if (!isLabelName(path)) {
          reportOpenError(t("Could not open label: {{path}} isn't a .label file.", { path }));
          continue;
        }
        openRouted({ path });
      }
    }
    const stopping = import("@tauri-apps/api/event")
      .then(({ listen }) => listen("project-file-opened", () => void openFromOs()));
    // Drain only once the listener is live (#109): a drain before listen()
    // resolves leaves a gap where a delivery's emit reaches no one and the
    // path sits queued until the next open. The queue holds anything that
    // arrived earlier (a launch-by-file), so nothing is lost by waiting.
    void stopping.then(() => openFromOs());
    return () => void stopping.then((stop) => stop());
    // Routing reads live state through stateRef; the helpers are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Any OS file drag outside a file well is prevented here, or the webview
   *  navigates to the file and discards every tab (#121). Lives in the shell
   *  so the guard never depends on which editor is mounted. A dropped .label
   *  opens like the hidden-input fallback (bytes only; Save goes through
   *  Save As); textures and masks are routed by the active editor's
   *  AssetDropOverlay; anything else is ignored. */
  useEffect(() => {
    const guarded = (e: DragEvent) =>
      !!e.dataTransfer?.types.includes("Files") && !isFieldDrop(e.target);
    const onDragOver = (e: DragEvent) => { if (guarded(e)) e.preventDefault(); };
    const onDrop = (e: DragEvent) => {
      if (!guarded(e)) return;
      e.preventDefault();
      const file = e.dataTransfer!.files[0];
      if (file && (isLabelName(file.name) || isPortableProjectName(file.name))) openRouted({ file });
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
    // Routing reads live state through stateRef; the helpers are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The tab already saving to the file a browser picker returned. A handle
   *  has no path for routeFileOpen to compare, and the browser has no
   *  changed-on-disk check, so two tabs on one file would overwrite each other
   *  unasked (#695). */
  async function tabHolding(handle: FileSystemFileHandle) {
    for (const [id, e] of extras.current) {
      const held = pendingRef.current[id]?.handle ?? e.fileHandleSlot.current?.();
      if (await held?.isSameEntry(handle)) return id;
    }
  }

  /** File → Open Label…: native dialog on desktop (a real path, routed
   *  exactly like an OS open, so the tab records filePath and ⌘S saves in
   *  place — WKWebView has no FS-Access picker), FS-Access picker in the
   *  browser (yields a writable handle, so Save rewrites the picked file),
   *  hidden-input fallback elsewhere. A browser pick of a file a tab already
   *  holds focuses that tab. The editor runs the actual open (see
   *  fileToOpen in App.tsx). */
  async function openProjectPicker() {
    try {
      const target = await openThrough({ filter: labelFilter(), types: labelTypes() });
      if (target === undefined) { fileInput.current?.click(); return; }
      if (target === null) return;
      const holder = "handle" in target ? await tabHolding(target.handle) : undefined;
      if (holder !== undefined) apply((s) => activateTab(s, holder));
      else openRouted(target);
    } catch (err) {
      // Failures AFTER a tab is chosen surface in that editor's own toast;
      // this is the picker itself failing, before any tab exists.
      if (!isAbort(err))
        reportOpenError(t("Could not open label: {{error}}", { error: errMsg(err) }));
    }
  }

  async function openPackagePicker() {
    try {
      const target = await openThrough({ filter: packageFilter(), types: packageTypes() });
      if (target === undefined) { packageInput.current?.click(); return; }
      if (target !== null) openRouted({ ...target, portable: true });
    } catch (err) {
      if (!isAbort(err))
        reportOpenError(t("Could not open label: {{error}}", { error: errMsg(err) }));
    }
  }

  /** File → Open Recent: routed exactly like a Finder open. A file that is
   *  gone gets the open error toast and leaves the list (checked here,
   *  before a tab is chosen, so no tab is spent on it). */
  async function openRecentPath(path: string) {
    try {
      if (!await nativeExists(path)) {
        forgetRecent(path);
        reportOpenError(t("Could not open label: {{path}} no longer exists.", { path }));
        return;
      }
      openRouted({ path });
    } catch (err) {
      reportOpenError(t("Could not open label: {{error}}", { error: errMsg(err) }));
    }
  }
  const openRecentRef = useRef(openRecentPath);
  openRecentRef.current = openRecentPath;
  useEffect(() => setRecentOpener((path) => void openRecentRef.current(path)), []);

  // ---- closing ----

  const doClose = (id: number) => {
    removeTab(id);
    setConfirmClose(null);
    // Mid-sweep: hand the dialog to the next unsaved tab, or finish the
    // sweep. Computed against the post-close list.
    if (sweep.current) promptNext(stateRef.current.tabs.filter((t) => t.id !== id));
  };

  /** Mid-sweep: show the prompt for the first unsaved tab in `tabs`, or end
   *  the sweep when there is none. */
  const promptNext = (tabs: readonly Tab[]) => {
    const next = tabs.find(unsaved);
    if (next) {
      apply((s) => activateTab(s, next.id));
      setConfirmClose(next.id);
    } else endSweep(true);
  };
  const endSweep = (finished: boolean) => {
    const done = sweep.current;
    sweep.current = null;
    // The app may be about to go: let a discarded tab's snapshot drop land, or
    // the next launch offers that work back (#697).
    void recoveryWritten().then(() => done?.(finished));
  };

  /** Walk every unsaved tab through the close prompt before the app goes
   *  away. True at once when nothing is unsaved; with more than one unsaved
   *  tab, a one-time prompt first offers Review Changes… (the walk), Discard
   *  All or Cancel. A sweep already running answers false: the first one
   *  owns the prompts. */
  const sweepUnsaved = () => new Promise<boolean>((done) => {
    const dirty = stateRef.current.tabs.filter(unsaved);
    if (!dirty.length) { done(true); return; }
    if (sweep.current) { done(false); return; }
    sweep.current = done;
    if (dirty.length > 1) {
      setConfirmClose(null); // a lone tab's close prompt gives way to the question
      setSweepCount(dirty.length);
    } else promptNext(dirty);
  });

  /** Resolves when the running exports end, a closed tab's too (#765): true,
   *  unless one failed meanwhile. The app then stays open, because its error
   *  is the only sign the print file wasn't written, and it would quit along
   *  with the toast (#683). */
  const exportsFinished = () => new Promise<boolean>((done) => {
    const before = exportFailures();
    notify.warning(translate("Closing when the export finishes"), { id: EXIT_WAIT_TOAST });
    exportsIdle.current.push(() => {
      notify.dismiss(EXIT_WAIT_TOAST);
      done(exportFailures() === before);
    });
  });

  /** Everything between "quit" and the app going away: unsaved tabs first,
   *  then any export still running. A close arriving during that wait is
   *  held too: a repeated ⌘Q must not cut a print file off mid-write. The
   *  editor stays live through the wait, so after it the sweep runs again:
   *  an edit made meanwhile still gets its Save prompt (#777), a draft still
   *  in a focused field included. */
  const readyToExit = async (): Promise<boolean> => {
    if (batchOpen.current) {
      notify.warning(translate("Finish or close batch export before quitting."));
      return false;
    }
    commitFieldDraft();
    if (!await sweepUnsaved()) return false;
    if (!exportsRunning()) return true;
    exiting.current = true;
    const ready = await exportsFinished();
    exiting.current = false;
    return ready && readyToExit();
  };

  /** The one-time prompt's Discard All: nothing to recover from any tab,
   *  and the sweep is over. */
  const discardAll = async () => {
    setSweepCount(0);
    noteDiscard();
    await Promise.all(stateRef.current.tabs.filter(unsaved).map((t) => dropRecovery(recoveryKey(t.id))));
    endSweep(true);
  };

  /** Tab × / File → Close Tab: unsaved work gets the three-way dialog. */
  const requestClose = (id: number) => {
    if (batchOpen.current) return;
    const tab = stateRef.current.tabs.find((t) => t.id === id);
    if (!tab) return;
    if (unsaved(tab)) {
      apply((s) => activateTab(s, id)); // show what's being decided
      setConfirmClose(id);
    } else doClose(id);
  };
  api.current = { requestClose };

  const cancelClose = () => {
    setConfirmClose(null);
    setSweepCount(0);
    endSweep(false);
  };

  /** The prompt's Save: the master's unsaved edits first, through the
   *  tab's own Save Master (straight to the file, or its review in place of
   *  the prompt when the label has something to promote), then the .label.
   *  A cancelled or failed save at either step keeps the tab (and, mid-sweep,
   *  aborts the window close: a cancel is a cancel). A master save that
   *  leaves nothing unsaved closes the tab without writing the .label again.
   *  The editor resolves the master save only after onMeta has reported it,
   *  so stateRef already holds the tab's post-save meta. */
  const saveAndClose = async (id: number) => {
    setSaving(true);
    try {
      const e = extras.current.get(id);
      if (stateRef.current.tabs.find((t) => t.id === id)?.masterUnsaved) {
        apply((s) => activateTab(s, id)); // the review only shows on the active tab
        setReviewing(true);
        const saved = await e?.masterSaveSlot.current?.().finally(() => setReviewing(false));
        if (!saved) { cancelClose(); return; }
        const tab = stateRef.current.tabs.find((t) => t.id === id);
        if (tab && !unsaved(tab)) { doClose(id); return; }
      }
      if (await e?.saveSlot.current?.()) doClose(id);
      else cancelClose();
    } finally {
      setSaving(false);
    }
  };

  // Identity-stable shared callbacks, for the editors' memo bail. apply is
  // stable; the picker reaches live state through stateRef.
  const newTab = useCallback(() => { apply((s) => addTab(s, translate("Untitled"))); }, [apply]);
  const openBatch = useCallback(() => {
    if (batchOpen.current) return;
    commitFieldDraft();
    batchOpen.current = true;
    setBatchDocuments(stateRef.current.tabs.map(tab => ({
      id: tab.id, title: tab.title, unsaved: unsaved(tab),
      createJob: options => {
        const handle = extras.current.get(tab.id)?.batchSlot.current;
        if (pendingRef.current[tab.id] || !handle)
          throw new Error(translate("This label is still opening. Wait for it to finish."));
        return handle.createBatchJob(options);
      },
    })));
  }, []);
  const closeBatch = useCallback(() => {
    batchOpen.current = false;
    setBatchDocuments(null);
  }, []);
  const openProjectPickerRef = useRef(openProjectPicker);
  openProjectPickerRef.current = openProjectPicker;
  const openProject = useCallback(() => void openProjectPickerRef.current(), []);
  const openPackagePickerRef = useRef(openPackagePicker);
  openPackagePickerRef.current = openPackagePicker;
  const openPackage = useCallback(() => void openPackagePickerRef.current(), []);
  const checkForUpdates = useCallback(() => setCheckRequest((n) => n + 1), []);
  const activate = useCallback((id: number) => { apply((s) => activateTab(s, id)); }, [apply]);
  const closeReq = useCallback((id: number) => api.current.requestClose(id), []);

  // Desktop window close: intercept, sweep unsaved tabs through the dialog,
  // wait out any running export, and close for real once both are done.
  const exitRef = useRef(readyToExit);
  exitRef.current = readyToExit;
  useEffect(() => {
    if (!isTauri()) return;
    const stopping = currentWindow().then((w) =>
      w.onCloseRequested((event) => {
        commitFieldDraft(); // a draft in a focused field counts as unsaved work
        const { tabs } = stateRef.current;
        if (!tabs.some(unsaved) && !exportsRunning()) return; // the close proceeds
        event.preventDefault();
        if (exiting.current) return;
        void exitRef.current().then((ready) => { if (ready) void w.destroy(); });
      }));
    return () => void stopping.then((stop) => stop());
  }, []);

  // A quit held by exportsFinished resumes when the last export ends.
  useEffect(() => {
    if (!anyExporting) for (const resume of exportsIdle.current.splice(0)) resume();
  }, [anyExporting]);

  // Browser window close: the generic prompt is all a page may show.
  const losesWork = anyUnsaved || anyExporting || batchDocuments !== null;
  useEffect(() => {
    if (isTauri() || !losesWork) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [losesWork]);

  // Desktop app quit (#151): macOS Dock → Quit, logout and AppleScript
  // `quit` terminate the app without a window close, so the Rust side asks
  // this flag whether to cancel and route the quit through the close above,
  // or let it through (see src-tauri/src/terminate.rs). A running export
  // counts: quitting would lose it, or truncate the print file.
  useEffect(() => {
    if (!isTauri()) return;
    void invoke("set_unsaved", { unsaved: losesWork });
  }, [losesWork]);

  // Desktop window title tracks the active tab; • marks unsaved work.
  // Derived first so the effect deps on exactly the string it writes. Each
  // write waits for the last, since two in flight can land out of order, and
  // a write whose title is already outdated is skipped, so typing a beer
  // name doesn't queue one round-trip per keystroke.
  const windowTitle = unsaved(activeTab) ? `• ${activeTab.title}` : activeTab.title;
  const titleWrite = useRef(Promise.resolve());
  const latestTitle = useRef(windowTitle);
  useEffect(() => {
    if (!isTauri()) return;
    latestTitle.current = windowTitle;
    titleWrite.current = titleWrite.current
      .then(async () => {
        if (latestTitle.current !== windowTitle) return;
        await (await currentWindow()).setTitle(windowTitle);
      })
      // A failed write still reaches UncaughtErrors, but off the chain, so
      // the next title is written.
      .catch((error: unknown) => { void Promise.reject(error); });
  }, [windowTitle]);

  const confirmTab = state.tabs.find((t) => t.id === confirmClose) ?? null;

  // Portaled into the ACTIVE editor's slot just under its menubar row (see
  // tabStripHost in App.tsx): the fixed-position sidebar would overlap a
  // strip above the whole shell, and under the menubar is where tabs read
  // as document chrome. A portal, not a prop: the strip re-renders on every
  // tab retitle (each Name edit before saving), and passing its element down
  // would defeat the active editor's memo on exactly that hot path.
  // Current VS Code tab language: each tab is a rounded chip floating in
  // the strip with a gap from its neighbors — contrast comes from fill, not
  // borders: the active chip in the editor background, a muted wash on
  // hover. The dirty dot lives in the close slot: a dot until hover, then
  // the ×. A saved tab's × shows on hover, and dimmed at rest on the active
  // tab (#424).
  // The active editor mounts the slot div and hands it up through this
  // stable ref callback; null while no editor is active (startup teardown).
  const [updateStatusHost, setUpdateStatusHost] = useState<HTMLDivElement | null>(null);
  const [stripHost, setStripHost] = useState<HTMLDivElement | null>(null);
  const tabStripHost = useCallback((el: HTMLDivElement | null) => setStripHost(el), []);
  // Switching or adding a tab re-hosts the strip in the new editor's slot,
  // and closing one removes the focused button; each drops focus to <body>.
  // After a KEYBOARD switch, + or close (Enter/Space: a click with detail 0)
  // focus goes to the tab at this index (#404): the one switched to, the new
  // one, or the one after a closed tab (the last tab when it was last), per
  // the WAI-ARIA tabs pattern. A mouse click lets go of focus so the arrows
  // go on nudging the canvas. It waits while the unsaved-close dialog holds
  // focus (its own focus return would land on a detached ×), and until the
  // tab is in the live document: mid-switch the strip is still in the old,
  // detached slot.
  const refocusTab = useRef<number | null>(null);
  useEffect(() => {
    const i = refocusTab.current;
    if (i === null || confirmClose !== null) return;
    const tabs = stripHost?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [];
    const tab = tabs[Math.min(i, tabs.length - 1)];
    if (!tab?.isConnected) return;
    refocusTab.current = null;
    tab.focus();
  }, [stripHost, state.tabs, state.active, confirmClose]);

  return (
    <MasterUpdatesProvider><KnownLabelsProvider>
      {state.tabs.map((t) => {
        const e = extrasFor(t.id);
        const isActive = t.id === state.active;
        return (
            <div key={t.id} role="tabpanel" id={`document-panel-${t.id}`}
              aria-labelledby={`document-tab-${t.id}`} className={isActive ? "h-svh" : "hidden"}>
              {/* Every editor gets identity-stable props throughout (extras
                  + the useCallbacks + the strip-host ref), so the memo on
                  DocumentEditor bails and a keystroke in one tab never
                  re-runs the hidden ones — nor a second render of the
                  active one when its own keystroke retitles its tab. */}
              <DocumentEditor
                tabStripHost={tabStripHost}
                updateStatusHost={setUpdateStatusHost}
                active={isActive}
                keepSource={state.recent.includes(t.id)}
                fileToOpen={pending[t.id] ?? null}
                onOpenSettled={e.onOpenSettled}
                onMeta={e.onMeta}
                saveSlot={e.saveSlot}
                masterSaveSlot={e.masterSaveSlot}
                fileHandleSlot={e.fileHandleSlot}
                batchSlot={e.batchSlot}
                onBatchExport={openBatch}
                render={render}
                onRenderChange={setRender}
                onOpenProject={openProject}
                onOpenPackage={openPackage}
                onNewTab={newTab}
                onCloseTab={e.onCloseTab}
                onCheckForUpdates={checkForUpdates}
                updateInstalled={updateInstalled}
                recoveryKey={recoveryKey(t.id)} />
            </div>
        );
      })}
      {/* The strip lands in the active editor's slot without being one of
          its props (see tabStripHost). */}
      {stripHost && createPortal(
        <DocumentTabs tabs={state.tabs} active={state.active} activate={activate} close={closeReq} add={newTab} refocus={refocusTab} />,
        stripHost,
      )}
      {batchDocuments && <BatchExportDialog documents={batchDocuments} pair={render.twoFilePdfExport} onClose={closeBatch} />}
      {/* Hidden-input Open fallback (browser without FS-Access): bytes, no
          save identity. Desktop never lands here — it uses the native dialog.
          No `accept` on a touch screen, where a phone's picker can grey out a
          custom extension; the open refuses a wrong file. */}
      <input ref={fileInput} type="file" accept={coarse ? undefined : LABEL_EXT} className="hidden"
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (f) openRouted({ file: f });
        }} />
      <input ref={packageInput} type="file" accept={coarse ? undefined : ".zip"} className="hidden"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) openRouted({ file, portable: true });
        }} />
      {/* The dirty-close decision, per tab; Save resolves through the
          editor's own save flows (dialog cancel keeps the tab). Hidden, not
          dismissed, while Save has the master review up. Escape can't dismiss
          it mid-Save: that Save would still close the tab (#705). */}
      <Dialog open={confirmTab !== null && !reviewing} onOpenChange={(open) => !open && !saving && cancelClose()}>
        <DialogContent bar="lock" showCloseButton={false}>
          <DialogHeader>
            {/* A window close or quit (⌘Q, Dock → Quit) ends the app, so the
                prompt says so rather than offering to keep the tab (#552). */}
            <DialogTitle>
              {sweep.current
                ? t("Save changes to “{{name}}” before quitting?", { name: confirmTab?.title })
                : t("Close “{{name}}”?", { name: confirmTab?.title })}
            </DialogTitle>
            <DialogDescription>{t("Your changes will be lost if you don't save them.")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={cancelClose}>
              {t("Cancel")}
            </Button>
            <Button variant="destructive" disabled={saving}
              onClick={() => confirmClose !== null && doClose(confirmClose)}>
              {t("Discard")}
            </Button>
            <Button disabled={saving}
              onClick={() => confirmClose !== null && void saveAndClose(confirmClose)}>
              {saving ? t("Saving…") : t("Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {recoverable.length > 0 && (
        <RecoveryDialog snapshots={recoverable} onLater={() => setRecoverable([])}
          onRestore={() => finishRecovery(true)} onDiscard={() => finishRecovery(false)} />
      )}
      {/* More than one unsaved tab: one question before the per-tab prompts. */}
      <Dialog open={sweepCount > 0} onOpenChange={(open) => !open && cancelClose()}>
        <DialogContent bar="lock" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("Review unsaved changes before quitting?")}</DialogTitle>
            <DialogDescription>{t("Your changes will be lost if you don't save them.")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={cancelClose}>{t("Cancel")}</Button>
            <Button variant="destructive" onClick={() => void discardAll()}>{t("Discard All")}</Button>
            <Button onClick={() => { setSweepCount(0); promptNext(stateRef.current.tabs); }}>
              {t("Review Changes…")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DesktopUpdater beforeRestart={readyToExit} checkRequest={checkRequest} statusHost={updateStatusHost} barHost={stripHost}
        onInstalled={() => setUpdateInstalled(true)} />
    </KnownLabelsProvider></MasterUpdatesProvider>
  );
}
