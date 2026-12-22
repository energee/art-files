// App.tsx — one document's editor: the v3 document `{ master, label }`
// (model/layers.ts — a Master is its layers in draw order plus variants, a
// LabelFile the master reference, enabled variants and filled values) in an
// undo history, the texture/mask assets (full-res + preview-res pairs), the
// per-id image store, validation, and on-demand full-resolution exports,
// plus whole-project save/open (.label / .master — see model/files.ts).
//
// Rendering is one pipeline for every surface: resolveLayers → the drawing
// layers (page art bound to the loaded texture/mask slots, see withPageArt)
// → planLayers' display list → drawPlate on the 2D preview and the 3D can,
// buildArtPdf / buildMaskPdf / buildPsd on export (useExport.ts). The asset
// file I/O (decoding drops and packed assets, the bytes a Save packs) is
// assets/io.ts; the .label Save/Save As binding is useProjectSave.ts.
//
// There is ONE mode (spec 2026-09-04: Removed): the Layers list (LayerList)
// replaces Fill mode, and the inspector (LayerInspector) edits the selected
// layers. Every edit lands in the LABEL — a property edit as an override, a
// text/image/code edit as a fill value
// (model/edit.ts's patchLayers / setContentIn). The master is the template
// and changes only through the reviewed Save Master, so it never drifts
// under an operator filling a label. Master and label edits share one undo
// stack.
//
// TabsShell mounts one DocumentEditor per workspace tab and hides the
// inactive ones, so anything here that registers window/document-level
// listeners or renders a singleton surface (the native menu) MUST honor the
// `active` prop — and per-document renders are dropped while inactive
// (canvasRender below; useRenderSource for the decoded source). The editor
// reports its DocumentMeta upward through onMeta; the shell owns tabs,
// file-open routing, render settings, and the updater.
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Redo2, Undo2 } from "lucide-react";
import { DialogLoadFailed, DialogLoading, loadFailedMessage } from "@/components/LazyDialog";
import { SettingsNav } from "@/components/SettingsNav";
import { Suspense, lazy, memo, type ComponentPropsWithRef, type ComponentType, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { t as translate, useCachedT } from "@/i18n";
import { commitFieldDraft, dialogOpen, isTypingTarget, keyOwner, shortcutLabel } from "@/keys";
import { useTheme } from "@/theme";
import { isTauri } from "@tauri-apps/api/core";
import { basename } from "@tauri-apps/api/path";
import { legacyCollabEnabled, parseConfigFile } from "@/defaults";
import { machineName } from "@/qr";
import { LABEL_EXT, readArchiveFile, type LabelAsset } from "@/labelfile";
import { masterFilter, masterTypes, isAbort } from "@/filePickers";
import { confirmOverwrite, openThrough, readNativeFile, saveThrough } from "@/files";
import { useHistory, type Coalesce } from "@/history";
import type {
  AddLayerKind, ImageLayer, LabelFile, Layer, LayerValue, Master,
} from "@/model/layers";
import { bindingOf, PAGE_ART_ID, uppercaseOf, validateLayer } from "@/model/layers";
import { applyDiff, exportBase as exportBaseOf, foldLabelScale, titleOf, withStoredValue } from "@/model/resolveLayers";
import { getPath, type DeepPartial } from "@/model/merge";
import { formatPatch, isPage, sharedPatch, sharesPath, type Peer } from "@/model/multiEdit";
import {
  addLabelLayer, addLayer, addVariant, adoptMaster, heldAssetIds, referencedAssetIds, masterAssetIds, masterFontIds, referencedFontIds, bindingPatch, unbindPatch, clearLabelOverride, clearOverride, isLabelOnly,
  applyPromotions, pinPromoted, checkLabelBindings, masterChanges, masterDiff, type MasterChange, moveBy, removeVariantIn, renameVariant, showVersion, nearestLine, snapDelta, type SnapTarget, moveLayersIn, duplicateLayerIn, resizeBy, type ResizeHandle, overrideBadges, overriddenPaths, patchLayers, removeLayerIn, setContentIn, learnValueIn, setValue, structureOnlyMaster,
} from "@/model/edit";
import { layerRows, rowDraws } from "@/model/rows";
import { convertConfigV1, convertLabelV2, guideLines } from "@/model/convert";
import { formatLink, parseLink } from "@/model/format";
import { rebindLabel } from "@/model/rebindLayers";
import {
  MASTER_EXT, masterNameFromFile, packLabel, packMaster, unpackLabel, unpackMaster,
  type MasterAssets,
} from "@/model/files";
import { starterMaster } from "@/model/starterLayers";
import { SHIPPED_MASTER_ID, hintPath, hintTrusted, labelRelativeHint, masterIndex, newMasterId, rememberMaster, removeFromLibrary, resolveDefaultMaster, resolveLabelMaster, resolveMasterById, saveTargetFor, type MasterSaveTarget, type ResolvedMaster } from "@/masters";
import { layerBoxes, outsideGuides } from "@/planLayers";
import { hitBoxesFromLayout, selectionBounds } from "@/hittestLayers";
import type { Box } from "@/model/place";
import { makeHiddenPropsEqual, unsaved, type TabMeta } from "@/tabs";
import { discardCount, dropRecovery, keepRecovery, type RecoveredMaster } from "@/recovery";
import {
  assetToFile, imageBundle, previewOnce, readCustomImage, readPrintMask, readPacked, readRaster, saveBytes, slotAsset,
  type CustomFile, type LoadedRaster,
} from "@/assets/io";
import { useExport } from "@/useExport";
import { useViewPrefs } from "@/useViewPrefs";
import { useGuideAnchors } from "@/useGuideAnchors";
import { useZoomPan, ZOOM_FACTOR } from "@/useZoomPan";
import { EditSurface } from "@/surface";
import { useRenderSource } from "@/useRenderSource";
import { useSoftProof } from "@/useSoftProof";
import { useSettledQr } from "@/useSettledQr";
import { usePreviewToastAnchor } from "@/toastAnchor";
import { overlayTitlebar } from "@/titlebar";
import { useFileBaseline, useProjectSave, useSaveTurns } from "@/useProjectSave";
import { useOwnedToast } from "@/useOwnedToast";
import { useAdaptivePreviewPreparation } from "@/useAdaptivePreviewPreparation";
import { useOpeningFrame } from "@/useOpeningFrame";
import { startPreviewAssets } from "@/three/previewAssets";
// setBleed is aliased so the call site reads as what it writes: the
// document's actual geometry (layout.ts), not a view option.
import {
  BLEED_SHIFT, PAGE, setBleed as setLayoutBleed, setOutputDpi,
} from "@/layout";
import { Can, FourPack } from "@/components/icons";
import { LayerList } from "@/components/LayerList";
import { createLayerHover } from "@/components/layerHover";
import { useStableCallback } from "@/useStableCallback";
import { LayerInspector, type InspectorSection } from "@/components/LayerInspector";
import { ChoiceBox, TextEditor, tabOutKey } from "@/components/TextEditor";
import { FileDrop } from "@/components/FileDrop";
import { MasterPicker, type LibraryEntry } from "@/components/MasterPicker";
import { AssetDropOverlay } from "@/components/AssetDropOverlay";
import { setCmykPdf, type RenderSettings } from "@/settings";
import {
  EMPTY_SELECTION, gestureIds, resolveSelect, type Selection, type SelectMods,
} from "@/selection";
import { CommandMenu, type Command } from "@/components/CommandMenu";
import { AppMenu } from "@/components/AppMenu";
import { openGuide } from "@/guide";
import { PreviewCompare, SNAP_PT, type PreviewCompareHandle } from "@/components/PreviewCompare";
import type { SnapLines, SnapMark } from "@/components/previewOverlay";
import { Rulers } from "@/components/Rulers";
import type { CanViewHandle } from "@/components/CanView";
import {
  DEFAULT_MARGIN_PT, layoutGuides, RULER_SIZE,
  type GuideAxis,
} from "@/rulers";
import {
  Sidebar, SidebarContent, SidebarInset, SidebarProvider, SidebarTrigger,
} from "@/components/ui/sidebar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QrDestination } from "@/components/QrDestination";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { baseName, cn, errMsg } from "@/lib/utils";
import { notify } from "@/notify";
import { COARSE, useMedia, usePhoneLayout } from "@/usePhoneLayout";
import { importedFamilies, importedFontBundle, loadLabelFaces, registerImportedFonts } from "@/fonts";
import { fontFamilyOf, usedFontFamilies, type FontFamilyId } from "@/fontCatalog";
import type { PlanAssets } from "@/plan";

// Resolve the chunk directly: a Suspense retry can leave the pane empty
// for several frames after the module has arrived.
type CanViewComponent = typeof import("@/components/CanView").CanView;
type CanViewProps = ComponentPropsWithRef<CanViewComponent>;
const loadCanView = () => import("@/components/CanView");

function useCanView(active: boolean, mode: CanViewProps["mode"], ready: boolean, onError: (message: string) => void) {
  const visible = mode !== null;
  const [View, setView] = useState<CanViewComponent | null>(null);
  const [intent, setIntent] = useState<CanViewProps["mode"]>(null);
  const timer = useRef<number | undefined>(undefined);
  const generation = useRef(0);
  const cancel = useStableCallback(() => {
    generation.current++;
    window.clearTimeout(timer.current);
    setIntent(null);
  });
  useEffect(() => {
    if (!active || visible || !ready) cancel();
    return cancel;
  }, [active, visible, ready, cancel]);

  // Start local reads immediately. Only sustained intent (or learned idle
  // preparation) merits GPU work. Bound speculation even with held focus.
  const prepare = useStableCallback((mode: NonNullable<CanViewProps["mode"]>) => {
    if (!active || visible || !ready || document.visibilityState !== "visible" || !document.hasFocus()) return;
    cancel();
    const ticket = generation.current;
    startPreviewAssets(mode);
    void loadCanView().then(m => {
      if (ticket === generation.current) return m.preloadCanAssets(mode);
    }).catch(error => console.warn("Could not preload 3D preview:", error));
    timer.current = window.setTimeout(() => {
      if (ticket !== generation.current) return;
      setIntent(mode);
      timer.current = window.setTimeout(cancel, 3000);
    }, 120);
  });
  useEffect(() => {
    if ((!visible && !intent) || View) return;
    if (mode) startPreviewAssets(mode);
    let cancelled = false;
    void loadCanView().then(
      m => { if (!cancelled) setView(() => m.CanView); },
      (error: unknown) => {
        if (!cancelled && visible) onError(translate("The 3D view failed to load: {{error}}", { error: errMsg(error) }));
      },
    );
    return () => { cancelled = true; };
  }, [visible, mode, intent, View, onError]);
  return { CanView: View, intent, prepare, cancel };
}

// The Settings page and the Save Master review are opened rarely, so their modules
// (and the checkbox only the review uses) load on first open, not with the
// editor (#410). The ⌘K palette does the same inside CommandMenu. Like
// CanView, a chunk that fails to load says so where the surface would have
// opened instead of unmounting the editor and its unsaved edits; while one
// loads, DialogLoading keeps the keys off the tab (LazyDialog.tsx).
const RenderSettingsFields = lazy<typeof import("@/components/RenderSettings").RenderSettings>(() => import("@/components/RenderSettings").then(
  (m) => ({ default: m.RenderSettings }),
  (err: unknown) => ({
    default: () => <p className="text-xs text-destructive-text">{loadFailedMessage(translate("Settings"), err)}</p>,
  })));
type MasterSaveReviewProps = Parameters<typeof import("@/components/MasterSaveReview").MasterSaveReview>[0];
const MasterSaveReview = lazy<ComponentType<MasterSaveReviewProps>>(() => import("@/components/MasterSaveReview").then(
  (m) => ({ default: m.MasterSaveReview }),
  (err: unknown) => ({
    default: ({ open, onCancel }: MasterSaveReviewProps) => (
      <DialogLoadFailed title={translate("Save Master")} what={translate("The Save Master review")} err={err}
        open={open} onOpenChange={(o) => { if (!o) onCancel(); }} />
    ),
  })));

/** The document: the master being authored and the label filling it. One
 *  history entry holds both, so a master edit and a value edit undo alike. */
type Doc = { master: Master; label: LabelFile };

/** The asset ids the two page-art layers resolve to while the texture / mask
 *  slots hold art. The slots are fixed roles in both containers
 *  (labelfile.ts's texture/<name>, mask/<name>), so the layers carry no id
 *  of their own; App binds them here and registers the same ids in the
 *  render assets (see withPageArt and the assembly effect). */
/** Shift + an arrow key moves the selection this many points instead of one —
 *  the coarse step, as in every design tool. */
const NUDGE_SHIFT_PT = 10;

/** A fresh label on `master`: nothing filled, no variant on. */
const newLabel = (master: Master): LabelFile =>
  ({ formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} });

/** Mint a new image asset id. One spelling of the format, so every drop
 *  site mints ids a saved project's `ImageLayer.asset` can always resolve
 *  against a customImages entry here, regardless of which added it. */
function mintCustomAssetId(): string {
  return `custom-asset-${crypto.randomUUID().slice(0, 8)}`;
}

/** The page-art layers bound to the loaded slots: a background/mask layer
 *  draws the slot's art (under PAGE_ART_ID) while the slot holds any, and
 *  nothing otherwise — a layer the master switched off is not in `layers`
 *  at all, so switching Background off is what the old eye did. */
function withPageArt(layers: Layer[], hasTexture: boolean, hasMask: boolean): Layer[] {
  return layers.map((l) => {
    if (l.kind !== "image" || (l.role !== "background" && l.role !== "mask")) return l;
    const has = l.role === "background" ? hasTexture : hasMask;
    return { ...l, asset: has ? PAGE_ART_ID[l.role] : "" };
  });
}

/** The "N value(s) benched" notes a rebind reports for what didn't fit. */
const benchedNotes = (dropped: { values: string[]; variants: string[] }): string[] => [
  ...(dropped.values.length ? [translate("{{count}} value benched: {{names}}", { count: dropped.values.length, names: dropped.values.join(", ") })] : []),
  ...(dropped.variants.length ? [translate("{{count}} variant benched: {{names}}", { count: dropped.variants.length, names: dropped.variants.join(", ") })] : []),
];

/** The toast sources (toastId) that report on an editor's own content and go
 *  with its tab: its warnings, and the Switched notice whose Undo acts on it. */
const TAB_TOASTS = ["label-warning", "restore-warning", "image-warning", "switched"] as const;

/** Focuses a layer's value field in the inspector (`<id>-content`, see
 *  contentFor), or clicks it when it is the inspector's T button, which opens
 *  the on-label editor. The inspector mounts a frame or two after a selection, so this
 *  waits for the field. A focused toast control is blurred first: leaving the
 *  toast region any other way lets Sonner hand focus back to whatever held it
 *  before the toast, which would undo this. `stillActive` is read each frame:
 *  the field is found by layer id, which every tab of a master shares, so once
 *  the operator has left the tab the wait must end rather than focus the field
 *  of the tab now in front. */
function focusContentField(layerId: string, stillActive: () => boolean) {
  let framesLeft = 30;
  const focusWhenMounted = () => {
    if (!stillActive()) return;
    const field = document.getElementById(`${layerId}-content`);
    if (!field) {
      if (framesLeft-- > 0) requestAnimationFrame(focusWhenMounted);
      return;
    }
    const held = document.activeElement;
    if (held instanceof HTMLElement && held.closest("[data-sonner-toaster]")) held.blur();
    if (field instanceof HTMLButtonElement) field.click();
    else field.focus();
  };
  requestAnimationFrame(focusWhenMounted);
}

/** What every open path hands to openProject. Each entry point converts
 *  to this shape itself (fileSource for picked Files), so the shared
 *  pipeline never branches on where the bytes came from. The one exception
 *  is `path`, set only when the label came off disk (desktop): its folder
 *  is where the label's masterHint may be read from (masters.ts hintTrusted).
 *  `master` is a crash-recovery snapshot's own master (FileToOpen). */
type LabelSource = { name: string; bytes: Uint8Array; path?: string; master?: RecoveredMaster };
/** A texture or mask slot's state setter, or fillEmpty's wrapper of one. */
type SetSlot = (fn: (old: LoadedRaster | null) => LoadedRaster | null) => void;
const fileSource = async (f: File): Promise<LabelSource> =>
  ({ name: f.name, bytes: await readArchiveFile(f) });

/** "rendered" is the flat label in the 3D scene (CanSceneMode "flat"). */
type ViewMode = "2d" | "can" | "rendered";
/** Which view the preview is in. The 2D divider anywhere between its ends is
 *  "compare": neither Label nor Mask. The status bar and the View menu checks
 *  both read this, so they can't disagree. Exported for tests. */
export const viewState = (mode: ViewMode, split: number) =>
  mode !== "2d" ? mode : split === 0 ? "label" : split === 100 ? "mask" : "compare";
/** The status bar's clickable readouts (zoom, trim size): a faint idle
 *  border so they read as controls, not as text like the readouts beside them.
 *  Zoom puts it on a wrapping label so the "%" sits inside the border. */
const STATUS_CONTROL = "touch:min-h-tap rounded border border-border/60 bg-transparent text-xs text-muted-foreground outline-none hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

/** Focus once when the lazy settings fields mount, not on each settings edit. */
function focusSettings(el: HTMLDivElement | null): void {
  el?.querySelector<HTMLElement>("button, input, [tabindex]")?.focus();
}

/** One segment of a status-bar segmented control (the view and the 1|4 can count). */
const segmentClass = (on: boolean) =>
  `px-2 py-0.5 text-xs touch:min-h-tap touch:min-w-tap outline-none focus-visible:ring-2 focus-visible:ring-ring ${
    on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"}`;
/** The four preview views in keys-1–4 order, as the status bar lists them. */
const VIEWS = [
  { state: "label", label: "Label", id: "view-label" },
  { state: "mask", label: "Mask", id: "view-mask" },
  { state: "rendered", label: "Rendered", id: "view-rendered" },
  { state: "can", label: "Can", id: "view-can" },
] as const;

/** A file the shell wants this editor to open. seq is monotonic — a new
 *  value triggers the open, so a re-render can never re-open. Exactly one
 *  of path (Tauri), handle (FS-Access picker), or file (hidden-input
 *  fallback, a window-dropped .label, or a crash-recovery snapshot — no
 *  save identity) is set. `recovered` is that snapshot's recovery.ts key:
 *  the opened tab stays unsaved, and takes the snapshot over from the key.
 *  `recoveredPath` is the file that tab was bound to (desktop): Save binds
 *  back to it when the shell found that safe (recovery.ts canRebind), and
 *  otherwise a note names it while Save asks where. Its `modifiedAt` is the
 *  snapshot's baseline mtime, carried into the rebound tab's snapshots.
 *  `recoveredMaster` is the snapshot's unsaved master, opened in place of the
 *  one on disk. */
export type FileToOpen = {
  seq: number;
  path?: string;
  handle?: FileSystemFileHandle;
  file?: File;
  recovered?: string;
  recoveredPath?: { path: string; rebind: boolean; modifiedAt?: number };
  recoveredMaster?: RecoveredMaster;
};

/** What the tab strip shows for this document (src/tabs.ts TabMeta — one
 *  definition, so a new field can't drift) — reported through onMeta
 *  whenever any field changes. */
export type DocumentMeta = TabMeta;

type DocumentEditorProps = {
  active: boolean;
  /** Hidden, but among the last tabs shown: see useRenderSource's keepSource. */
  keepSource?: boolean;
  fileToOpen: FileToOpen | null;
  /** Reports fileToOpen's attempt finished (success or failure), so the
   *  shell can drop the queued entry. Called after onMeta has reported the
   *  open, so the tab's meta claims it from then on. `cancelled`: the
   *  operator backed out (the different-master prompt's Cancel, or its Locate
   *  picker's), so a tab made only for this open can go again (#553). */
  onOpenSettled: (seq: number, cancelled: boolean) => void;
  onMeta: (meta: DocumentMeta) => void;
  /** Shell-owned slot this editor assigns its save fn into on every render;
   *  resolves false when the user cancels the save dialog. */
  saveSlot: { current: (() => Promise<boolean>) | null };
  /** Shell-owned slot for the close prompt's Save on a tab with master
   *  edits: runs this editor's Save Master (straight to the file, or the
   *  review when the label has something to promote) and resolves true only
   *  once the master file is written (false on Cancel or a failed save).
   *  Omitted by tests mounting a lone editor. */
  masterSaveSlot?: { current: (() => Promise<boolean>) | null };
  /** Shell-owned slot reading the browser file this tab saves to, so the
   *  shell can spot a second pick of it. Omitted by tests mounting a lone editor. */
  fileHandleSlot?: { current: (() => FileSystemFileHandle | null) | null };
  /** The Document Settings knobs (DPI/bleed/corner/edge) — shell-owned. */
  render: RenderSettings;
  onRenderChange: (render: RenderSettings) => void;
  onOpenProject: () => void;
  onNewTab: () => void;
  onCloseTab: () => void;
  onCheckForUpdates: () => void;
  /** An update is installed and awaits a relaunch (relabels the app menu). */
  updateInstalled?: boolean;
  /** Ref callback for the tab-strip host: the ACTIVE editor mounts an empty
   *  slot just under its menubar row and the shell portals the strip into it. */
  updateStatusHost?: (el: HTMLDivElement | null) => void;
  tabStripHost: (el: HTMLDivElement | null) => void;
  /** Where this tab's crash-recovery snapshot lives (recovery.ts); omitted
   *  (tests mounting a lone editor) means no snapshots. */
  recoveryKey?: string;
};

// memo is load-bearing: every keystroke in any tab updates the shell's tab
// list (onMeta → title/dirty), and without the bail every HIDDEN editor's
// body would re-run per keystroke. It only holds if the shell passes
// identity-stable props to inactive editors (see TabsShell's extrasFor).
export const DocumentEditor = memo(function DocumentEditor({
  active, keepSource, fileToOpen, onOpenSettled, onMeta, saveSlot, masterSaveSlot, fileHandleSlot, render, onRenderChange,
  onOpenProject, onNewTab, onCloseTab, onCheckForUpdates, updateInstalled, tabStripHost, updateStatusHost,
  recoveryKey,
}: DocumentEditorProps) {
  const t = useCachedT();
  // The document lives in a history stack, not plain useState — every edit
  // that goes through `edit` (all of them) is undoable, master and label
  // alike. Swapped wholesale on Open through resetDocument.
  const { value: doc, past, future, set: setDoc, reset: resetDoc, undo, redo, ownsStep, canUndo, canRedo } =
    useHistory<Doc>(() => { const m = starterMaster(); return { master: m, label: newLabel(m) }; });
  const { master, label } = doc;
  const docRef = useRef(doc);
  docRef.current = doc;
  const fileToOpenRef = useRef(fileToOpen);
  fileToOpenRef.current = fileToOpen;
  /** Shared by boot-restore and File/OS open so they cannot interleave
   *  resetDocument / asset writes. openedSeq !== 0 means an open has claimed
   *  this editor — restore must not run (or continue) after that. */
  const openedSeq = useRef(0);
  // Set by missingMasterChoice when the operator cancels; reset by each
  // fileToOpen attempt and reported through onOpenSettled.
  const openCancelled = useRef(false);
  const openChain = useRef<Promise<void>>(Promise.resolve());
  /** A finished fileToOpen attempt, until the effect below reports it. */
  const [openSettled, setOpenSettled] = useState<{ seq: number; cancelled: boolean } | null>(null);
  const [bootReady, setBootReady] = useState(false);
  // The master as of the last open/save — the baseline the "unsaved master
  // edits" dot (Save Master) compares against, itemised by masterChanges.
  const pristineMaster = useRef(doc.master);
  // Bumped by every save/open so the memo below re-reads the ref.
  const [savedTick, repaintMasterDirty] = useState(0);
  // THE WORKING VERSION: the variant the canvas is drawing, which is also the
  // one a promotion lands in (docs/plans/label-first-editing.md, Task 12).
  // It is READ OFF THE LABEL rather than held beside it: the master Select
  // names one version and switching moves `enabledVariants` (showVersion), so
  // the label already records the answer — and undo restores the version along
  // with the variant that created it. Last enabled wins, the same rule
  // resolveLayers and the row badges use.
  const version = label.enabledVariants.at(-1) ?? null;
  /** Which save the review dialog is standing in front of, or null. */
  const [pendingSave, setPendingSave] = useState<{ as: boolean } | null>(null);
  /** The close prompt's Save waiting on a master save (masterSaveSlot):
   *  told whether it ended in a written master. A ref, so a replaced
   *  pendingSave or an unmount can't strand it. */
  const reviewDone = useRef<((saved: boolean) => void) | null>(null);
  const settleReview = (saved: boolean) => {
    reviewDone.current?.(saved);
    reviewDone.current = null;
  };
  /** A finished Save Master's outcome, held for one commit so reviewDone
   *  hears it only after onMeta has reported the new masterUnsaved. */
  const [reviewEnded, setReviewEnded] = useState<boolean | null>(null);
  // What a Save Master would write: the structural and fill-contract edits
  // already in the master, plus this label's overrides offered for promotion.
  // Itemised ONLY while the dialog is up — every property edit is a label
  // override now, so this memo's inputs change on every pointermove of a drag,
  // and walking the whole master and its variants at pointer rate to answer
  // "is anything dirty" was most of a drag's work.
  const masterChangeList = useMemo(
    () => (pendingSave
      ? masterChanges(pristineMaster.current, master, label, version ?? undefined) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- savedTick re-reads the ref
    [pendingSave, master, label, version, savedTick]);
  // The dirty flag is the cheap superset of the same question: the template
  // moved, or the label holds an override that a save could offer to promote.
  // It enables File → Save Master… (so overrides can still be promoted) and
  // can do so for an override that happens to equal what the master already
  // says — the review then opens with nothing in it, which is the honest
  // answer to "what would this save write?". The picker's pink button reads
  // templateMoved alone: an override is this beer's, saved by ⌘S.
  // Only the master compare is worth memoizing, and it depends on `master`
  // alone — keeping `label.overrides` out of the deps stops a drag's
  // per-pointermove override writes from re-walking the whole master.
  const templateMoved = useMemo(
    () => masterDiff(pristineMaster.current, master),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- savedTick re-reads the ref
    [master, savedTick]);
  const masterDirty = templateMoved || Object.keys(label.overrides ?? {}).length > 0;

  // Which layers the inspector shows — Figma's model: an ordered selection
  // plus an anchor a shift-range extends from, driven by the Layers list or
  // PreviewCompare's click-to-select (selection.ts).
  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const selected = selection.ids;
  // The Layers list's rows: every resolved layer (values applied, disabled
  // kept) in draw order, plus the layers an off variant would add. One
  // resolve per master/label change; the inspector reads the same rows.
  const { rows, errors, warnings: resolveWarnings } = useMemo(() => layerRows(master, label), [master, label]);
  const rowById = useMemo(() => new Map(rows.map((r) => [r.layer.id, r])), [rows]);
  const { phone, narrow } = usePhoneLayout();
  const coarse = useMedia(COARSE);
  /** Controlled so View → Layers and the palette can toggle and check it;
   *  ⌘B stays the provider's guarded listener. Starts closed on a phone,
   *  where it covers the preview; later size changes leave it as it is. */
  const [sidebarOpen, setSidebarOpen] = useState(!phone);
  const layersToggle = useRef<HTMLButtonElement>(null);
  const renameSelected = useRef<(() => void) | null>(null);
  /** At least one selected id is a layer that exists (undoing an add leaves
   *  its id selected). */
  const removable = selected.some((id) => rowById.has(id));
  /** Selection mode (LayerList): row taps toggle. It holds the selection the
   *  list last made in the mode, so anything else that sets the selection (a
   *  canvas pick, Add layer, Remove) ends it; so do no live layer selected
   *  and Layers closing. A later tap on a row then picks one layer again. */
  const [modeSelection, setModeSelection] = useState<Selection | null>(null);
  const selecting = modeSelection === selection && removable && sidebarOpen;
  if (modeSelection && !selecting) setModeSelection(null);
  /** Layers is open over the editor on a phone: what it covers leaves the
   *  Tab order and the screen reader (`inert`). The Layers toggle and the
   *  panel stay reachable, so Escape, the toggle and the backdrop still close it. */
  const covered = phone && sidebarOpen;
  /** Close Layers: every close runs this (Escape, a row tap, Add layer, and
   *  through the provider's onOpenChange the backdrop, the toggle and ⌘B).
   *  Focus inside the panel moves to the Layers toggle: the panel goes inert
   *  as it closes, and focus would fall to the page. (The Add layer menu
   *  hands focus to the toggle itself, LayerList's addFocus.) */
  const closeLayers = useStableCallback(() => {
    if (document.activeElement?.closest('[data-slot="sidebar-container"]')) layersToggle.current?.focus();
    setSidebarOpen(false);
  });
  // Escape closes the Layers overlay. Heard on <html> as it bubbles: after
  // React's handlers, so Escape a field, the list's drag or anything else
  // already handled (defaultPrevented) stays theirs; and before the inspector
  // Sheet's listener on the document, which keeps the layer selected for an
  // Escape marked handled (see its onOpenChange). An open menu or list and a
  // modal dialog keep their own Escape too.
  useEffect(() => {
    if (!active || !phone || !sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTypingTarget(e.target) || dialogOpen()) return;
      if (e.target instanceof Element && e.target.closest('[role="menu"], [role="listbox"]')) return;
      e.preventDefault();
      closeLayers();
    };
    const html = document.documentElement;
    html.addEventListener("keydown", onKey);
    return () => html.removeEventListener("keydown", onKey);
  }, [active, phone, sidebarOpen, closeLayers]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Leaving the Settings page from the keyboard, wherever focus is: ⌘, again
  // (the command itself is blocked while the page is up, see the page), or
  // Escape unless a field or an open list is using it.
  useEffect(() => {
    if (!settingsOpen || !active) return;
    const onKey = (e: KeyboardEvent) => {
      const comma = e.key === "," && (e.metaKey || e.ctrlKey);
      const target = e.target instanceof Element ? e.target : null;
      const claimed = e.defaultPrevented || isTypingTarget(e.target) || !!target?.closest('[role="listbox"]');
      if (!comma && (e.key !== "Escape" || claimed)) return;
      e.preventDefault();
      setSettingsOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [settingsOpen, active]);
  const guides = useMemo(
    () => guideLines({ physical: master.physical, guides: master.guides }),
    [master.physical, master.guides]);
  const [texture, setTexture] = useState<LoadedRaster | null>(null);
  const [mask, setMask] = useState<LoadedRaster | null>(null);
  // Every per-id image asset this document carries: image layers' art,
  // collab logos included (an image layer's value is a key here).
  const [customImages, setCustomImages] = useState<Record<string, CustomFile>>({});
  /** False once this tab has unmounted (set by the unmount cleanup that
   *  releases `held`): every asset commit checks it (#432). */
  const alive = useRef(true);
  const savedAssetsRef = useRef({ texture, mask, customImages });
  savedAssetsRef.current = { texture, mask, customImages };
  // The layers that DRAW: enabled, values applied, page art bound to the
  // loaded slots. What the preview (through useSettledQr), the hit boxes, the
  // drag targets and the exports all plan from.
  const drawLayers = useMemo(() => withPageArt(
    rows.filter(rowDraws).map((r) => r.layer),
    !!texture, !!mask,
  ), [rows, texture, mask]);
  const pageOn = (role: "background" | "mask") =>
    drawLayers.some((l) => l.kind === "image" && l.role === role);
  /** A row or canvas click, resolved against the anchor and the list's row
   *  order (front to back). A background click (null) clears everything. */
  const clearSelection = () => setSelection(EMPTY_SELECTION);
  const listOrder = () => rows.map((r) => r.layer.id).reverse();
  const pick = (id: string | null, mods: { shift?: boolean; toggle?: boolean }) => {
    if (id === null) { clearSelection(); return; }
    const order = listOrder();
    setSelection((s) => resolveSelect(s, id, mods, order));
  };
  // The layer the inspector shows: the most recently picked one, passing
  // over page art while another layer is selected. Page art has no Position
  // or Style, so a range ending on Background would otherwise leave the sheet
  // with nothing the selection shares.
  const picked = [...selected].reverse().flatMap((id) => rowById.get(id) ?? []);
  const inspected = picked.find((row) => !isPage(row.layer)) ?? picked[0];
  // Keep the current task open when switching layers. Deselect to start fresh.
  const [inspectorSection, setInspectorSection] = useState<InspectorSection | null>(null);
  if (!inspected && inspectorSection) setInspectorSection(null);
  // The layer being edited in place on the preview, if any (reported by
  // PreviewCompare). While set, planLayers skips it via the render source's
  // skip set so the editor's live DOM text IS the layer — no doubled glyphs.
  const [editSession, setEditSession] = useState<string | null>(null);
  // For the once-registered Delete and nudge listeners: the session owns
  // those keys even when a press beside its box left focus on <body>.
  const editSessionRef = useRef(editSession);
  editSessionRef.current = editSession;
  // Each in-place session's history key: its edits fold into one step, and an
  // undo mid-session (which clears the key) makes the next edit a step of its own.
  const inPlaceSessions = useRef(0);
  const inPlaceStep = (first: boolean): string => {
    if (first) inPlaceSessions.current += 1;
    return `in-place-${inPlaceSessions.current}`;
  };
  const [layerHover] = useState(createLayerHover);
  const [transforming, setTransforming] = useState(false);
  // The header carries no messages; everything reported here is a toast
  // (notify.ts). One that stays true until fixed belongs to the source that
  // raised it (useOwnedToast): its clear() dismisses only its own, so one
  // source's success never wipes another's error (#473, #511), and it shows
  // only while this tab is in front. renderError is the renderers' message
  // (every good frame clears it).
  const [renderError, setRenderError] = useState("");
  // Each one-off error, and each open, save or load message that stays until
  // closed, owns one toast id in this editor, so a repeat replaces it instead of
  // stacking another (notify.ts). A Saved toast fades on its own and needs no
  // id; a Switched toast has one so a second switch replaces the first.
  const toastBase = useId();
  const toastId = (source: string) => `${toastBase}:${source}`;
  // A warning about this editor's own content (the label or master it opened,
  // the master it saved) goes with the tab, and so does the Switched notice, as
  // its Undo would act on a closed editor. Load and save failures stay up: no
  // other part of the editor reports them.
  useEffect(() => () => {
    for (const source of TAB_TOASTS) notify.dismiss(`${toastBase}:${source}`);
  }, [toastBase]);
  // The document the Switched toast's Undo applies to (commitRebind). Once the
  // document is any other, that Undo could only do nothing, so the toast goes.
  const switchedDoc = useRef<Doc | null>(null);
  useEffect(() => {
    if (!switchedDoc.current || doc === switchedDoc.current) return;
    switchedDoc.current = null;
    notify.dismiss(`${toastBase}:switched`);
  }, [doc, toastBase]);
  const reportLoadError = (text: string) => { notify.error(text, { id: toastId("load-error") }); };
  // A failed label Save has a toast of its own, so the next Save that works can
  // dismiss it without touching an open or load failure.
  const reportSaveError = (text: string) => { notify.error(text, { id: toastId("save-error") }); };
  // A .label whose master can't be found asks what to open it on; openProject
  // awaits `choose` (missingMasterChoice).
  const [missingMaster, setMissingMaster] = useState<{
    id: string; where: string; current: string; choose: (c: "current" | "locate" | null) => void;
  } | null>(null);
  // Bumped wherever this tab changes the library (a row remembered, removed
  // or retired): the index lives in localStorage, so nothing else in the
  // document changes. `library` below is read once per bump, not on every
  // render (a pan or wheel renders per event). Another tab's changes are
  // picked up when this tab comes to the front, another window's through
  // the storage event.
  const [libraryTick, refreshLibrary] = useReducer((n: number) => n + 1, 0);
  // Divider position reported by PreviewCompare (% of width showing
  // white-ink), so the View menu can check off whichever end it sits at.
  const [split, setSplit] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>("2d");
  // How many cans the 3D view shows — one, or the 2x2 four-pack.
  const [cans, setCans] = useState<1 | 4>(1);
  // The Rendered view's bend, % of the can's curvature. A subtle default.
  // ponytail: per-tab and unsaved; move to Settings if it should persist.
  const [curvePct, setCurvePct] = useState(15);
  const previewPane = useRef<HTMLDivElement>(null);
  usePreviewToastAnchor(previewPane, active);
  const canView = useRef<CanViewHandle>(null);
  const previewRef = useRef<PreviewCompareHandle>(null);
  const {
    zoom, liveView, zoomLayer, zoomField, camZoomPct, carried, onCameraChange,
    zoomDraft, setZoomDraft, zoomTo, applyTypedZoom, panning, onPanStart, onPanMove, onPanEnd,
    onPanePointerDownCapture, onPaneClickCapture,
  } = useZoomPan(viewMode === "2d", previewPane, canView, previewRef);
  // The 3D scene's mode: Rendered shows the flat label, Can its count.
  let canSceneMode: CanViewProps["mode"] = cans === 4 ? "pack" : "can";
  if (viewMode === "rendered") canSceneMode = "flat";
  const twoD = viewMode === "2d";
  const surfaceMode = twoD ? null : canSceneMode;
  const surface = useMemo(() => surfaceMode ? new EditSurface() : undefined, [surfaceMode]);
  const shownZoomPct = viewMode === "2d" ? Math.round(zoom * 100) : camZoomPct;
  const view = viewState(viewMode, split);
  // The status bar's "Compare" note, which the view group points at so a
  // screen reader hears the state too. useId: each open tab has its own.
  const compareId = useId();
  // Published to layout.ts during render, not from an effect: the rulers
  // and the px length unit read PAGE and OUTPUT_DPI while rendering.
  // ACTIVE editor only: a hidden editor's memo bail freezes its `render`.
  if (active) {
    setLayoutBleed(render.bleedIn);
    setOutputDpi(render.dpi);
    setCmykPdf(render.cmykPdf, render.printerProfile);
  }

  /** Return to the 2D compare at one end. The divider resize is deferred a
   *  frame: while a 3D mode is up the compare sits in a display:none wrapper
   *  with zero width. */
  const show2d = (which: "art" | "mask") => {
    setViewMode("2d");
    requestAnimationFrame(() => {
      if (which === "art") previewRef.current?.showArt();
      else previewRef.current?.showMask();
    });
  };
  // Visibility and units are view preferences. A guide used for positioning
  // belongs to the layer, even when guides are hidden.
  const {
    showRulers, setShowRulers, unit, setUnit, showGuides, setShowGuides, lightDeg, setLightDeg,
    moreTypography, setMoreTypography, morePosition, setMorePosition,
  } = useViewPrefs(active);
  const [theme, setTheme] = useTheme();
  // Rulers locks the master's margin inset behind an unlock.
  const marginPt = master.guides.top ?? DEFAULT_MARGIN_PT;

  /** Whether the document differs from the last saved/opened project —
   *  File → Save Label disables while clean. Clear it ONLY after a completed open
   *  or save: the shell reads false as "holds a file" (tabs.ts isPristine). */
  const [dirty, setDirty] = useState(true);
  /** Whether the user has actually touched this document — the shell
   *  prompts about closing a tab only when edited AND unsaved (tabs.ts). */
  const [edited, setEdited] = useState(false);
  const editedRef = useRef(edited);
  editedRef.current = edited;
  /** Boot-restore's resetDocument goes through swapLoaded, which markDirty.
   *  While this is set they must not flip `edited` — an untitled tab has to
   *  stay pristine so an OS-open can reuse it, and a keystroke during the
   *  await must not be cleared afterwards. */
  const restoringRef = useRef(false);
  const markDirty = () => { setDirty(true); exportStale(); if (!restoringRef.current) setEdited(true); };

  /** THE write path. Every document edit is a pure Doc → Doc transition
   *  (model/edit.ts), recorded as one history entry; `coalesce` folds a
   *  gesture's many updates (a drag, an in-place text session) into one undo
   *  step, and an inspector field passes its id so its typing is one step of
   *  its own — see history.ts's `Coalesce`. Computed against the doc THIS render
   *  sees so a no-op can return before marking the tab dirty. Returns whether
   *  the edit was recorded (false for a no-op or a rejected edit). */
  const edit = (fn: (d: Doc) => Doc, coalesce?: Coalesce): boolean => {
    // Binding check on every result, both applications below — see checkLabelBindings (#93).
    const checked = (d: Doc) => { const n = fn(d); return n === d ? n : checkLabelBindings(n, d); };
    let next: Doc;
    try {
      next = checked(doc);
    } catch (err) {
      // parseMaster / checkLabelBindings refusals
      notify.error(errMsg(err), { id: toastId("edit-refused") });
      return false;
    }
    if (next === doc || (next.master === doc.master && next.label === doc.label)) return false;
    // Always mark edited: boot-restore's restoringRef only suppresses
    // swapLoaded/onTexture, not a keystroke while assets are still loading.
    setDirty(true);
    setEdited(true);
    exportStale();
    setDoc((d) => (d === doc ? next : checked(d)), coalesce);
    return true;
  };
  const editMaster = (fn: (m: Master) => Master, coalesce?: boolean) =>
    edit((d) => ({ ...d, master: fn(d.master) }), coalesce);
  const editLabel = (fn: (l: LabelFile) => LabelFile, coalesce?: boolean) =>
    edit((d) => ({ ...d, label: fn(d.label) }), coalesce);
  /** A DESIGN edit on one layer — position, style, policy, geometry: lands in
   *  the LABEL as an override, never in the master. The master is the template
   *  and changes only through the reviewed Save Master (see edit.ts's
   *  patchLayers for the rule). */
  const patch = (id: string, p: DeepPartial<Layer>, coalesce?: Coalesce) =>
    patchMany([[id, p]], coalesce);
  /** patch for several layers in ONE doc edit (one clone, one undo entry) —
   *  a group drag patches every selected layer per pointermove. */
  const patchMany = (entries: [string, DeepPartial<Layer>][], coalesce?: Coalesce) =>
    edit((d) => patchLayers(d, entries), coalesce);
  /** An image layer holding raster art (PNG/JPEG), which has no plate toggle. */
  const isRaster = (l: Layer) =>
    l.kind === "image" && (customImages[l.asset]?.image.kind ?? "svg") !== "svg";
  /** The other selected layers a change to layer `id` may also reach: the
   *  rest of the selection when `id` is in it (gestureIds), as multiEdit.ts
   *  reads them. */
  const peersOf = (id: string): Peer[] => gestureIds(selected, id).flatMap((k) => {
    const row = k === id ? undefined : rowById.get(k);
    return row ? [{ layer: row.layer, raster: isRaster(row.layer) }] : [];
  });
  /** patch for an inspector or Layers-row change: `p` on `layer`, and its
   *  share on every other selected layer that has the same control
   *  (multiEdit.ts's sharedPatch), as one undo step. */
  const shared = (layer: Layer, p: DeepPartial<Layer>) => sharedPatch(layer, peersOf(layer.id), p);
  const patchShared = (layer: Layer, p: DeepPartial<Layer>) => patchMany(shared(layer, p));
  /** A layer's CONTENT: always a fill value into the label, for any layer. */
  const setContent = (layer: Layer, value: LayerValue, coalesce?: Coalesce) =>
    edit((d) => setContentIn(d, layer.id, value), coalesce);
  /** Wrap a mutation that bypasses `edit` (undo/redo) so it still marks
   *  the document dirty. */
  const mutating = (fn: () => void) => () => { markDirty(); fn(); };

  /** Add layer: a default layer of `kind` on top, selected. An image layer
   *  starts empty; its inspector well loads the art. On the base version it
   *  goes into the LABEL (addLabelLayer), so ⌘S keeps it; while a variant is
   *  switched to it goes into that variant's diff, which is template work
   *  saved by Save Variant. */
  function onAddLayer(kind: AddLayerKind) {
    if (kind === "mask") {
      setInspectorSection(null);
      show2d("mask");
    }
    if (version === null) {
      const { doc, id } = addLabelLayer({ master, label }, kind);
      const layer = doc.label.overrides![id];
      edit((d) => ({ ...d, label: { ...d.label, overrides: { ...d.label.overrides, [id]: layer } } }));
      setSelection({ ids: [id], anchor: id });
      return;
    }
    const { master: next, id } = addLayer(master, kind, { variant: version });
    edit((d) => ({ ...d, master: d.master === master ? next : addLayer(d.master, kind, { variant: version }).master }));
    setSelection({ ids: [id], anchor: id });
  }
  const duplicateLayer = useStableCallback((sourceId: string) => {
    const layer = rowById.get(sourceId)?.layer;
    if (!layer || isPage(layer)) return;
    // A copy can land in a different variant, where its binding target
    // doesn't exist. Keep its measured position instead of a dangling link.
    let source = layer;
    if (bindingOf(layer)) {
      const box = rowBoxes()?.get(layer.id);
      if (!box) { waitForBoxes(); return; }
      source = applyDiff(layer, unbindPatch(layer, box));
    }
    const scope = version ?? undefined;
    const { doc: next, id } = duplicateLayerIn(doc, source, scope);
    if (edit((d) => d === doc ? next : duplicateLayerIn(d, source, scope, id).doc))
      setSelection({ ids: [id], anchor: id });
  });

  /** Just after a tab switch the render source is still assembling, so there
   *  are no layer boxes yet, and a layer others bind to can't be removed
   *  without them (#708). A failed assembly never brings them, so it doesn't
   *  count: the edit's own refusal then says why. */
  const assembling = () => !canvasAssets && !assetsFailed;
  /** Box-dependent edits report pending loads and failed loads separately. */
  const waitForBoxes = () => assetsFailed
    ? notify.error(t("Cannot change guides because the label could not load. Fix the loading error and try again."), { id: toastId("still-loading") })
    : notify.info(t("Still loading."), { id: toastId("still-loading") });
  function onRemoveLayer(id: string) {
    // The selection can hold an id that no longer exists (an undone add, a
    // deleted variant's layer); removing it would throw and delete nothing.
    const ids = gestureIds(selected, id).filter((k) => rows.some((r) => r.layer.id === k));
    const bound = rows.some(({ layer }) => layer.binding && ids.includes(layer.binding.to));
    if (bound && assembling()) { waitForBoxes(); return; }
    const boxes = rowBoxes();
    if (edit((d) => ids.reduce((next, key) => removeLayerIn(next, key, boxes), d)))
      setSelection((s) => ({ ids: s.ids.filter((x) => !ids.includes(x)),
        anchor: s.anchor && ids.includes(s.anchor) ? null : s.anchor }));
  }
  /** Switch the working version: what the canvas draws, and what a promotion
   *  in the Save Master review would be written into. The Select names one
   *  version and that is the one you see — switching to a variant shows it,
   *  and going back to the base hides it again (edit.ts's showVersion). */
  function switchVersion(id: string | null) {
    editLabel((l) => showVersion(l, version, id));
  }

  /** The master Select's "New Variant" (and the command of the same name): a
   *  fresh empty variant, switched on for this label
   *  and offers its own Add layer submenu. Named
   *  "Variant N"; rename is a master-file edit for now. */
  /** Returns the minted id so the picker can open its rename box on the new
   *  row — MasterPicker.onNewVariant is typed `() => string` for that. */
  function onNewVariant(): string {
    // Minted outside the edit so the id is in hand for the version switch —
    // `edit`'s callback stays a pure Doc → Doc.
    const { master: m, id } = addVariant(master);
    // Switched to, like any other version: the new one is what you see.
    edit((d) => ({ master: m, label: showVersion(d.label, version, id) }));
    return id;
  }

  /** Inline rename of a variant, from the picker. A master-file edit. */
  function onRenameVersion(id: string, name: string) {
    editMaster((m) => renameVariant(m, id, name));
  }

  /** Delete a variant and stop showing it. One undoable edit, so it needs no
   *  confirm of its own. */
  function onRemoveVersion(id: string) {
    // Like onRemoveLayer: a layer the variant adds may have dependants that
    // need boxes. A dry run without boxes finds out (#766).
    const needsBoxes = () => {
      try {
        removeVariantIn(doc, id);
        return false;
      } catch {
        return true;
      }
    };
    if (assembling() && needsBoxes()) { waitForBoxes(); return; }
    // Its own undo step, never folded into a quick edit before it: the
    // picker's note promises one ⌘Z brings the variant back (#426).
    edit((d) => removeVariantIn(d, id, rowBoxes()), false);
  }

  /** The dot-paths deviating from the master on the inspected layer, kept
   *  APART by source — see overrideBadges, which holds the rule. */
  const overridden = useMemo(() => (
    inspected
      ? overrideBadges(master, label, inspected.layer.id)
      : { variant: new Set<string>(), label: new Set<string>() }
  ), [inspected, master, label]);
  /** Per-property reset, targeted by SOURCE rather than by precedence: the
   *  badge says which one it clears and passes it here, so clearing a label
   *  edit can never silently rewrite a variant in the master file. Always
   *  open a step, even when resetting immediately after a quick edit. */
  const resetOverride = (path: string, source: "variant" | "label") => {
    if (!inspected) return;
    const id = inspected.layer.id;
    if (source === "label") {
      // Like an edit, a label reset reaches every selected layer that has the
      // control and overrides it. A variant reset rewrites the master, so it
      // stays with the one layer whose badge was clicked.
      const also = peersOf(id).filter((o) => sharesPath(inspected.layer, o, path)).map((o) => o.layer.id);
      editLabel((l) => also.reduce((next, k) =>
        getPath(next.overrides?.[k], path) === undefined ? next : clearLabelOverride(next, k, path),
      clearLabelOverride(l, id, path)), false);
      return;
    }
    edit((d) => {
      let m = d.master;
      for (const v of m.variants) {
        if (d.label.enabledVariants.includes(v.id) && overriddenPaths(m, v.id, id).has(path))
          m = clearOverride(m, v.id, id, path);
      }
      return { ...d, master: m };
    }, false);
  };

  // The font gate right here and the preview's asset assembly (below) fail on
  // the same missing font, so they report through one owned toast, not two. Its
  // clear() leaves an image or texture error alone (#511).
  const assetError = useOwnedToast(active);
  // Warm the face-aware measure for the families this label uses (the single
  // font gate) and surface a font-load failure early. Only the master's
  // family and the layers' overrides load (#411); picking another family
  // changes fontKey and loads it. The planner callers below each await
  // loadLabelFaces themselves, so nothing here is stored. Every listed row
  // counts, disabled ones too, since the inspector measures those boxes.
  const family = fontFamilyOf(master, importedFamilies());
  const fontKey = useMemo(() => usedFontFamilies(family, rows.map((r) => r.layer)).join(","), [family, rows]);
  const fontOverrides = useMemo(() => fontKey.split(",").slice(1) as FontFamilyId[], [fontKey]);
  useEffect(() => {
    let cancelled = false;
    loadLabelFaces(family, fontOverrides)
      .catch((error) => { if (!cancelled) assetError.set(errMsg(error)); });
    return () => { cancelled = true; };
  }, [family, fontOverrides, assetError]);

  // Which instance the window/document-level key listeners below belong to.
  const activeRef = useRef(active);
  activeRef.current = active;

  // ⌘Z / ⇧⌘Z (and ⌘Y) for the history, marking the document dirty like the
  // menu commands do. Inert while a text field has focus — there the
  // browser's own per-field undo is the one the user means — or a modal
  // dialog is open, which must not change the canvas behind it (#225, #244).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return; // a hidden tab owns no shortcuts
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      if (!e.metaKey && !e.ctrlKey) return;
      if (isTypingTarget(e.target) || dialogOpen()) return;
      e.preventDefault();
      // History moves bypass `edit`; without mutating, ⌘Z after a save left the tab clean (#76).
      // Nothing to step over is a no-op, as the disabled menu item is.
      const redoing = key === "y" || e.shiftKey;
      if (redoing ? canRedo : canUndo) mutating(redoing ? redo : undo)();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mutating only calls state setters and reads a ref; a stale copy is equivalent
  }, [undo, redo, canUndo, canRedo]);

  // Figma-style bare keys plus the ⌘-modified file and export commands.
  // Registered once — reads the table through a ref.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (e.altKey) return;
      const mods = e.metaKey || e.ctrlKey ? (e.shiftKey ? "⇧⌘" : "⌘") : undefined;
      if (!mods && e.shiftKey) return;
      // The BARE keys (1/2/3/r/g) stand aside where they are someone else's
      // input: a text field, a dialog, or a popup — a menu, a Select's
      // typeahead, the inspector. The ⌘ shortcuts stay live in fields and
      // popups — ⌘S saves from inside a field.
      if (!mods) {
        const owner = keyOwner(e.target);
        if (owner && owner !== "widget") return;
      }
      // ⌘+ is Zoom In as well as ⌘=: "+" is Shift+= on a US keyboard (so it
      // arrives as ⇧⌘) and a key of its own on many others.
      const lookup = () => e.key === "+" && mods
        ? commandsRef.current.find((c) => c.id === "zoom-in")
        : commandsRef.current.find((c) => c.key === e.key.toLowerCase() && c.mods === mods);
      if (!lookup()) return;
      // The key is the app's even while its command is disabled: ⌘S on a
      // clean document must not fall through to the browser's Save Page.
      e.preventDefault();
      // Nor does a modal dialog let ⌘W, ⌘S… reach the tab behind it (#244).
      if (dialogOpen()) return;
      // Looked up again after the commit: a draft can dirty the document and
      // enable the command, and it must run against the committed doc. (The
      // phone header's Undo and Redo do the same, through runAfterDraft.)
      commitFieldDraft();
      const cmd = lookup();
      if (cmd && !cmd.disabled) cmd.run();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Position hides the content field, but an explicit edit must still reach it.
  function editContent(id: string) {
    if (!phone && inspectorSection === "position") setInspectorSection(null);
    focusContentField(id, () => activeRef.current);
  }

  // Enter edits the current value from the canvas. Focused controls (including
  // a Layers row's own Enter action) always keep their native activation.
  const editSelected = useStableCallback((e: KeyboardEvent) => {
    if (!activeRef.current || e.key !== "Enter" || e.repeat || e.defaultPrevented
      || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.isComposing
      || (e.target !== document.body && e.target !== previewRef.current?.getPageElement())
      || dialogOpen() || selected.length !== 1
      || !inspected || inspected.layer.kind === "image" || editSession) return;
    e.preventDefault();
    editContent(inspected.layer.id);
  });
  useEffect(() => {
    document.addEventListener("keydown", editSelected);
    return () => document.removeEventListener("keydown", editSelected);
  }, [editSelected]);

  // Arrow-key nudge for the selection: 1pt a press, 10pt with shift. Inert
  // while typing, like undo and the bare-key commands; registered once and
  // reading the live move through a ref, like the command table above.
  const nudgeRef = useRef<(dx: number, dy: number, held: boolean) => void>(() => {});
  useEffect(() => {
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return; // ⌘← is "go back", not a nudge
      const step = steps[e.key];
      if (!step) return;
      // A field, popup, the inspector or a roving-focus widget owns the arrow
      // keys while it holds focus: nudging the canvas behind an open Select
      // (and eating the key the list needs) is never what the arrow meant.
      // A modal dialog blocks the canvas wherever focus is (#244), and an
      // in-place session keeps its layer still.
      if (keyOwner(e.target) || dialogOpen() || editSessionRef.current) return;
      // Already handled on the way up — the 3D can's OrbitControls pan and
      // rotate on the arrows and preventDefault them.
      if (e.defaultPrevented) return;
      e.preventDefault();
      const by = e.shiftKey ? NUDGE_SHIFT_PT : 1;
      nudgeRef.current(step[0] * by, step[1] * by, e.repeat);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Delete / Backspace removes the selected layers (the Remove Layer
  // command) when focus is on the canvas or the page and no in-place
  // session is open. Gated like the nudge:
  // a field, popup, the inspector or a widget owns the key, and so does a
  // focused Layers row, which removes with its own focus hand-off. So does
  // any other focused button (a toolbar control) and anything inside the
  // toast region (its buttons, and the toasts and list focus lands on). Sonner
  // removes a toast after its action runs, which drops focus onto the page, so
  // an action that selects a layer must move focus itself (focusContentField).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current || (e.key !== "Delete" && e.key !== "Backspace")) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (keyOwner(e.target) || dialogOpen() || editSessionRef.current) return;
      if ((e.target as Element | null)?.closest?.("[data-layer-id], button, [data-sonner-toaster]")) return;
      const cmd = commandsRef.current.find((c) => c.id === "layer-remove");
      if (!cmd || cmd.disabled) return;
      e.preventDefault();
      cmd.run();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Invalid filled values (such as a bad UPC) block exports. An export command
  // on a blocked label builds nothing and shows the "Can't export yet" toast
  // (guardExport), whose Show layer selects the first of them and focuses its
  // value field; the Layers list marks each with a dot.
  const errorList = Object.entries(errors).map(([id, e]) => `${rowById.get(id)?.layer.name ?? id}: ${e}`);
  const blocked = errorList.length > 0;
  const selectInvalidLayer = (id = Object.keys(errors)[0]) => {
    if (!id) return;
    setSelection({ ids: [id], anchor: id });
    editContent(id);
  };
  /** Tab in a layer's text, barcode or QR field: selects the next layer down
   *  the Layers list that draws and has one of those fields, and focuses it.
   *  False when there is none, so the key keeps its normal focus order. */
  const tabToLayer = (from: string) => {
    const order = listOrder();
    for (let i = order.indexOf(from) + 1; i < order.length; i++) {
      const row = rowById.get(order[i]);
      if (!row || !rowDraws(row) || row.layer.kind === "image") continue;
      setSelection({ ids: [row.layer.id], anchor: row.layer.id });
      editContent(row.layer.id);
      return true;
    }
    return false;
  };
  // Read by the toast's action, which outlives the render that showed it: the
  // first invalid layer may have changed by the time it is clicked.
  const selectInvalidRef = useRef(selectInvalidLayer);
  selectInvalidRef.current = selectInvalidLayer;
  const blockedWhy = errorList.join(" · ");
  // The blocked label's toast: owned by this tab, shown only while it is in
  // front, and gone once the label stops being blocked. A repeat attempt
  // replaces it rather than stacking another. The screen-reader status region
  // in the header announces the label becoming blocked.
  const blockedToast = useOwnedToast(active);
  // A glyph error comes from measuring these rows, not the resolver. Drop
  // its Show layer action on the next edit, even if a code is now invalid.
  const glyphBlock = useRef(false);
  useEffect(() => {
    if (glyphBlock.current) {
      glyphBlock.current = false;
      blockedToast.clear();
    }
  }, [rows, blockedToast]);
  useEffect(() => { if (!blocked) blockedToast.clear(); }, [blocked, blockedToast]);
  // The renderers' message and the resolver's warnings (a label overriding a
  // layer the master lacks, an unknown variant, a reference to a missing layer)
  // each own a toast of this tab. It is set when the text appears or changes and
  // cleared when the text goes; a toast the user closed stays closed until then.
  const renderErrorToast = useOwnedToast(active);
  useEffect(() => {
    if (renderError) renderErrorToast.set(renderError); else renderErrorToast.clear();
  }, [renderError, renderErrorToast]);
  const warningToast = useOwnedToast(active);
  const warningText = resolveWarnings.join(" · ");
  useEffect(() => {
    if (warningText) warningToast.set(warningText, "warning"); else warningToast.clear();
  }, [warningText, warningToast]);
  function showExportBlock(description: string, layerId?: string) {
    glyphBlock.current = layerId !== undefined;
    blockedToast.set(t("Can't export yet"), "error", {
      description,
      action: { label: t("Show layer"), onClick: () => { setSidebarOpen(true); selectInvalidRef.current(layerId); } },
    });
  }
  const guardExport = (run: () => void) => () => {
    if (blocked) showExportBlock(blockedWhy);
    else run();
  };
  const invalidLayers = useMemo(() => new Map(Object.entries(errors)), [errors]);

  /** Replaces (or, with null, removes) a loaded asset, revoking the old
   *  thumbnail URL — the one shape every drop and every X share. `next` is a
   *  previewOnce minter, called in the updater, so the new thumbnail URL is
   *  minted only as the value commits (#432); a closed tab commits nothing. */
  const swapLoaded = <T extends { previewUrl: string }>(
    set: (fn: (old: T | null) => T | null) => void, next: (() => T) | null,
  ) => {
    if (!alive.current) return;
    markDirty();
    set((old) => { if (old) URL.revokeObjectURL(old.previewUrl); return next?.() ?? null; });
  };

  /** The texture/mask well's X. Those slots are outside the history (see
   *  history.ts), so ⌘Z can't bring a cleared file back; this always returns
   *  the well's Undo instead (#426). It restores the value the clear actually
   *  removed (read in the updater, not a render's closure, so a decode landing
   *  in between can't swap in an older file), keeping its bytes and minting a
   *  fresh thumbnail URL, since the clear revoked the old one. A drop still
   *  decoding for the slot is dropped with it (#686). */
  const clearLoaded = (slot: "texture" | "mask", set: SetSlot) => {
    runs.current[slot]++;
    let gone: LoadedRaster | null = null;
    swapLoaded<LoadedRaster>((fn) => set((old) => { gone = old; return fn(old); }), null);
    return () => {
      const was: LoadedRaster | null = gone;
      if (was) swapLoaded(set, previewOnce(was, assetToFile({ name: was.name, bytes: was.srcBytes })));
    };
  };

  /** A successful decode clears only its own slot's earlier failure — not the
   *  other slot's error, which it may land beside (adoptMasterAssets decodes
   *  both at once). */
  const textureError = useOwnedToast(active);
  const maskError = useOwnedToast(active);
  /** Bumped when an open installs another document. A tab stays pristine while
   *  its first drop decodes, so an open can reuse it; a decode started before
   *  that belongs to the replaced document and must not commit (#685). Boot
   *  restore doesn't bump it: that is the same untitled document, so art
   *  dropped during it still lands. */
  const docRun = useRef(0);
  const sameDocument = () => {
    const run = docRun.current;
    return () => run === docRun.current;
  };
  /** Bumped by every drop on a slot and by its X (`texture`, `mask`), and by
   *  every master's adopt (`adopt`). */
  const runs = useRef({ texture: 0, mask: 0, adopt: 0 });
  /** sameDocument that also takes the newest run of `kind`: of two drops on a
   *  slot, or two masters' adopts, only the newer commits, whichever decode
   *  finishes last (#686, #687). */
  const newestRun = (kind: "texture" | "mask" | "adopt") => {
    const run = ++runs.current[kind];
    const sameDoc = sameDocument();
    return () => sameDoc() && run === runs.current[kind];
  };
  /** swapLoaded's `set` for a master's template art: only a slot still empty
   *  when the decode lands takes it (#687). */
  const fillEmpty = (set: SetSlot): SetSlot => (fn) => set((old) => old ?? fn(null));
  /** A drop by default; adoptMasterAssets passes its own `current` and `set`. */
  async function onTexture(f: File, current = newestRun("texture"), set: SetSlot = setTexture) {
    try {
      const mint = previewOnce(await readRaster(f), f);
      if (current()) { swapLoaded(set, mint); textureError.clear(); }
    } catch (err) {
      if (current()) textureError.set(t('Could not load texture "{{name}}": {{error}}', { name: f.name, error: errMsg(err) }));
    }
  }
  async function onMask(f: File, current = newestRun("mask"), set: SetSlot = setMask) {
    try {
      const mint = previewOnce(await readRaster(f), f);
      if (current()) { swapLoaded(set, mint); maskError.clear(); }
    } catch (err) {
      if (current()) maskError.set(t('Could not load mask "{{name}}": {{error}}', { name: f.name, error: errMsg(err) }));
    }
  }

  /** An image layer's well: read the dropped file into the per-id store
   *  and point the layer (its fill value, or the master's own asset) at the
   *  minted id. The previous asset's bytes are deliberately KEPT: undo can
   *  point the layer back at it (#75), until no history step can (#737). */
  // A good image clears only the load error a bad one set (#511).
  const imageError = useOwnedToast(active);
  async function onLayerImage(layer: ImageLayer, f: File) {
    const assetId = mintCustomAssetId();
    const current = sameDocument();
    const read = layer.role === "printMask" ? readPrintMask : readCustomImage;
    const mint = previewOnce(await read(f), f);
    if (!alive.current || !current()) return;
    setCustomImages((old) => ({ ...old, [assetId]: mint() }));
    // Its own undo step: the decode lands whenever it lands, so the timing
    // window would fold it into whatever the user did last (#702).
    setContent(layer, assetId, false);
  }

  // Replaced art stays only while undo, redo or the bench can reach it: once
  // the stack trims it, or a new edit ends its redo, nothing can (#737). Runs
  // per undo step, not per keystroke: folded edits keep `past` and an empty
  // `future`. `gone` comes from this render's store, so art added since, whose
  // doc this render hasn't seen, is never in it. A history with no past has
  // replaced nothing yet, so an open leaves everything it unpacked.
  useEffect(() => {
    if (!past.length) return;
    const held = new Set([...past, doc, ...future].flatMap((d) => [...heldAssetIds(d.master, d.label)]));
    const gone = Object.keys(customImages).filter((id) => !held.has(id));
    if (!gone.length) return;
    for (const id of gone) URL.revokeObjectURL(customImages[id].previewUrl);
    setCustomImages((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !gone.includes(id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above; doc and customImages are this render's
  }, [past, future.length]);

  /** The images the doc still names. The store also keeps replaced/cleared
   *  art so undo can bring it back (#75); the preview, the exports and Save
   *  read only this live subset, so kept art is never decoded or packed
   *  (#84). Keyed by the live-id list, so an edit that changes no image
   *  reference keeps the same object and the preview doesn't re-decode. */
  const liveIds = useMemo(() => {
    const refs = referencedAssetIds(master, label);
    return Object.keys(customImages).filter((id) => refs.has(id)).join("\n");
  }, [customImages, master, label]);
  const liveImages = useMemo(() => Object.fromEntries(
    liveIds ? liveIds.split("\n").map((id) => [id, customImages[id]]) : []), [customImages, liveIds]);
  /** The planner's asset descriptors: every image's intrinsic aspect (an
   *  SVG source's ink too, so it plans as paths), plus the page art under
   *  PAGE_ART_ID while the slots hold it. */
  const planAssetsOf = (): PlanAssets => ({
    guides,
    custom: {
      ...Object.fromEntries(Object.entries(liveImages).map(([id, c]) => [
        id,
        { aspect: c.aspect, ...(c.image.kind === "svg" ? { art: { kind: "svg" as const, svg: c.image.svg } } : {}) },
      ])),
      ...(texture ? { [PAGE_ART_ID.background]: { aspect: texture.aspect } } : {}),
      ...(mask ? { [PAGE_ART_ID.mask]: { aspect: mask.aspect } } : {}),
    },
  });
  /** The texture/mask bytes for a build, honoring the page-art layers'
   *  enabled switch by omission: a switched-off Background is "no texture"
   *  to every backend, the exports included. */
  const pageArt = (preview: boolean) => ({
    texture: !texture || !pageOn("background") ? undefined
      : preview
        ? { bytes: texture.previewBytes, kind: "png" as const }
        : { bytes: texture.bytes, kind: texture.kind },
    maskPng: !mask || !pageOn("mask") ? undefined : preview ? mask.previewBytes : mask.bytes,
  });

  // Export metadata comes from the artwork, not the local filename.
  const contentTitle = titleOf(drawLayers) || t("Untitled");
  const exportBase = exportBaseOf(drawLayers);
  // The PDF/PSD/AI exports and the export-in-flight state (useExport.ts). Its
  // exportStale runs from markDirty and edit above, which only fire from
  // handlers, after this render has declared it.
  const {
    exporting, exportStale, forgetExportPaths,
    buildFull, exportPdfPlate, exportPsd, exportAi,
  } = useExport({
    drawLayers, family, liveImages, planAssets: planAssetsOf, pageArt, title: contentTitle, exportBase,
    onMissingGlyph: (id, characters) => {
      const reason = t("This font cannot print {{characters}}. Replace them or choose another font.", { characters });
      showExportBlock(`${rowById.get(id)?.layer.name ?? id}: ${reason}`, id);
    },
    // A cancelled pair's warning offers Export again. It runs the menu's own
    // Export … As… command, so the label as it is now applies, and so does the
    // gate: no second export while one runs, and a blocked label shows the
    // "Can't export yet" toast (guardExport) instead of building. If two-file
    // export has been switched off since the warning, the pair command is gone
    // and the format's single-file As… command stands in.
    exportAgain: (format) => {
      const ids = format === "pdf" ? ["export-both-as", "export-pdf-as"] : ["export-psds-as", "export-psd-as"];
      const command = ids.map((id) => commandsRef.current.find((c) => c.id === id)).find(Boolean);
      if (command && !command.disabled) command.run();
    },
  });
  const exportBusy = exporting !== null;

  // The render source for BOTH views, assembled off the asset inputs alone
  // (useRenderSource.ts): what the preview draws with, and the font metrics
  // and plan assets the hit boxes and the die check measure with.
  // Only Label replaces the edited layer with DOM ink. With the divider
  // exposed the plates must paint their own fills, strokes and inline runs.
  const domInk = twoD && split === 0;
  const { canvasAssets, canvasSource: originalSource, previewReady, assetsFailed } = useRenderSource({
    active, keepSource, family, fontOverrides, liveImages, texture, mask,
    bgOn: pageOn("background"), maskOn: pageOn("mask"), guides, editSession: domInk ? editSession : null,
    pageArt, planAssets: planAssetsOf, assetError,
  });
  const proofProfile = render.cmykPdf ? render.printerProfile : undefined;
  const proof = useSoftProof(originalSource, active, proofProfile);
  const preparationReady = bootReady && previewReady && !!proof.canvasSource
    && !fileToOpen && !blocked && !assetsFailed && !renderError && !exportBusy
    && !editSession && !transforming && !panning && !settingsOpen && !covered
    && !missingMaster && !pendingSave;
  const { CanView, intent, prepare, cancel: cancelPreparation } =
    useCanView(active, active && viewMode !== "2d" ? canSceneMode : null, preparationReady, setRenderError);
  const opening = useOpeningFrame(active && viewMode !== "2d", active ? proof.canvasSource : null, drawLayers, render.bleedIn);
  const preparationRevision = useMemo(() => ({ doc, source: proof.canvasSource, render }),
    [doc, proof.canvasSource, render]);
  const stopIdlePreparation = useAdaptivePreviewPreparation({
    active, ready: preparationReady,
    mode: viewMode === "2d" ? null : canSceneMode,
    revision: preparationRevision, prepare, cancel: cancelPreparation,
  });
  const prepareView = (mode: NonNullable<CanViewProps["mode"]>) => {
    stopIdlePreparation();
    prepare(mode);
  };

  /** The in-flight canvas drag or resize; null until its first move. `key` is
   *  its history session, fresh per gesture: the moves fold into one undo step,
   *  and anything else reaching history mid-gesture (a late image decode, ⌘Z)
   *  closes that step, so the next move opens another. `written` holds each
   *  layer's start value for every key a move has written. A move patches the
   *  LIVE doc, never a copy from the gesture's start, so a change landing
   *  mid-gesture survives (#689); restating `written` under each patch returns
   *  an axis whose delta is back at 0 to where the gesture began (#164). */
  const gestureBase = useRef<{ key: string; written: Map<string, DeepPartial<Layer>> } | null>(null);
  const gestureCount = useRef(0);
  const gesturePatch = (moves: [Layer, DeepPartial<Layer>][]) => {
    const gesture = gestureBase.current ??= { key: `gesture-${++gestureCount.current}`, written: new Map() };
    const entries = moves.map(([layer, p]): [string, DeepPartial<Layer>] => {
      const start = Object.fromEntries(Object.keys(p).map((k) => [k, layer[k as keyof Layer]]));
      const written = { ...start, ...gesture.written.get(layer.id) };
      gesture.written.set(layer.id, written);
      return [layer.id, { ...written, ...p }];
    }).filter(([, p]) => Object.keys(p).length);
    // A first move that snapped to zero opens no step (#74).
    if (entries.length) edit((d) => patchLayers(d, entries), gesture.key);
  };
  /** Escape: undo the gesture's step, but only while it is the latest one.
   *  After ⌘Z or an outside edit the top step belongs to something else. */
  const cancelGesture = () => {
    if (gestureBase.current && ownsStep(gestureBase.current.key)) mutating(undo)();
    gestureBase.current = null;
  };

  /** Drag-to-move. PreviewCompare reports the cumulative delta from the
   *  drag's start; the patch is moveBy against the layer AS IT WAS at the
   *  start (kept in a ref for the gesture), so every move replaces the last
   *  rather than stacking on it, and the whole drag is one undo step (see
   *  `gestureBase`). Horizontal snapping to the master's guides is moveBy's.
   *  When the grabbed layer is selected, every selected unlocked layer moves
   *  with it. */
  /** Hold each QR at its last settled value while typing into a linked field. */
  const settledLayers = useSettledQr(drawLayers);
  // Include disabled layers when measuring a binding or releasing an anchor.
  const rowBoxes = () => canvasAssets
    ? layerBoxes(rows.map((r) => r.layer), canvasAssets.m, canvasAssets.planAssets)
    : undefined;
  const anchors = useGuideAnchors({
    active: active && viewMode === "2d" && !settingsOpen && !covered,
    layer: inspected?.layer, selected, rows, layers: settledLayers, guides, shift: BLEED_SHIFT,
    // Each guide choice, move or removal is a distinct undo step, even
    // when it immediately follows another edit; only a held arrow key's
    // repeats fold into the step its first press opened.
    shared, patchMany: (entries, held = false) => patchMany(entries, held), rowBoxes, waitForBoxes,
  });
  const { picker } = anchors;
  // The plates and lit material show the actual draft, even an incomplete number.
  // Never substitute a placeholder under the caret or change export inputs.
  const previewLayers = useMemo(() => {
    if (domInk || !editSession) return anchors.previewLayers;
    return anchors.previewLayers.map(layer => {
      if (layer.id !== editSession || layer.kind !== "text") return layer;
      const stored = label.values[editSession];
      const draft = errors[editSession] && stored !== undefined ? withStoredValue(layer, stored) : layer;
      return { ...draft, placeholder: undefined };
    });
  }, [anchors.previewLayers, editSession, domInk, errors, label.values]);
  const surfaceGuides = useMemo(() => {
    if (twoD || !showGuides) return;
    const locked = layoutGuides(marginPt);
    return [
      ...[...locked.verticalMargins, locked.center].map(point => ({ axis: "x" as const, point })),
      ...[...locked.horizontalMargins, locked.middle].map(point => ({ axis: "y" as const, point })),
      ...anchors.manual.map(({ axis, point }) => ({ axis, point, manual: true })),
    ];
    // Layout reads the live trim origin, which moves with bleed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchors.manual, twoD, marginPt, showGuides, render.bleedIn]);
  /** Every layer's resolved box for the current draw list — one full place
   *  pass per draw-list change, shared so a gesture's moves pay for none.
   *  Positions are live; only a QR's payload lags (useSettledQr). */
  const drawBoxes = useMemo(() => canvasAssets
    ? layerBoxes(previewLayers, canvasAssets.m, canvasAssets.planAssets)
    : undefined, [canvasAssets, previewLayers]);
  /** Layers drawn past the die (#607): dotted in Layers like an invalid value,
   *  with a line in the inspector, but they do NOT block export. */
  const pastDie = useMemo(() => {
    // A guide preview moves only the drawing; the warning describes the
    // document, so it measures the committed layers while one is showing.
    const boxes = previewLayers === settledLayers ? drawBoxes
      : canvasAssets && layerBoxes(settledLayers, canvasAssets.m, canvasAssets.planAssets);
    return boxes
      ? outsideGuides(boxes,
        guideLines({ physical: master.physical, guides: { left: null, center: null, right: null, top: null, bottom: null } }))
      : new Set<string>();
  }, [drawBoxes, previewLayers, settledLayers, canvasAssets, master.physical]);
  // Keyed on the ids, not the Set: pastDie is rebuilt on every keystroke, and a
  // new Map each time would re-render the memoized LayerList per key (#605).
  const pastDieKey = [...pastDie].join("\0");
  const flaggedLayers = useMemo(() => pastDieKey
    ? new Map([...pastDieKey.split("\0").map((id) => [id, t("Runs past the label edge")] as const), ...invalidLayers])
    : invalidLayers, [pastDieKey, invalidLayers, t]);
  /** Every line a gesture can snap to on each axis: the master's guides, plus
   *  the edges and middles of the layers NOT taking part (`skip`) — the
   *  Photoshop/Sketch rule that objects line up with each other, not only with
   *  the page. In guide space: layerBoxes measures in page space, which
   *  BLEED_SHIFT offsets from the coordinates layer.x and the guides use. */
  const snapTargets = (skip: ReadonlySet<string>, boxes: Map<string, Box>, skipGuide?: number) => {
    // A guide runs the whole page; a layer's line runs only as far as the
    // layer does — that extent is what the indicator segment is drawn from.
    // The page's own span is written in GUIDE space like everything else here
    // (-BLEED_SHIFT to the far edge), or the drawn segment would sit a bleed
    // low and overrun the sheet when BLEED_SHIFT re-bases it for the DOM.
    const wholePage = { x: { min: -BLEED_SHIFT, max: PAGE.h - BLEED_SHIFT }, y: { min: -BLEED_SHIFT, max: PAGE.w - BLEED_SHIFT } };
    const lines: { x: SnapTarget[]; y: SnapTarget[] } = {
      x: [guides.left, guides.center, guides.right].map((at) => ({ at, ...wholePage.x, guide: true })),
      y: [guides.top, (guides.top + guides.bottom) / 2, guides.bottom].map((at) => ({ at, ...wholePage.y, guide: true })),
    };
    for (const g of anchors.manual) {
      if (g.id === skipGuide) continue;
      lines[g.axis].push({ at: g.point - BLEED_SHIFT, ...wholePage[g.axis], guide: true });
    }
    for (const layer of drawLayers) {
      if (skip.has(layer.id)) continue;
      const box = boxes.get(layer.id);
      // A zero-size box is a layer with no geometry of its own (the background
      // and mask fill the page): its "edges" are all 0, not a line anyone is
      // aligning to.
      if (!box || box.w <= 0 || box.h <= 0) continue;
      const left = box.x - BLEED_SHIFT;
      const top = box.y - BLEED_SHIFT;
      for (const at of [left, left + box.w / 2, left + box.w])
        lines.x.push({ at, min: top, max: top + box.h });
      for (const at of [top, top + box.h / 2, top + box.h])
        lines.y.push({ at, min: left, max: left + box.w });
    }
    return lines;
  };

  /** The indicator segment for a snap: the line it landed on, spanning from
   *  the moving box to the far end of everything that offered that line —
   *  Photoshop's smart guide, which shows WHAT you lined up with, not just
   *  where. Null when the axis did not snap. */
  const snapMark = (
    marks: readonly SnapTarget[], at: number | null, min: number, max: number,
  ): SnapMark | null => {
    if (at === null) return null;
    let from = min;
    let to = max;
    // A page guide and a layer edge can sit on the same coordinate; the
    // indicator reads blue only when NOTHING but a guide offered the line.
    let guide = true;
    for (const m of marks) {
      if (m.at !== at) continue;
      from = Math.min(from, m.min);
      to = Math.max(to, m.max);
      guide &&= !!m.guide;
    }
    return { at, from, to, guide };
  };

  const dragBase = useRef<
    {
      id: string; bases: { layer: Layer; w: number }[];
      bounds: { x: number; w: number; y: number; h: number };
      lines: { x: SnapTarget[]; y: SnapTarget[] };
    } | null
  >(null);
  const onDrag = (id: string, dx: number, dy: number, first: boolean): SnapLines => {
    if (first) gestureBase.current = null;
    if (first || dragBase.current?.id !== id) {
      if (!drawBoxes) return { x: null, y: null, dx, dy };
      const ids = new Set(gestureIds(selected, id));
      const bases = drawLayers.filter((l) => ids.has(l.id) && !l.locked)
        .map((layer) => ({ layer, w: drawBoxes.get(layer.id)?.w ?? 0 }));
      if (!bases.length) return { x: null, y: null, dx, dy };
      // The selection's own box, in the guides' space: layerBoxes measures in
      // page space, which BLEED_SHIFT offsets from the coordinates layer.x and
      // the guides are written in.
      const span = bases.reduce((acc, { layer }) => {
        const box = drawBoxes.get(layer.id);
        const left = (box?.x ?? layer.x) - BLEED_SHIFT;
        const top = (box?.y ?? 0) - BLEED_SHIFT;
        return {
          x: Math.min(acc.x, left), right: Math.max(acc.right, left + (box?.w ?? 0)),
          y: Math.min(acc.y, top), bottom: Math.max(acc.bottom, top + (box?.h ?? 0)),
        };
      }, { x: Infinity, right: -Infinity, y: Infinity, bottom: -Infinity });
        const lines = snapTargets(ids, drawBoxes);
      dragBase.current = {
        id, bases, lines,
        bounds: { x: span.x, w: span.right - span.x, y: span.y, h: span.bottom - span.y },
      };
    }
    // The SELECTION'S BOUNDS decide where the drag lands: one snap per axis,
    // applied as the distance every selected layer travels. Snapping the
    // grabbed layer alone re-spaced the group every time it crossed a guide,
    // and centred that layer rather than the thing on screen.
    // The set is moveBy's "already carried" test: a layer bound to another in
    // the same drag follows it, and must not move its own gap on top of that.
    const { bounds, lines } = dragBase.current;
    const moving = new Set(dragBase.current.bases.map(({ layer }) => layer.id));
    const sx = snapDelta({ min: bounds.x, size: bounds.w }, dx, lines.x, SNAP_PT);
    const sy = snapDelta({ min: bounds.y, size: bounds.h }, dy, lines.y, SNAP_PT);
    const entries = dragBase.current.bases
      .map(({ layer }): [Layer, DeepPartial<Layer>] => [layer, moveBy(layer, sx.delta, sy.delta, moving)]);
    gesturePatch(entries);
    // The indicator spans the moved selection AND whatever it lined up with.
    const top = bounds.y + sy.delta;
    const left = bounds.x + sx.delta;
    return {
      x: snapMark(lines.x, sx.line, top, top + bounds.h),
      y: snapMark(lines.y, sy.line, left, left + bounds.w),
      dx: sx.delta, dy: sy.delta,
    };
  };
  /** A manual guide dragged off the ruler snaps to the same lines a layer
   *  does — the master's guides, the other manual guides, and every layer's
   *  edges and middle — so "line this guide up with that logo" is a drag, not
   *  arithmetic. Rulers speaks page space; the lines are in guide space. */
  const snapGuidePoint = (axis: GuideAxis, point: number, id?: number) => {
    if (!drawBoxes) return point;
    // A guide should not snap back to a layer that will move with it.
    const owners = id === undefined ? undefined : anchors.attached.get(id)?.layers;
    const skip = new Set(owners?.map((l) => l.id));
    const line = nearestLine(point - BLEED_SHIFT, snapTargets(skip, drawBoxes, id)[axis], SNAP_PT);
    return line ? line.at + BLEED_SHIFT : point;
  };

  /** The keyboard half of drag-to-move: every selected unlocked layer steps
   *  by the same delta, through the same moveBy the pointer uses (so a bound
   *  layer moves its gap and a layer carried by another is left alone). No
   *  snapping — a nudge is a deliberate exact step, which is the whole reason
   *  to reach for the arrow keys. One press is one undo step; a held key's
   *  auto-repeats (`held`) fold into the step its first press opened. */
  nudgeRef.current = (dx, dy, held) => {
    const moving = new Set(
      drawLayers.filter((l) => selected.includes(l.id) && !l.locked).map((l) => l.id));
    if (!moving.size) return;
    const entries = drawLayers.filter((l) => moving.has(l.id))
      .map((layer): [string, DeepPartial<Layer>] => [layer.id, moveBy(layer, dx, dy, moving)])
      .filter(([, p]) => Object.keys(p).length);
    if (entries.length) patchMany(entries, held);
  };

  /** Handle resize: like onDrag, the patch is resizeBy against the layer
   *  and box captured at the gesture's start, one undo step per gesture.
   *  Only the grabbed layer resizes, never the group. */
  const resizeBase = useRef<
    { layer: Layer; box: Box; lines: { x: SnapTarget[]; y: SnapTarget[] } } | null
  >(null);
  const onResize = (
    id: string, handle: ResizeHandle, dx: number, dy: number, uniform: boolean, first: boolean,
  ): SnapLines => {
    if (first) {
      gestureBase.current = null;
      const layer = drawLayers.find((l) => l.id === id);
      const box = drawBoxes?.get(id);
      resizeBase.current = layer && box && drawBoxes
        ? { layer, box, lines: snapTargets(new Set([id]), drawBoxes) } : null;
    }
    const base = resizeBase.current;
    if (!base) return { x: null, y: null, dx, dy };
    // The GRABBED EDGE snaps, the opposite one stays put: a resize is about
    // where the edge you are dragging lands, so the snap range is that edge
    // alone (size 0), not the whole box.
    const edgeX = base.box.x - BLEED_SHIFT + (handle.hx === 1 ? base.box.w : 0);
    const edgeY = base.box.y - BLEED_SHIFT + (handle.hy === 1 ? base.box.h : 0);
    const sx = handle.hx === 0 ? { delta: dx, line: null }
      : snapDelta({ min: edgeX, size: 0 }, dx, base.lines.x, SNAP_PT);
    const sy = handle.hy === 0 ? { delta: dy, line: null }
      : snapDelta({ min: edgeY, size: 0 }, dy, base.lines.y, SNAP_PT);
    const p = resizeBy(base.layer, base.box, handle, sx.delta, sy.delta, uniform);
    gesturePatch([[base.layer, p]]);
    // The indicator spans the resized box and whatever the grabbed edge lined
    // up with. `patch` is a state update, so drawBoxes here still holds the
    // PREVIOUS frame's layers — the segment's cross-axis extent trails the
    // pointer by one move, which is invisible at pointer rates and is not
    // worth re-planning the scene for.
    const now = drawBoxes?.get(id) ?? base.box;
    const top = now.y - BLEED_SHIFT;
    const left = now.x - BLEED_SHIFT;
    return {
      x: snapMark(base.lines.x, sx.line, top, top + now.h),
      y: snapMark(base.lines.y, sy.line, left, left + now.w),
      dx: sx.delta, dy: sy.delta,
    };
  };
  /** The inspector's Unbind: the bound layer's current resolved top, written
   *  as its numeric `y` — only the planner knows where the layer above ends. */
  const onUnbind = (id: string) => {
    const box = rowBoxes()?.get(id);
    const layer = rowById.get(id)?.layer;
    if (box && layer) patch(id, unbindPatch(layer, box));
  };

  /** The assets this tab holds right now, read by the unmount cleanup: a
   *  closed tab releases their thumbnails, or each one pins its file's bytes
   *  for the rest of the session (#85).
   *  `alive` goes false with it, so a decode that lands after the tab closed
   *  commits nothing: React 19 still runs a setState updater on an unmounted
   *  component, and the updater is where the thumbnail is minted (#432). */
  const held = useRef({ texture, mask, customImages });
  held.current = { texture, mask, customImages };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const { texture, mask, customImages } = held.current;
      for (const a of [texture, mask, ...Object.values(customImages)]) if (a) URL.revokeObjectURL(a.previewUrl);
    };
  }, []);

  /** The same save-identity pattern for the .master this document's master
   *  was last saved to or opened from — tagged with that master's id, since
   *  undo can swap the document's master without touching these refs. Read
   *  them only through saveTargetFor (#78). */
  const masterFileHandle = useRef<MasterSaveTarget<FileSystemFileHandle> | null>(null);
  const masterFilePath = useRef<MasterSaveTarget<string> | null>(null);
  const masterBaseline = useFileBaseline();
  /** Bind Save Master to a desktop file (or to none), starting its baseline. */
  const bindMasterPath = (id: string, path?: string | null) => {
    masterFilePath.current = path ? { id, target: path } : null;
    masterBaseline.record(path ?? null);
  };
  const masterInput = useRef<HTMLInputElement>(null);

  /** Full-document replacement for Open: swap the whole Doc in (resetting
   *  history) and clear every asset slot — an open is a full restore.
   *  `masterPath` is the file the master was read from (ResolvedMaster.path);
   *  without one, Save Master binds to the library's path for the id. */
  function resetDocument(next: Doc, masterPath?: string) {
    resetDoc(next);
    // Another document: the next export asks where, beside its own .label.
    forgetExportPaths();
    pristineMaster.current = next.master;
    masterFileHandle.current = null;
    bindMasterPath(next.master.id, isTauri() ? masterPath ?? masterIndex()[next.master.id]?.path : undefined);
    clearSelection();
    swapLoaded(setTexture, null);
    swapLoaded(setMask, null);
    setCustomImages((old) => {
      for (const c of Object.values(old)) URL.revokeObjectURL(c.previewUrl);
      return {};
    });
  }

  /** This document's label with its master hint. The hint names this tab's
   *  own master file: another tab may have opened a different file with the
   *  same id since (#405). Saved to `labelPath`, it is written relative to that
   *  label, so a shared .label carries no absolute path (#428); a snapshot (no
   *  labelPath) stays on this machine and keeps it. */
  const hintedLabel = (labelPath?: string) => ({
    ...label,
    masterHint: labelRelativeHint(
      saveTargetFor(masterFilePath.current, master.id) ?? masterIndex()[master.id]?.path, labelPath),
  });
  /** This document as .label bytes: the v3 label plus its embedded art and
   *  the imported fonts its layers name (a font no layer uses any more is
   *  left out) — what Save writes and what a crash-recovery snapshot stores
   *  as its art. */
  const packProject = (labelPath?: string) => packLabel(hintedLabel(labelPath), {
    texture: slotAsset(texture), mask: slotAsset(mask),
    customImages: imageBundle(customImages, Object.keys(liveImages)),
    fonts: importedFontBundle(referencedFontIds(master, label)),
  });

  /** What a completed Save means here: the document reads saved unless it
   *  changed during the write. */
  const onProjectSaved = (pathChanged: boolean) => {
    if (pathChanged) forgetExportPaths();
    const current = savedAssetsRef.current;
    const unchanged = docRef.current === doc && current.texture === texture
      && current.mask === mask && current.customImages === customImages;
    setDirty(!unchanged);
    notify.dismiss(toastId("save-error")); // a Save that works ends an earlier Save's failure
    // A Save leaves the texture and mask load errors on screen: the art that
    // failed to load is still not loaded, and saving does not change that.
    // The close-tab caller must not close over edits made during this write.
    return unchanged;
  };
  const { filePath, fileStem, bindPath, bindHandle, forgetProjectFile, saveProject, boundModifiedAt, boundHandle } = useProjectSave({
    pack: packProject, exportBase, onSaved: onProjectSaved, onError: reportSaveError,
  });
  const title = fileStem || contentTitle;
  // masterUnsaved is templateMoved, NOT the Save Master `masterDirty` above:
  // label overrides ride in the .label, so ⌘S already saves them.
  useEffect(() => {
    onMeta({ title, dirty, edited, masterUnsaved: templateMoved, filePath });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, dirty, edited, templateMoved, filePath]);
  saveSlot.current = () => saveProject();
  if (fileHandleSlot) fileHandleSlot.current = boundHandle;
  if (masterSaveSlot) masterSaveSlot.current = () => new Promise<boolean>((done) => {
    settleReview(false);
    reviewDone.current = done;
    requestMasterSave(false);
  });
  // Declared after the onMeta effect, so in a shared commit it runs second:
  // the shell decides the close on meta that already says the master saved.
  useEffect(() => {
    if (reviewEnded === null) return;
    settleReview(reviewEnded);
    setReviewEnded(null);
  }, [reviewEnded]);
  // An unmounted editor will never finish the review: don't leave the shell
  // (or a quit sweep) waiting on it.
  useEffect(() => () => settleReview(false), []);

  // Crash recovery (#394): while this tab holds unsaved work, keep a packed
  // label of it, and any unsaved master, a moment after each change; drop it
  // once the work is saved. The art is packed apart, only when it changes
  // (recovery.ts): an edit keeps these objects, so typing never re-zips it.
  // Never dropped on unmount — a render crash unmounts too, and that is the
  // snapshot the next launch must find. The shell drops it on a tab close.
  const hasUnsaved = unsaved({ dirty, edited, masterUnsaved: templateMoved });
  /** The imported fonts the art packs, as one string: the snapshot repacks its
   *  art when this changes, like when an image does. */
  const usedFonts = useMemo(() => [...referencedFontIds(master, label)].sort().join(","), [master, label]);
  useEffect(() => {
    if (!recoveryKey) return;
    if (!hasUnsaved) { void dropRecovery(recoveryKey); return; }
    const armedAt = discardCount();
    const timer = setTimeout(() => {
      if (discardCount() !== armedAt) return; // Discard All landed while this was armed (#697)
      let bytes: Uint8Array;
      let edits: RecoveredMaster | undefined;
      try {
        bytes = packLabel(hintedLabel(), {});
        // A master carries the fonts its layers name: unpackMaster refuses it without them.
        const withFonts = (m: Master) => packMaster(m, { fonts: importedFontBundle(masterFontIds(m)) });
        if (templateMoved) edits = { edited: withFonts(master), base: withFonts(pristineMaster.current) };
      } catch { return; } // over the size caps: nothing Save could write either
      void keepRecovery(recoveryKey, {
        name: exportBase + LABEL_EXT, bytes, savedAt: Date.now(),
        filePath: filePath ?? undefined, fileModifiedAt: filePath ? boundModifiedAt() : undefined,
        master: edits,
      }, { ids: [texture, mask, liveImages, usedFonts], pack: packProject });
    }, 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot reads this render's doc/assets
  }, [hasUnsaved, templateMoved, doc, texture, mask, customImages, recoveryKey, filePath]);

  /** The template assets a Save Master captures: the loaded texture/mask
   *  (the art being authored IS the template art) plus the bytes of every
   *  image asset the master names — its layers and every variant entry,
   *  including a variant's `{ asset }` patch on an existing layer
   *  (masterAssetIds), and the imported fonts it names (masterFontIds).
   *  Label-only values stay label deltas. `m` is the
   *  master being WRITTEN (promotions applied), so a promoted image value's
   *  bytes ride along instead of leaving the file naming an asset it lacks.
   *  `missing` counts ids the store has no bytes for (a label whose zip lacked
   *  them); saveMaster notes those, since no save can carry them. */
  function masterAssetBundle(m: Master): { assets: MasterAssets; missing: number } {
    const ids = [...masterAssetIds(m)];
    return {
      assets: {
        texture: slotAsset(texture), mask: slotAsset(mask), customImages: imageBundle(customImages, ids),
        fonts: importedFontBundle(masterFontIds(m)),
      },
      missing: ids.filter((id) => !customImages[id]).length,
    };
  }

  /** Start a master write. Only the save the close prompt is waiting on
   *  (reviewDone) reports back: a plain Save Master still writing when a
   *  later close prompt's Save starts must not settle that newer one. A
   *  throw before saveMaster's own try still ends it (unsaved), then
   *  rejects as before. */
  function writeMaster(as: boolean, promote: readonly MasterChange[] = []) {
    const waiting = reviewDone.current;
    const report = (saved: boolean) => {
      if (waiting && waiting === reviewDone.current) setReviewEnded(saved);
    };
    void saveMasterInTurn(as, promote).then(report, (err: unknown) => { report(false); throw err; });
  }

  /** File → Save Master… / Save Master As…, the picker's button and the
   *  close prompt's Save. The review (MasterSaveReview) opens only when the
   *  label has an override or value to promote — the one decision a save
   *  asks for; otherwise the write starts at once and its Saved toast says
   *  how many changes went in. */
  function requestMasterSave(as: boolean) {
    const promotable = masterChanges(pristineMaster.current, master, label, version ?? undefined)
      .some((c) => c.kind === "promote");
    if (promotable) setPendingSave({ as });
    else writeMaster(as);
  }

  /** The write behind File → Save Master… / Save Master As… (see
   *  requestMasterSave). `promote` is the review's ticked rows: the label
   *  overrides and values to fold into the template.
   *
   *  Save As also FORKS — a fresh master id, the document rebound onto it, and
   *  the file written. That is what "Duplicate as new master…" used to do
   *  except for the writing, so there is one verb for it now, not two.
   *
   *  packMaster goes through the same three-way platform save path as
   *  saveProject, then registers the file in the library index and moves the
   *  master-dirty baseline. Called through saveMasterInTurn, so writes can't
   *  finish out of order. */
  async function saveMaster(as = false, promote: readonly MasterChange[] = []): Promise<boolean> {
    // Another tab's Save Master may have moved the file: nothing pushes that
    // into this tab's copy, so writing it blind would erase those edits (#682).
    const boundPath = as ? null : saveTargetFor(masterFilePath.current, master.id);
    if (boundPath) {
      const choice = await confirmOverwrite(boundPath, masterBaseline.at());
      if (choice === "cancel") return false;
      as = choice === "save-as";
    }
    // A promotion re-validates through parseMaster; surface a rejection as an
    // error toast like the write failures below instead of an unhandled
    // rejection from the `void saveMasterInTurn(...)` caller (#92).
    let promoted: ReturnType<typeof applyPromotions>;
    try {
      promoted = applyPromotions(master, label, promote, version ?? undefined, new Set(importedFamilies().keys()));
    } catch (err) {
      reportLoadError(t("Could not save master: {{error}}", { error: errMsg(err) }));
      return false;
    }
    /** What goes into the file, for the Saved toast: the master's own
     *  changes since its last open/save, plus each promotion. */
    const written = masterChanges(pristineMaster.current, master, label, version ?? undefined)
      .filter((c) => c.kind !== "promote").length + promote.length;
    const forked = as
      ? { ...promoted.master, id: newMasterId() }
      : promoted.master;
    const { assets, missing } = masterAssetBundle(forked);
    const suggested = machineName(forked.name) || "master";
    /** A fork takes its display name from the file it was saved as — without
     *  this the library would list two masters called "Starter" and no way to
     *  tell them apart (there is no master-name field anywhere in the UI).
     *
     *  Only a name the user actually TYPED counts: accepting the suggested
     *  filename must not rename "Starter" to its own slug, and that is also the
     *  common case, which keeps the original display name. */
    const titled = (file: string): Master => {
      const base = masterNameFromFile(file);
      return as && base && base !== suggested && base !== forked.name
        ? { ...forked, name: base } : forked;
    };
    /** Adopt `m` as the saved master: the document's, the library's, and the
     *  baseline the next review diffs against. A plain save with nothing
     *  promoted is a no-op edit and pushes no history entry.
     *
     *  A master edited during the write keeps that edit and gets the same
     *  promotions folded in, so the document still carries what the file
     *  now holds; a promotion whose layer or variant was deleted during the
     *  write is skipped (the deletion wins) rather than costing the others.
     *  A document that moved to another master (Open Master during the
     *  write) is left alone: baseline, save target and Saved toast. */
    const commit = async (m: Master, where: string, ours: boolean, bytes?: Uint8Array) => {
      if (ours) edit((d) => {
        if (d.master.id !== master.id) return d;
        let rebased = m;
        if (d.master !== master) {
          const target = version === null ? undefined : d.master.variants.find((v) => v.id === version);
          const surviving = promote.filter((c) =>
            (version === null || target) && (d.master.layers.some((l) => l.id === c.layerId)
              || target && Object.hasOwn(target.layers, c.layerId)));
          rebased = applyPromotions(d.master, label, surviving, version ?? undefined, new Set(importedFamilies().keys())).master;
        }
        const liveMaster = as ? { ...rebased, id: m.id, name: m.name } : rebased;
        // Keep newer label edits, including a newly changed promoted field.
        // Redundant overrides can be promoted again on the next master save.
        return { master: liveMaster, label: adoptMaster(d.label === label ? promoted.label : pinPromoted(d.label, promote), liveMaster) };
      }, false); // the write ends whenever it ends: never fold into a nearby edit (#702)
      const baseline = pristineMaster.current;
      await rememberMaster(m, where, bytes);
      refreshLibrary();
      // An Open Master during that await set its own baseline: it stays (#696).
      if (ours && pristineMaster.current === baseline) pristineMaster.current = m;
      repaintMasterDirty((n) => n + 1);
    };
    try {
      const path = as ? null : saveTargetFor(masterFilePath.current, master.id);
      const handle = as ? null : saveTargetFor(masterFileHandle.current, master.id);
      const saved = await saveThrough((name) => packMaster(titled(name), assets), {
        name: suggested + MASTER_EXT, type: "application/zip", filter: masterFilter(), types: masterTypes(),
        target: path ? { path } : handle ? { handle } : null,
      }, saveBytes);
      if (!saved) return false;
      const ours = docRef.current.master.id === master.id;
      if (ours && saved.target && "path" in saved.target) bindMasterPath(forked.id, saved.target.path);
      else if (ours && saved.target && "handle" in saved.target) masterFileHandle.current = { id: forked.id, target: saved.target.handle };
      await commit(titled(saved.name), saved.name, ours, saved.bytes);
      if (ours) {
        notify.success(t("Saved {{file}}", { file: baseName(saved.name) }),
          written ? { description: t("{{count}} changes", { count: written }) } : undefined);
        // Its own toast: the master saved, but an image in it can't be reopened.
        if (missing) notify.warning(t("{{count}} image in {{file}} has no file to save", { count: missing, file: baseName(saved.name) }),
          { id: toastId("image-warning"), description: t("It will be blank when you reopen this master.", { count: missing }) });
      }
      return true;
    } catch (err) {
      reportLoadError(t("Could not save master: {{error}}", { error: errMsg(err) }));
      return false;
    }
  }

  const saveMasterInTurn = useSaveTurns(saveMaster);

  /** Parse a candidate .master file (ZIP or legacy JSON; a v1 file is
   *  refused), reporting a clear error and leaving the document untouched
   *  on a bad file. */
  function tryParseMaster(bytes: Uint8Array): { master: Master; assets: MasterAssets } | null {
    try {
      return unpackMaster(bytes);
    } catch (err) {
      reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
      return null;
    }
  }

  /** Adopt a master's template assets under the label-delta rule: art the
   *  label already loaded wins — only EMPTY slots fall back to the master's,
   *  and image bytes fill in only for ids the store doesn't hold (checked
   *  again as they commit, so an id filled meanwhile mints no thumbnail).
   *  Slots are read from savedAssetsRef, not this render's state: a switch
   *  adopts only after its awaits (the library write), so art dropped in
   *  that window must still win (#516). Texture and mask are checked again
   *  as they commit too, and a newer adopt or open drops them, so they land
   *  only on the master that asked (#687). A late image needs no such check:
   *  it lands under its own id, which only a master naming that id reads. */
  async function adoptMasterAssets(a: MasterAssets): Promise<void> {
    const { texture, mask, customImages } = savedAssetsRef.current;
    const current = newestRun("adopt");
    await Promise.all([
      !texture && a.texture ? onTexture(assetToFile(a.texture), current, fillEmpty(setTexture)) : null,
      !mask && a.mask ? onMask(assetToFile(a.mask), current, fillEmpty(setMask)) : null,
      (async () => {
        const missing = Object.entries(a.customImages ?? {}).filter(([id]) => !customImages[id]);
        if (!missing.length) return;
        const entries = await Promise.all(missing.map(async ([id, x]) =>
          [id, await readPacked(x, readCustomImage)] as const));
        if (!alive.current) return;
        setCustomImages((prev) => ({
          ...Object.fromEntries(entries.filter(([id]) => !prev[id]).map(([id, mint]) => [id, mint()])), ...prev,
        }));
      })(),
    ]);
  }

  /** Re-aim THIS document at `target`: the label routed through rebindLabel
   *  (non-destructive — whatever doesn't match is benched on `dormant`) and
   *  the master swapped, in one history step. No confirm: a toast names what
   *  was set aside and offers Undo, which is ⌘Z while the switch is still the
   *  latest step. Undo restores the master and label only — art
   *  adoptMasterAssets put into an EMPTY texture, mask or image slot stays, as
   *  asset slots sit outside the undo history. `clean` says whether the
   *  freshly bound master reads as saved (Open Master / the library pick) or
   *  not (a never-written duplicate, so Save Master stays live). */
  function commitRebind(target: Master, clean = true) {
    const { master: from, label: current } = docRef.current;
    const { label: next, dropped } = rebindLabel(current, from, target);
    const switched: Doc = { master: target, label: next };
    markDirty();
    setDoc(switched, false); // async callers: never fold into a nearby edit (#702)
    if (clean) { pristineMaster.current = target; repaintMasterDirty((n) => n + 1); }
    clearSelection();
    // The texture and mask survive a master switch, and so do their load errors.
    const notes = benchedNotes(dropped);
    // One id per editor, so a second switch replaces the first one's toast. A
    // switch with nothing to report leaves switchedDoc on the earlier one, so
    // the effect above retires that toast as the document moves on.
    if (notes.length) {
      switchedDoc.current = switched;
      notify.info(t("Switched to “{{name}}”", { name: target.name }), {
        id: toastId("switched"),
        description: notes.join(" · "),
        // Still checked here: a click can land before the effect has dismissed it.
        action: { label: t("Undo"), onClick: () => { if (docRef.current === switched) mutating(undo)(); } },
      });
    }
  }

  /** Parsed bytes from any Open Master source (native path, FS-Access
   *  handle, hidden input): remembered in the library and switched to at
   *  once, like a picker pick. */
  async function openMasterBytes(
    bytes: Uint8Array, name: string, src: { handle?: FileSystemFileHandle; path?: string },
  ) {
    const r = tryParseMaster(bytes);
    if (!r) return;
    await registerImportedFonts(r.assets.fonts); // before the switch renders with them
    await rememberMaster(r.master, name, bytes);
    refreshLibrary();
    commitRebind(r.master);
    // Bind Save Master only once the doc is on this master (#81).
    const id = r.master.id;
    masterFileHandle.current = src.handle ? { id, target: src.handle } : null;
    bindMasterPath(id, src.path);
    await adoptMasterAssets(r.assets);
  }

  /** MasterPicker's library pick. The bytes are
   *  already in the master cache (the picker resolved them from disk or the
   *  cache), so only the index / last-applied record needs touching. */
  async function pickLibraryMaster(target: Master, assets: MasterAssets) {
    await registerImportedFonts(assets.fonts); // before the switch renders with them
    const path = masterIndex()[target.id]?.path ?? "";
    await rememberMaster(target, path);
    refreshLibrary();
    masterFileHandle.current = null;
    bindMasterPath(target.id, isTauri() ? path : null);
    commitRebind(target);
    await adoptMasterAssets(assets);
  }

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

  /** Drop a remembered master from the library. The open document and the
   *  file on disk stay as they are. Returns the picker's Undo, which puts the
   *  library row back and re-lists it. */
  async function forgetLibraryMaster(id: string) {
    const undo = await removeFromLibrary(id);
    refreshLibrary();
    return async () => { await undo(); refreshLibrary(); };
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
        await openMasterBytes(await readArchiveFile(file), file.name, target);
      }
    } catch (err) {
      if (!isAbort(err)) reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
    }
  }

  /** A new untitled tab starts on the hardcoded fixture (useHistory is sync)
   *  and then swaps in the last master this operator applied — layers and
   *  positions only; fill values and raster assets stay off so the canvas
   *  is not the last beer. Queued on openChain so a File/OS open cannot
   *  interleave resetDocument with this swap; skipped once openedSeq is
   *  claimed or the operator has edited. */
  useEffect(() => {
    if (fileToOpen) return;
    let cancelled = false;
    openChain.current = openChain.current.then(async () => {
      // An open has claimed this editor (or it unmounted): stand down.
      const claimed = () => cancelled || fileToOpenRef.current || openedSeq.current !== 0;
      try {
        if (claimed()) return;
        const r = await resolveDefaultMaster();
        refreshLibrary(); // a resolve can remember or retire library rows
        if (claimed() || editedRef.current) return;
        const current = docRef.current;
        const untouched = current.master.id === SHIPPED_MASTER_ID
          && Object.keys(current.label.values).length === 0
          && !current.label.overrides
          && (current.label.enabledVariants?.length ?? 0) === 0;
        if (!untouched) return;
        const nextMaster = structureOnlyMaster(r.master);
        if (!masterDiff(current.master, nextMaster)) return;
        await registerImportedFonts(r.assets.fonts);
        if (claimed() || editedRef.current) return;
        restoringRef.current = true;
        try {
          resetDocument({ master: nextMaster, label: newLabel(nextMaster) });
          // Untitled restore is not an Open/Save of this document — do not
          // bind Save Master to the last file's path or a restart overwrites it.
          bindMasterPath(nextMaster.id, null);
        } finally {
          restoringRef.current = false;
        }
        if (claimed() || editedRef.current) return;
        // The template images structureOnlyMaster kept need their bytes. Not
        // the texture or mask: those are the last beer's, stripped above.
        await adoptMasterAssets({ customImages: r.assets.customImages });
        if (claimed() || editedRef.current) return;
        setEdited(false);
        setDirty(true);
      } catch (err) {
        if (!claimed()) reportLoadError(t("Could not restore master: {{error}}", { error: errMsg(err) }));
      } finally {
        if (!cancelled) setBootReady(true);
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boot restore once
  }, []);

  const reportOpenError = (err: unknown) => {
    if (!isAbort(err)) reportLoadError(t("Could not open label: {{error}}", { error: errMsg(err) }));
  };

  /** A .label's master couldn't be resolved: ask the operator. "Use current"
   *  opens it on this tab's master (as last saved); "Locate…" registers a picked .master and
   *  opens on that. Either way openProject rebinds the label onto the result
   *  (values the master lacks are benched, not lost). null = cancelled. */
  async function missingMasterChoice(id: string, hint: string | undefined, labelPath?: string): Promise<ResolvedMaster | null> {
    // An untrusted hint was never read, so it must not read as a file that
    // was looked for and found missing. A label-relative hint is shown as
    // the full path it was looked for at.
    if (hint) hint = hintPath(hint, labelPath);
    const where = !hint ? "" : hintTrusted(hint, labelPath) ? ` (last seen at ${hint})` : ` (remembered at ${hint}, which was not read)`;
    const choice = await new Promise<"current" | "locate" | null>((choose) =>
      setMissingMaster({ id, where, current: docRef.current.master.name, choose }));
    setMissingMaster(null);
    if (choice === null) openCancelled.current = true;
    // Read after the dialog: the tab may have switched masters meanwhile.
    const current = docRef.current.master;
    // Through this tab's own file: the library may name another file with the
    // same id (#405). That file is its own trust root (hintTrusted).
    if (choice === "current") {
      const own = saveTargetFor(masterFilePath.current, current.id) ?? undefined;
      return (await resolveMasterById(current.id, own, own))
        ?? { master: current, assets: { fonts: importedFontBundle(masterFontIds(current)) } };
    }
    if (choice !== "locate") return null;
    // Failures are reported here, never thrown: openWithRetry would swallow
    // one on a quiet attempt and ask again with no explanation.
    let bytes: Uint8Array, path: string;
    try {
      const target = await openThrough({ filter: masterFilter(), types: masterTypes() });
      if (target === undefined) { reportLoadError(t("Could not open master: this browser has no file picker. Use File → Open Master… first.")); return null; }
      if (target === null) { openCancelled.current = true; return null; }
      if ("path" in target) {
        [bytes, path] = [await readNativeFile(target.path), target.path];
      } else {
        const file = await target.handle.getFile();
        [bytes, path] = [await readArchiveFile(file), ""];
      }
    } catch (err) {
      if (!isAbort(err)) reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) }));
      return null;
    }
    const r = tryParseMaster(bytes);
    if (r) await rememberMaster(r.master, path, bytes, { applied: false });
    return r && { ...r, path: path || undefined };
  }

  /** Open a .label with quiet retries — shared by ALL entry points. The
   *  first read of a freshly saved, cloud-synced, or large just-downloaded
   *  file can fail while the OS materializes the bytes. */
  async function openWithRetry(getFile: () => Promise<LabelSource>): Promise<boolean> {
    const start = docRef.current;
    const assets = savedAssetsRef.current;
    // Changing a layer image edits its asset id in the document. The image
    // store alone can also change as the boot restore finishes decoding.
    const unchanged = () => docRef.current === start
      && savedAssetsRef.current.texture === assets.texture
      && savedAssetsRef.current.mask === assets.mask
      && !(activeRef.current && document.activeElement?.matches("[data-draft]"));
    const delays = [0, 300, 1200];
    for (let i = 0; i < delays.length; i++) {
      if (delays[i]) await new Promise((r) => setTimeout(r, delays[i]));
      const quiet = i < delays.length - 1;
      try {
        const r = await openProject(await getFile(), { quiet, unchanged });
        if (r !== false) return r === true; // "cancelled": the operator said no — don't ask again
      } catch (err) {
        if (!quiet) reportOpenError(err);
      }
    }
    return false;
  }

  /** File → Open Label…: unzip a .label of any generation (model/files.ts
   *  — v3 label.json direct, v2 through convertLabelV2 against the resolved
   *  master, a v1 config.json through convertConfigV1), then feed each
   *  embedded image through the exact handler a manual drop uses. */
  async function openProject(f: LabelSource, opts: { quiet: boolean; unchanged: () => boolean }): Promise<boolean | "cancelled"> {
    try {
      const unpacked = unpackLabel(f.bytes);
      const recoveredEdited = f.master && unpackMaster(f.master.edited);
      const recovered = f.master && { edited: recoveredEdited!.master, base: unpackMaster(f.master.base).master };
      let notes: string[] = [];
      let masterAssets: MasterAssets = {};
      let masterPath: string | undefined;
      let benched = false;
      // Legacy fixed collab ZIP roles (collab-left/, collab-center/) stay
      // READABLE: each is minted an id in the per-id store and becomes the
      // matching image layer's fill value.
      const legacyAssets: Record<string, LabelAsset> = {};
      const adoptLegacyCollab = (l: LabelFile): LabelFile => {
        let out = l;
        for (const slot of ["collabLeft", "collabCenter"] as const) {
          const a = unpacked.assets[slot];
          if (!a) continue;
          const id = mintCustomAssetId();
          legacyAssets[id] = a;
          out = setValue(out, slot, id);
        }
        return out;
      };
      let next: Doc;
      if (unpacked.legacy !== undefined) {
        // A v1 config.json has no master concept: it converts onto this
        // tab's master, its Collab checkbox becoming the variant where that
        // master has one. The master keeps its own images and Save target.
        const current = docRef.current.master;
        const cfg = parseConfigFile(unpacked.legacy);
        const r = convertConfigV1(cfg, legacyCollabEnabled(unpacked.legacy), current);
        notes = r.warnings;
        // From the ref: this open's render can predate a boot restore's images (#706).
        masterAssets = {
          customImages: imageBundle(savedAssetsRef.current.customImages, masterAssetIds(current)),
          fonts: importedFontBundle(masterFontIds(current)),
        };
        masterPath = saveTargetFor(masterFilePath.current, current.id) ?? undefined;
        next = { master: current, label: adoptLegacyCollab(r.label) };
      } else {
        const ref = unpacked.label ?? unpacked.v2!;
        const hint = ref.masterHint;
        // A recovered master needs no file: one found only supplies the Save
        // Master target and the template art the label doesn't embed.
        const resolved = recovered
          ? { assets: {}, ...await resolveMasterById(ref.masterId, hint, f.path), master: recovered.edited }
          : await resolveLabelMaster(ref.masterId, hint, f.path)
            ?? await missingMasterChoice(ref.masterId, hint, f.path);
        refreshLibrary(); // resolving (or the missing-master prompt) can remember or retire library rows
        if (!resolved) return "cancelled";
        // A recovered master's fonts come from its snapshot, not the file found.
        masterAssets = recoveredEdited
          ? { ...resolved.assets, fonts: { ...resolved.assets.fonts, ...recoveredEdited.assets.fonts } }
          : resolved.assets;
        masterPath = resolved.path;
        let l: LabelFile;
        // An old label's image scale folds into w/h against this master.
        if (unpacked.label) l = foldLabelScale(unpacked.label, resolved.master);
        else {
          const r = convertLabelV2(unpacked.v2!, resolved.master);
          l = r.label;
          notes = r.warnings;
        }
        // Bind to the master actually resolved — always, not only when the
        // id changed (the file was saved again under a new id): the label's
        // own master may since have dropped a layer or variant, and those
        // orphan ids are benched and reported instead of carried forever (#409).
        // Legacy collab roles are adopted first so they get the same check.
        // On its own master, a bench the FILE already carries (a collab
        // rebind) is not news on every open; checked against the file as
        // written, since convertLabelV2 benches a v2 label's orphans silently.
        const { label: bound, dropped } = rebindLabel(adoptLegacyCollab(l), undefined, resolved.master);
        const old = ref.masterId === resolved.master.id ? ref.dormant : undefined;
        const fresh = {
          values: dropped.values.filter((id) =>
            !old || !Object.hasOwn(old.values, id) || Object.hasOwn(ref.values, id)),
          variants: dropped.variants.filter((id) =>
            !old?.variants.includes(id) || ref.enabledVariants.includes(id)),
        };
        notes.push(...benchedNotes(fresh));
        // What was just benched is not in the file yet: Save stays live and a
        // close asks, so the cleaned label reaches disk.
        benched = fresh.values.length + fresh.variants.length > 0;
        next = { master: resolved.master, label: bound };
      }
      // Resolve untrusted overrides/values before installing the document or
      // decoding its assets; a malformed label must leave the old tab intact.
      // Resolving is not enough: the resolver tolerates layers the UI can't
      // draw (an unknown kind, a required field nulled), which would crash
      // the list or inspector past the open — so each resolved layer must
      // pass the master's own layer check (an off variant's raw diff rows
      // were checked by parseMaster already).
      // An imported font may be carried by the label or by its master. Each is
      // checked against its id and registered here, before the first render
      // that draws with it; a damaged one refuses the open.
      const importedFonts = new Set([...Object.keys(unpacked.assets.fonts ?? {}), ...Object.keys(masterAssets.fonts ?? {})]);
      await Promise.all([registerImportedFonts(masterAssets.fonts), registerImportedFonts(unpacked.assets.fonts)]);
      for (const { layer, variant } of layerRows(next.master, next.label).rows) {
        if (variant && !variant.enabled) continue;
        try { validateLayer(structuredClone(layer), "label", importedFonts); }
        catch (err) {
          // validateLayer's message carries the translated master prefix.
          const prefix = translate("Invalid master file: {{message}}", { message: "" });
          const message = errMsg(err);
          throw new Error(message.startsWith(prefix)
            ? translate("invalid override: {{message}}", { message: message.slice(prefix.length) }) : message);
        }
      }
      // Label-delta rule: the label's own embedded role wins; a missing one
      // falls back to the master's template asset. Image bytes merge the
      // same way, per id (spread order: master first, label last).
      const t = unpacked.assets.texture ?? masterAssets.texture;
      const m = unpacked.assets.mask ?? masterAssets.mask;
      const ci = { ...masterAssets.customImages, ...unpacked.assets.customImages, ...legacyAssets };
      // Decode every asset before resetDocument: a failed decode must leave
      // the previous doc and its Save target (rebound by the caller only on
      // success) intact (#81). Decoding mints no thumbnail URL (the commit
      // below does), so a failure here, or a tab closed meanwhile, has none
      // to release (#432).
      const [tex, msk, images] = await Promise.all([
        t && readPacked(t, readRaster),
        m && readPacked(m, readRaster),
        Promise.all(Object.entries(ci).map(async ([id, a]) => [id, await readPacked(a, readCustomImage)] as const)),
      ]);
      if (!alive.current) return "cancelled"; // the tab closed: no retry
      // Open leaves the editor live while reading and decoding. Never replace
      // work done during those awaits, nor clear its history or bind its file.
      if (!opts.unchanged()) {
        openCancelled.current = true;
        notify.warning(translate("Open cancelled because this label changed. Open the file again to retry."),
          { id: toastId("load-error") });
        return "cancelled";
      }
      docRun.current++;
      resetDocument(next, masterPath);
      if (recovered) pristineMaster.current = recovered.base; // the edits stay unsaved
      if (tex) swapLoaded(setTexture, tex);
      if (msk) swapLoaded(setMask, msk);
      if (images.length) setCustomImages(() => Object.fromEntries(images.map(([id, mint]) => [id, mint()])));
      setDirty(benched);
      setEdited(benched);
      // The label this replaced took its texture and mask with it, and their load errors.
      textureError.clear();
      maskError.clear();
      if (notes.length) notify.warning(translate("Opened {{file}} with changes", { file: baseName(f.name) }),
        { id: toastId("label-warning"), description: notes.join(" · ") });
      return true;
    } catch (err) {
      if (!opts.quiet) reportLoadError(t("Could not open {{name}}: {{error}}", { name: f.name, error: errMsg(err) }));
      return false;
    }
  }

  /** Opens handed down by the shell — OS file-opens and File → Open both
   *  land here. seq-gated so a re-render can never re-open; serialized so
   *  two opens never interleave their resetDocument/asset writes (including
   *  the boot-restore job queued on the same chain). */
  useEffect(() => {
    if (!fileToOpen || fileToOpen.seq === openedSeq.current) return;
    openedSeq.current = fileToOpen.seq;
    const mySeq = fileToOpen.seq;
    const { path, handle, file, recovered, recoveredPath, recoveredMaster } = fileToOpen;
    openChain.current = openChain.current.then(async () => {
      if (openedSeq.current !== mySeq) return; // a newer open superseded us
      openCancelled.current = false;
      try {
        if (path) {
          if (await openWithRetry(async () => ({ name: await basename(path), bytes: await readNativeFile(path), path })))
            bindPath(path);
        } else if (handle) {
          if (await openWithRetry(async () => fileSource(await handle.getFile())))
            bindHandle(handle);
        } else if (file) {
          if (await openWithRetry(async () => ({ ...await fileSource(file), master: recoveredMaster }))) {
            forgetProjectFile(recovered ? undefined : file.name);
            if (recovered) {
              // Still unsaved work: Save stays live, a close prompts, and the
              // snapshot moves to this tab's key before the old one goes —
              // a failed copy leaves it for the next launch to offer again.
              setDirty(true);
              setEdited(true);
              if (recoveredPath?.rebind) bindPath(recoveredPath.path, recoveredPath.modifiedAt);
              else if (recoveredPath) {
                // A warning of its own, beside the open's (benched values).
                notify.warning(t("Restored from {{file}}", { file: baseName(recoveredPath.path) }),
                  { id: toastId("restore-warning"), description: t("It moved, changed or is open in another tab, so Save asks where") });
              }
              const bytes = new Uint8Array(await file.arrayBuffer());
              // The path (and its baseline mtime) rides along only once
              // rebound, so a refused path stays refused after a second crash.
              const rebound = recoveredPath?.rebind ? recoveredPath : undefined;
              if (!recoveryKey || await keepRecovery(recoveryKey, {
                name: file.name, bytes, savedAt: Date.now(),
                filePath: rebound?.path, fileModifiedAt: rebound?.modifiedAt, master: recoveredMaster,
              }))
                void dropRecovery(recovered);
            }
          }
        }
      } catch (err) {
        reportOpenError(err);
      } finally {
        setBootReady(true);
        setOpenSettled({ seq: mySeq, cancelled: openCancelled.current });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileToOpen]);
  // Declared after the onMeta effect, so in a shared commit it runs second:
  // the queued open keeps claiming the tab until its meta has taken over (#694).
  useEffect(() => {
    if (!openSettled) return;
    onOpenSettled(openSettled.seq, openSettled.cancelled);
    setOpenSettled(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSettled]);

  /** Every command the app exposes, once. The palette and AppMenu read this
   *  list, while the key listener dispatches off `key`. A ⌘ key here fires
   *  even inside a text field, so never bind one a field needs (A/C/V/X/Z). */
  // The on-label toolbar or suggestions take the floating inspector's place.
  const editingLayer = editSession ? rowById.get(editSession)?.layer : undefined;
  const inlineTools = editingLayer?.kind === "text" && (!editingLayer.input || !!surface);
  const inspectorHidden = !!picker || (!phone && (transforming || panning || inlineTools));
  const inspectorBox = useMemo(() => {
    if (phone || !drawBoxes || !selected.length || inspectorHidden) return;
    const layers = previewLayers.filter((l) => selected.includes(l.id));
    return selectionBounds(hitBoxesFromLayout(layers, drawBoxes));
    // hitBoxesFromLayout reads the bleed shift set by setLayoutBleed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, drawBoxes, selected, inspectorHidden, previewLayers, render.bleedIn]);
  const inspectorPage = useStableCallback(() => previewRef.current?.getPageElement() ?? null);
  /** File → Save Master… and the picker's button: the review writes into the
   *  version the picker names, and both say which. */
  const saveLabel = version === null ? t("Save Master…") : t("Save Variant…");
  const commands: Command[] = [
    { id: "tab-new", label: t("New Tab"), key: "n", mods: "⌘", run: onNewTab },
    { id: "tab-close", label: t("Close Tab"), key: "w", mods: "⌘", run: onCloseTab },
    { id: "project-open", label: t("Open Label…"), key: "o", mods: "⌘", run: onOpenProject },
    { id: "project-save", label: t("Save Label"), key: "s", mods: "⌘",
      disabled: !dirty, run: () => void saveProject() },
    { id: "project-save-as", label: t("Save Label As…"), key: "s", mods: "⇧⌘",
      run: () => void saveProject(true) },
    { id: "master-open", label: t("Open Master…"), run: () => void openMasterPicker() },
    // Names the version it writes into, like the picker's button (saveLabel).
    { id: "master-save", label: saveLabel, disabled: !masterDirty,
      run: () => requestMasterSave(false) },
    { id: "master-save-as", label: t("Save Master As…"), run: () => requestMasterSave(true) },
    // The first export in a tab asks where (beside its .label); later ones
    // rewrite those files silently, and the As… commands ask again.
    // They don't wait for the preview: the builds load their own fonts and art.
    // They grey out only while an export runs; on a blocked label they stay
    // enabled and guardExport explains why nothing was built.
    // Settings → Export as (Art + mask) decides what ⌘E / ⇧⌘E save: one PDF / PSD
    // with White Ink inside, or the art + mask pairs.
    ...(render.twoFilePdfExport ? [
      { id: "export-both", label: t("Export PDFs"), key: "e", mods: "⌘" as const,
        disabled: exportBusy, run: guardExport(() => void buildFull({ labelPath: filePath }, "pair")) },
      { id: "export-both-as", label: t("Export PDFs As…"),
        disabled: exportBusy, run: guardExport(() => void buildFull({ labelPath: filePath, ask: true }, "pair")) },
      { id: "export-art", label: t("Export Label PDF"),
        disabled: exportBusy, run: guardExport(() => void exportPdfPlate("art", { labelPath: filePath })) },
      { id: "export-mask", label: t("Export Mask PDF"),
        disabled: exportBusy, run: guardExport(() => void exportPdfPlate("mask", { labelPath: filePath })) },
      { id: "export-psds", label: t("Export PSDs"), key: "e", mods: "⇧⌘" as const,
        disabled: exportBusy, run: guardExport(() => void exportPsd({ labelPath: filePath }, "pair")) },
      { id: "export-psds-as", label: t("Export PSDs As…"),
        disabled: exportBusy, run: guardExport(() => void exportPsd({ labelPath: filePath, ask: true }, "pair")) },
    ] : [
      { id: "export-pdf", label: t("Export PDF"), key: "e", mods: "⌘" as const,
        disabled: exportBusy, run: guardExport(() => void buildFull({ labelPath: filePath })) },
      { id: "export-pdf-as", label: t("Export PDF As…"),
        disabled: exportBusy, run: guardExport(() => void buildFull({ labelPath: filePath, ask: true })) },
      { id: "export-psd", label: t("Export PSD"), key: "e", mods: "⇧⌘" as const,
        disabled: exportBusy, run: guardExport(() => void exportPsd({ labelPath: filePath })) },
      { id: "export-psd-as", label: t("Export PSD As…"),
        disabled: exportBusy, run: guardExport(() => void exportPsd({ labelPath: filePath, ask: true })) },
    ]),
    { id: "export-ai", label: t("Export Illustrator (.ai)"),
      disabled: exportBusy, run: guardExport(() => void exportAi({ labelPath: filePath })) },
    { id: "export-ai-as", label: t("Export Illustrator (.ai) As…"),
      disabled: exportBusy, run: guardExport(() => void exportAi({ labelPath: filePath, ask: true })) },
    { id: "pdf-cmyk", label: t("Use CMYK for PDFs"),
      run: () => onRenderChange({ ...render, cmykPdf: !render.cmykPdf }) },
    { id: "undo", label: t("Undo"), shortcut: "⌘Z", disabled: !canUndo, run: mutating(undo) },
    { id: "redo", label: t("Redo"), shortcut: "⇧⌘Z", disabled: !canRedo, run: mutating(redo) },
    { id: "variant-new", label: t("New Variant"), run: onNewVariant },
    { id: "layer-add-text", label: t("Add Text Layer"), run: () => onAddLayer("text") },
    { id: "layer-add-image", label: t("Add Image Layer"), run: () => onAddLayer("image") },
    { id: "layer-add-mask", label: t("Add Mask Layer"), run: () => onAddLayer("mask") },
    { id: "layer-add-barcode", label: t("Add Barcode Layer"), run: () => onAddLayer("barcode") },
    { id: "layer-add-qr", label: t("Add QR Layer"), run: () => onAddLayer("qr") },
    { id: "layer-rename", label: t("Rename"), key: "r", mods: "⌘",
      disabled: settingsOpen || selected.length !== 1 || !inspected,
      run: () => {
        setSidebarOpen(true);
        // Let the menu or palette restore focus before opening the name field.
        requestAnimationFrame(() => { if (activeRef.current) renameSelected.current?.(); });
      } },
    { id: "layer-duplicate", label: t("Duplicate Layer"), key: "d", mods: "⌘",
      disabled: selected.length !== 1 || !inspected || isPage(inspected.layer),
      run: () => duplicateLayer(selected[0]) },
    { id: "layer-visibility", label: inspected && !rowDraws(inspected) ? t("Show") : t("Hide"),
      key: "h", mods: "⇧⌘", disabled: settingsOpen || !inspected,
      run: () => { if (inspected) patchShared(inspected.layer, { enabled: !rowDraws(inspected) }); } },
    { id: "layer-lock", label: inspected?.layer.locked ? t("Unlock") : t("Lock"),
      key: "l", mods: "⇧⌘", disabled: settingsOpen || !inspected || isPage(inspected.layer),
      run: () => { if (inspected) patchShared(inspected.layer, { locked: !inspected.layer.locked }); } },
    // Delete/Backspace reach this through their own listener (see above),
    // which stands aside in text fields; the shortcut here is display-only.
    { id: "layer-remove", label: t("Remove Layer"), shortcut: "⌫", disabled: !removable,
      run: () => onRemoveLayer(selected[selected.length - 1]) },
    { id: "settings", label: t("Settings…"), key: ",", mods: "⌘", run: () => setSettingsOpen((open) => !open) },
    { id: "view-label", label: t("Label"), key: "1", run: () => show2d("art") },
    { id: "view-mask", label: t("Mask"), key: "2", run: () => show2d("mask") },
    { id: "view-rendered", label: t("Rendered"), key: "3", run: () => setViewMode("rendered") },
    { id: "view-can", label: t("Can"), key: "4", run: () => setViewMode("can") },
    { id: "view-one-can", label: t("One Can"), disabled: viewMode !== "can", run: () => setCans(1) },
    { id: "view-four-pack", label: t("Four-Pack"), disabled: viewMode !== "can", run: () => setCans(4) },
    // ⌘B is display-only: SidebarProvider's own listener handles the key.
    { id: "layers", label: t("Layers"), shortcut: "⌘B", run: () => setSidebarOpen((open) => !open) },
    { id: "rulers", label: t("Rulers"), key: "r",
      disabled: !twoD, run: () => setShowRulers((shown) => !shown) },
    { id: "guides", label: t("Guides"), key: "g",
      run: () => setShowGuides((shown) => !shown) },
    // Zoom about the pane centre (the 3D views dolly their camera).
    { id: "zoom-in", label: t("Zoom In"), key: "=", mods: "⌘", run: () => zoomTo((z) => z * ZOOM_FACTOR) },
    { id: "zoom-out", label: t("Zoom Out"), key: "-", mods: "⌘", run: () => zoomTo((z) => z / ZOOM_FACTOR) },
    { id: "zoom-fit", label: t("Zoom to Fit"), key: "0", mods: "⌘", run: () => zoomTo(() => 1) },
    { id: "unit-in", label: t("Inches"), run: () => setUnit("in") },
    { id: "unit-mm", label: t("Millimetres"), run: () => setUnit("mm") },
    { id: "unit-pt", label: t("Points"), run: () => setUnit("pt") },
    { id: "unit-px", label: t("Pixels"), run: () => setUnit("px") },
    { id: "theme-system", label: t("System"), run: () => setTheme("system") },
    { id: "theme-light", label: t("Light"), run: () => setTheme("light") },
    { id: "theme-dark", label: t("Dark"), run: () => setTheme("dark") },
    { id: "help-guide", label: t("Captiva Guide"), run: () => void openGuide() },
  ];
  /** The check rows' state, for the menus and the palette alike. */
  const checked = {
    "pdf-cmyk": render.cmykPdf,
    "view-label": view === "label",
    "view-mask": view === "mask",
    "view-can": view === "can",
    "view-rendered": view === "rendered",
    "view-one-can": cans === 1,
    "view-four-pack": cans === 4,
    layers: sidebarOpen,
    rulers: showRulers,
    guides: showGuides,
    "unit-in": unit === "in",
    "unit-mm": unit === "mm",
    "unit-pt": unit === "pt",
    "unit-px": unit === "px",
    "theme-system": theme === "system",
    "theme-light": theme === "light",
    "theme-dark": theme === "dark",
  };
  const index = Object.fromEntries(commands.map((c) => [c.id, c])) as Record<string, Command>;
  const byId = (id: string): Command => {
    const c = index[id];
    if (!c) throw new Error(`Unknown command: ${id}`);
    return c;
  };
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  /** Run command `id` the way its ⌘ key does: commit the focused field's
   *  held typing, then look the command up again, since the commit can
   *  change what it acts on and whether it is enabled. */
  const runAfterDraft = (id: string) => {
    commitFieldDraft();
    const cmd = commandsRef.current.find((c) => c.id === id);
    if (cmd && !cmd.disabled) cmd.run();
  };

  /** The layer a fill field shows: a value the resolver rejected (errors[id])
   *  is shown as STORED, not as the master fallback the resolved layer
   *  carries — the field and its error must name the same value. Both
   *  fill fields use it: the inspector's (#128/#129) and the on-canvas
   *  editor's (#171). */
  function shownLayer(resolved: Layer): Layer {
    const stored = label.values[resolved.id];
    return errors[resolved.id] && stored !== undefined
      ? withStoredValue(resolved, stored) : resolved;
  }

  /** The inspector's content slot for the selected layer: the rich text
   *  field (or number/code box) for text, the image well for images, the
   *  payload box for barcode/QR — each writing through setContent, so every
   *  layer's content belongs to this label. */
  function contentFor(resolved: Layer): React.ReactNode {
    const layer = shownLayer(resolved);
    const id = `${layer.id}-content`;
    if (layer.kind === "text") {
      return (
        <TextEditor id={id} label={t(layer.input === "number" ? "Number" : layer.input === "code" ? "Code" : "Text")}
          lines={layer.lines} base={layer.style}
          onChange={(lines) => setContent(layer, lines, id)}
          uppercase={uppercaseOf(layer)}
          input={layer.input} min={layer.min} max={layer.max} symbology={layer.symbology}
          suffix={layer.suffix} choices={layer.choices} title={layer.title}
          onTabOut={() => tabToLayer(layer.id)} />
      );
    }
    if (layer.kind === "image") {
      if (layer.role === "background") {
        return <FileDrop label={t("Texture")} accept={{ "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"] }}
          fileName={texture?.name} previewUrl={texture?.previewUrl}
          onFile={(f) => void onTexture(f)} onClear={() => clearLoaded("texture", setTexture)} />;
      }
      if (layer.role === "mask") {
        return <FileDrop label={t("Metallic mask")} accept={{ "image/png": [".png"], "image/webp": [".webp"] }}
          fileName={mask?.name} previewUrl={mask?.previewUrl}
          onFile={(f) => void onMask(f)} onClear={() => clearLoaded("mask", setMask)} />;
      }
      const file = customImages[layer.asset];
      const printMask = layer.role === "printMask";
      return <FileDrop label={printMask ? t("Mask") : t("Image")} accept={{
        "image/svg+xml": [".svg"], "image/png": [".png"],
        ...(printMask ? { "image/webp": [".webp"] } : { "image/jpeg": [".jpg", ".jpeg"] }),
      }}
        fileName={file?.name} previewUrl={file?.previewUrl}
        onFile={(f) => onLayerImage(layer, f).then(imageError.clear, (err) => imageError.set(t("Could not load image: {{error}}", { error: errMsg(err) })))}
        // In history (the well names ⌘Z): returns no undo of its own. Its own
        // step (coalesce false), so ⌘Z right after a fast drop-then-X brings
        // the art back instead of undoing the drop too.
        onClear={() => { setContent(layer, "", false); }} />;
    }
    // A code layer edits its TEMPLATE (`format`, stashed by resolveLayers when
    // the value carried {ref}s), never the expansion — typing into the
    // expansion would bake today's beer name into the master. `value` is the
    // template verbatim whenever there are no refs to expand.
    const template = layer.format ?? layer.value;
    // Leave hand-written templates (multiple refs, custom transforms) editable verbatim.
    const link = layer.kind === "qr" ? parseLink(template) : undefined;
    if (link && formatLink(link.prefix, link.id ?? "") === template) {
      return <QrDestination key={id} id={id} link={link} value={layer.value} rows={rows} error={errors[layer.id]}
        onChange={(next, typing) => setContent(layer, next, typing ? id : false)}
        onTabOut={() => tabToLayer(layer.id)} />;
    }
    return (
      <div className="space-y-1" onKeyDown={tabOutKey(() => tabToLayer(layer.id))}>
        <Label id={`${id}-label`} htmlFor={id} className="text-xs text-muted-foreground">
          {layer.kind === "barcode" ? t("Code") : t("Value")}
        </Label>
        {/* A vocabulary makes this the same picker the styled fields use —
            the barcode's tiers are filled HERE, not through TextEditor. */}
        {layer.choices?.length ? (
          <ChoiceBox id={id} className="h-7 font-mono text-xs" value={template}
            choices={layer.choices} invalid={!!errors[layer.id]}
            placeholder={layer.kind === "qr" ? "https://example.com/beer/{name|slug}" : t("digits")}
            onCommit={(v) => setContent(layer, v, id)} />
        ) : (
          <Input id={id} className="h-7 font-mono text-xs" value={template}
            placeholder={layer.kind === "qr" ? "https://example.com/beer/{name|slug}" : t("digits")}
            aria-invalid={errors[layer.id] ? true : undefined}
            onChange={(e) => setContent(layer, e.target.value, id)} />
        )}
        {errors[layer.id] && <p className="text-xs text-destructive-text">{errors[layer.id]}</p>}
        {layer.format !== undefined && (
          <p className="truncate font-mono text-[11px] text-muted-foreground" title={layer.value}>
            → {layer.value}
          </p>
        )}
      </div>
    );
  }

  // Stable identities for the memoized panels, so a keystroke re-renders only
  // the inspector and the canvas (#605).
  // In selection mode the list's own picks keep the mode on (modeSelection).
  const listSelect = useStableCallback((id: string, mods: SelectMods) => {
    if (!selecting) { pick(id, mods); return; }
    const next = resolveSelect(selection, id, mods, listOrder());
    setSelection(next);
    setModeSelection(next);
  });
  const listEditContent = useStableCallback((id: string) => {
    if (phone) closeLayers();
    editContent(id);
  });
  // Show and lock on a selected row act on the whole selection, as its
  // drag, reorder and Delete do.
  const listToggle = useStableCallback((id: string, prop: "enabled" | "locked", value: boolean) => {
    const row = rowById.get(id);
    if (row) patchShared(row.layer, { [prop]: value });
  });
  const listRename = useStableCallback((id: string, name: string) => patch(id, { name }));
  const listReorder = useStableCallback((id: string, delta: number) =>
    edit((d) => moveLayersIn(d, gestureIds(selected, id), id, delta)));
  // On a phone a new layer opens its inspector, which Layers would cover.
  const listAdd = useStableCallback((kind: AddLayerKind) => {
    onAddLayer(kind);
    if (phone) closeLayers();
  });
  const listRemove = useStableCallback(onRemoveLayer);
  const listStartSelecting = useStableCallback(() => setModeSelection(selection));
  /** The row menu's Reset to Master: drops this label's design overrides on
   *  the layer and the rest of the selection, as one undo step. Content
   *  (label.values) stays. A label-only layer is skipped: its override is its
   *  only definition, so clearing it would delete the layer. */
  const listReset = useStableCallback((id: string) =>
    editLabel((l) => gestureIds(selected, id).reduce((next, k) =>
      next.overrides?.[k] && !isLabelOnly(master, next, k) ? clearLabelOverride(next, k) : next, l)));
  const rulerMargin = useStableCallback((margin: number) =>
    editMaster((m) => ({ ...m, guides: { ...m.guides, left: margin, right: margin, top: margin, bottom: margin } })));
  const rulerSnap = useStableCallback(snapGuidePoint);
  const menuError = useStableCallback((text: string, source?: "quit") =>
    notify.error(text, { id: toastId(source === "quit" ? "native-quit" : "native-menu") }));
  // The menubar's commands and check states change only when a row would:
  // JSON drops `run`, and each copy's run calls this render's command.
  const menuSignature = JSON.stringify([commands, checked]);
  const menuCommands = useMemo(() => commands.map((c) => ({
    ...c, run: () => commandsRef.current.find((latest) => latest.id === c.id)!.run(),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- menuSignature is commands minus run
  })), [menuSignature]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- menuSignature includes checked
  const menuChecked = useMemo(() => checked, [menuSignature]);

  return (
    <TooltipProvider>
      <Dialog open={!!missingMaster} onOpenChange={(open) => !open && missingMaster?.choose(null)}>
        <DialogContent bar="lock" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("This label was made with a different master")}</DialogTitle>
            <DialogDescription>
              {t("Master “{{id}}”{{where}} isn’t in your library. Open the label on “{{current}}”, or locate its .master file.", { id: missingMaster?.id, where: missingMaster?.where, current: missingMaster?.current })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => missingMaster?.choose(null)}>{t("Cancel")}</Button>
            <Button variant="outline" onClick={() => missingMaster?.choose("locate")}>{t("Locate .master…")}</Button>
            <Button onClick={() => missingMaster?.choose("current")}>{t("Use “{{name}}”", { name: missingMaster?.current })}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Gated on `active` like the Settings page and the inspector Sheet: a pending
          review stays with its tab (hidden while another tab is in front,
          back on return) so a confirm can only write the visible tab's master. */}
      {pendingSave && (
        <Suspense fallback={active ? <DialogLoading /> : null}>
          <MasterSaveReview open={active} as={pendingSave.as} changes={masterChangeList} unit={unit}
            target={master.variants.find((v) => v.id === version)?.name}
            onCancel={() => { settleReview(false); setPendingSave(null); }}
            onConfirm={(promote) => {
              const { as } = pendingSave;
              setPendingSave(null);
              writeMaster(as, promote);
            }} />
        </Suspense>
      )}
      {/* Figma-style three-region shell: collapsible left Sidebar (Layers),
          preview center, inspector sheet right. On a phone Layers slides
          over the preview instead of sitting beside it. */}
      <SidebarProvider hotkey={active} open={sidebarOpen}
        onOpenChange={(open) => (open ? setSidebarOpen(true) : closeLayers())} className="min-h-0 h-full">
        <Sidebar overlay={phone}>
          {/* macOS overlay title bar (src/titlebar.ts): the traffic lights sit
              in the sidebar's top corner, so its content starts below this
              strip, which drags the window. Header height, so the first row
              lines up with the tab strip. Hidden everywhere else. */}
          <div data-tauri-drag-region className="hidden h-10 shrink-0 titlebar:block" />
          {/* Click on empty sidebar space deselects, except in selection
              mode, where a finger that misses a row must not lose a
              selection built tap by tap. React bubbles a PORTALED menu's
              click (Add layer, the master picker) through here too, so only
              a target really inside the sidebar counts. */}
          {/* The Settings page takes the sidebar for its groups. */}
          {settingsOpen ? <SidebarContent><SettingsNav onBack={() => setSettingsOpen(false)} /></SidebarContent> : <SidebarContent onClick={(event) => {
            const target = event.target;
            if (!(target instanceof Element && event.currentTarget.contains(target))) return;
            if (!selecting && !target.closest('[data-layer-id], button, a, input, [role="button"], [role="combobox"], [contenteditable="true"]')) clearSelection();
            // Picking a layer on a phone uncovers the preview. Here, not in
            // onSelect: that also runs on a long-press, which opens the row menu.
            // A modifier click is building a multi-selection, so Layers stays.
            // So does any row tap in selection mode.
            if (phone && !selecting && target.closest("[data-layer-id]") && !(event.shiftKey || event.metaKey || event.ctrlKey)) closeLayers();
          }}>
            {/* The master picker, then the ONE Layers list (spec: UI). */}
            <MasterPicker master={master}
              library={library} resolve={resolveLibraryMaster}
              onMaster={pickLibraryMaster} onNewVariant={onNewVariant}
              onRenameVersion={onRenameVersion} onRemoveVersion={onRemoveVersion}
              onSaveMaster={() => requestMasterSave(false)} saveLabel={saveLabel} templateMoved={templateMoved}
              onForget={forgetLibraryMaster}
              version={version} onVersion={switchVersion} />
            <LayerList rows={rows} selected={selected} hover={active ? layerHover : undefined}
              onSelect={listSelect}
              onEditContent={listEditContent}
              onToggle={listToggle}
              onRename={listRename} renameSelected={renameSelected} onDuplicate={duplicateLayer}
              onReorder={listReorder}
              onAdd={listAdd} addFocus={phone ? layersToggle : undefined} onRemove={listRemove} invalid={flaggedLayers}
              onReset={listReset}
              selecting={selecting} onStartSelecting={listStartSelecting}
              />
          </SidebarContent>}
        </Sidebar>
        <SidebarInset className="flex h-full flex-col overflow-hidden">
        {/* macOS overlay title bar (src/titlebar.ts): the header is the window's
            drag region (a bare attribute: only its own surface drags, its
            buttons click) and keeps its height while the Layers toggle leaves
            its flow. The toggle sits at a fixed spot right of the traffic
            lights (their 69px extent plus the 9px they sit in from the edge,
            6px down to centre the glyph on their 16px midline), so it neither
            moves with the sidebar nor sits under them. Anything else the
            header gains starts at its own left edge, under the lights while
            the sidebar is collapsed. Its 57px height on a phone's touch
            screen is restated by hand as BELOW_HEADER
            (src/components/ui/sonner.tsx), which starts the toasts below it:
            change one, change the other. */}
        <header data-tauri-drag-region={overlayTitlebar() ? "" : undefined}
          className="flex items-center gap-3 bg-sidebar text-sidebar-foreground px-3 py-2 titlebar:h-10">
          <SidebarTrigger ref={layersToggle} className="size-6 titlebar:fixed titlebar:top-[6px] titlebar:left-24 titlebar:z-20"
            title={t("Layers ({{shortcut}})", { shortcut: shortcutLabel("⌘B") })} aria-label={t("Layers")} />
          {/* Only the active tab renders the menu: under Tauri AppMenu
              installs the one native application menu, a singleton. */}
          {active && <div className="contents" inert={covered}>
            <AppMenu actions={menuCommands}
              onNativeError={menuError}
              onCheckForUpdates={onCheckForUpdates} updateInstalled={!!updateInstalled} checked={menuChecked} />
          </div>}
          {/* The blocked-export reason's announcement, mounted before the
              label is blocked so a screen reader hears it appear. The visible
              explanation is the toast an export attempt shows. */}
          <span role="status" data-export-blocked-status className="sr-only">
            {blocked ? t("Export blocked: {{reason}}", { reason: blockedWhy }) : ""}
          </span>
          {/* Open Master's fallback — see masterInput/openMasterPicker. No
              `accept` on a touch screen, where a phone's picker can grey out a
              custom extension; the open refuses a wrong file. */}
          <input ref={masterInput} type="file" accept={coarse ? undefined : MASTER_EXT} hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              void readArchiveFile(f).then((bytes) => openMasterBytes(bytes, f.name, {}))
                .catch((err) => reportLoadError(t("Could not open master: {{error}}", { error: errMsg(err) })));
            }} />
          {/* A phone has no keyboard for ⌘Z: Undo and Redo get buttons. At
              the right end only when upright: sideways, the right-hand
              inspector would cover them. Like the ⌘ commands they land a
              field's held typing first and then run the command as it stands
              after that (runAfterDraft). */}
          {phone && (
            <div className={cn("flex items-center gap-1", narrow && "ml-auto")} inert={covered}>
              <Button variant="ghost" size="icon-sm" className="size-6" aria-label={byId("undo").label}
                disabled={byId("undo").disabled} onClick={() => runAfterDraft("undo")}>
                <Undo2 />
              </Button>
              <Button variant="ghost" size="icon-sm" className="size-6" aria-label={byId("redo").label}
                disabled={byId("redo").disabled} onClick={() => runAfterDraft("redo")}>
                <Redo2 />
              </Button>
            </div>
          )}
          {active && <div ref={updateStatusHost} inert={covered} className="ml-auto flex shrink-0 items-center empty:hidden" />}
        </header>
      {/* The slot under the menubar for the workspace tab strip and the
          updater's plain bar. The strip is hidden, not
          unmounted, while the Settings page is up: settings belong to the
          app, not to a tab. */}
      {active && <div className={settingsOpen ? "contents *:data-tab-strip:hidden" : "contents"} ref={tabStripHost} inert={covered} />}
      {/* The Settings page covers the workspace, which stays mounted and
          laid out underneath (invisible and inert, not display:none) so the
          label, its view and its canvases are as they were on Back.
          Invisible, because the rulers and guides stack above the page. */}
      <div className="relative flex min-h-0 flex-1" inert={covered}>
      {settingsOpen && (
        // The dialog-content marker is what dialogOpen() looks for: while the
        // page is up, the ⌘ commands, bare keys and arrow nudge leave the
        // label behind it alone, as they did behind the Settings dialog.
        // That also blocks ⌘, itself, so the effect beside settingsOpen
        // closes the page on Escape and ⌘,.
        <section data-settings-page data-slot="dialog-content" aria-label={t("Settings")} hidden={!active}
          className="absolute inset-0 z-10 overflow-y-auto border-l border-sidebar-border bg-background">
          <Suspense fallback={null}>
            {/* Inside the Suspense so it mounts with the fields: the page
                opens focused on its first field. */}
            <div className="mx-auto flex w-full max-w-md flex-col gap-6 p-6"
              ref={focusSettings}>
              <h1 className="text-sm font-medium">{t("Settings")}</h1>
              <RenderSettingsFields value={render} onChange={onRenderChange} />
            </div>
          </Suspense>
        </section>
      )}
      <div className={cn("flex min-h-0 flex-1", settingsOpen && "invisible")} inert={settingsOpen}>
        {/* Under 768px wide the inspector rises from the bottom: the section
            (preview pane and toolbar) keeps the sheet's height clear, so the
            toolbar rests on the sheet. Both read --bottom-sheet-height
            (index.css), which yields on a short screen to keep the preview. */}
        <section className={cn("flex min-w-0 flex-1 flex-col",
          narrow && "transition-[margin] duration-200 motion-reduce:transition-none",
          narrow && active && inspected && !picker && "mb-(--bottom-sheet-height)")}>
          <div
            ref={previewPane}
            data-slot="preview-pane"
            data-rulers={showRulers && twoD ? "" : undefined}
            // Desktop floats over the artwork. Only a landscape phone
            // reserves space on the right, including in the toolbar below.
            className={cn("relative flex min-h-0 flex-1 touch-none overflow-hidden border-l border-sidebar-border bg-background",
              "transition-[margin] duration-200",
              active && inspected && phone && !narrow && !picker && "mr-[300px]",
              panning && "cursor-grabbing")}
            onContextMenu={(e) => viewMode === "2d" && e.preventDefault()}
            // Clicking the pasteboard — the pane around the label sheet —
            // deselects, which is what closes the inspector (its `open` is
            // derived from the selection). The sheet's own misses already
            // deselect via PreviewCompare's hit test; this covers the gap
            // outside it. A mouse pans with the right button, and a finger
            // gesture that moved the view swallows its trailing click
            // (onPaneClickCapture), so this click is a tap or a left click.
            // touch-none keeps the browser from scrolling or zooming the
            // page instead.
            onPointerDownCapture={onPanePointerDownCapture}
            onClickCapture={onPaneClickCapture}
            onClick={(e) => {
              if (viewMode !== "2d") return;
              const t = e.target;
              if (t instanceof Element
                && !t.closest('[data-slot="label-sheet"], [data-guide-control]')) clearSelection();
            }}
            onPointerDown={onPanStart}
            onPointerMove={onPanMove}
            onPointerUp={onPanEnd}
            onPointerCancel={onPanEnd}>
            <div
              className={cn("flex min-h-0 min-w-0 flex-1 transition-[filter,opacity] duration-200",
                exporting && "blur-sm opacity-70")}>
            {/* One editor across all modes. Only the 2D page needs a CSS
                zoom transform and ruler insets; the scene owns its camera. */}
            <div
              ref={zoomLayer}
              className="flex min-h-0 min-w-0 flex-1"
              style={{
                transformOrigin: "0 0",
                containerType: "size",
                ...(twoD && showRulers && { paddingTop: RULER_SIZE, paddingLeft: RULER_SIZE }),
              }}>
            <PreviewCompare ref={previewRef} unit={unit} hover={layerHover}
              painted={opening.frame}
              canvasRender={active ? proof.canvasSource : null}
              surface={surface} surfaceBoxes={surface ? drawBoxes : undefined} surfaceGuides={surfaceGuides}
              bleedIn={render.bleedIn}
              layers={previewLayers}
              editLayerOf={shownLayer}
              selected={selected}
              onPick={pick}
              // Live per-keystroke updates so the canvas render IS the edit
              // feedback, folded into one undo step per session (inPlaceStep;
              // an undo or another edit mid-session starts a new one). Keystrokes
              // learn no choice (every prefix would join the list); the
              // session's final value is learned once, on commit, inside
              // that same undo step.
              onEditUppercase={(id, uppercase, first) => patch(id, { style: { uppercase } }, inPlaceStep(first))}
              fontFamily={family}
              onEditType={phone ? undefined : (id, change, first) => patch(id, change, inPlaceStep(first))}
              onEditText={(id, lines, first) => edit((d) => setContentIn(d, id, lines, false), inPlaceStep(first))}
              onEditCommit={(id) => edit((d) => learnValueIn(d, id), true)}
              onDrag={onDrag}
              onResize={onResize}
              onDragCancel={cancelGesture}
              onEditSession={setEditSession}
              onTransforming={setTransforming}
              liveView={liveView}
              onOpenProperties={phone ? undefined : () => setInspectorSection("properties")}
              onTabOut={tabToLayer}
              onSplit={setSplit}
              bleed={showGuides}
              cornerRadiusPct={render.cornerRadius}
              zoom={zoom}
              onRenderError={setRenderError}>
              {active && CanView && (
                <CanView ref={canView} opening={opening.frame} onFirstFrame={opening.dismiss}
                  initialView={carried.current} onZoom={onCameraChange}
                  surface={surface} interactive={!twoD && (!!editSession || transforming)}
                  layers={previewLayers} source={proof.canvasSource} bleedIn={render.bleedIn}
                  mode={surfaceMode} prepare={twoD ? intent : null}
                  cornerRadiusPct={render.cornerRadius}
                  edgeSoftnessPct={render.edgeSoftness} curvePct={curvePct} lightDeg={lightDeg} exporting={!!exporting}
                  onRenderError={setRenderError} />
              )}
            </PreviewCompare>
            </div>
            {active && !twoD && !renderError && <div ref={opening.cover} aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center empty:hidden" />}
            </div>
            {viewMode === "2d" && (
              <Rulers paneRef={previewPane} previewRef={previewRef} view={liveView}
                showRulers={showRulers} unit={unit} onUnitChange={setUnit}
                showGuides={showGuides} marginPt={marginPt}
                onMarginChange={rulerMargin} manual={anchors.manual} picker={picker}
                onAddManual={anchors.add} onMoveManual={anchors.move} onSnapGuide={rulerSnap}
                onRemoveManual={anchors.remove} bleedIn={render.bleedIn} dpi={render.dpi} />
            )}
            {/* Always mounted, so a screen reader announces the note when
                an export fills it: a live region that mounts already holding
                its text is not announced. Shown whether or not the preview
                is ready — PSD export doesn't wait for it. */}
            <span role="status" data-export-status className="pointer-events-none absolute bottom-2 left-2 flex items-center gap-1.5 text-xs text-muted-foreground">
              {exporting && <>
                <span className="size-3 animate-spin rounded-full border border-muted-foreground/40 border-t-foreground" />
                {{ pdf: t("Building PDF…"), pdfs: t("Building PDFs…"), psd: t("Building PSD…"), psds: t("Building PSDs…"), ai: t("Building Illustrator (.ai)…") }[exporting]}
              </>}
            </span>
            {/* Drop a texture or mask anywhere in the window; the overlay
                draws over this pane only, so the sidebar and the inspector's
                drop wells stay visible. Only the active tab mounts the
                window-level listeners. */}
            {active && <AssetDropOverlay
              onTexture={(f) => void onTexture(f)}
              onMask={(f) => void onMask(f)} />}
            {!previewReady && !exporting && !assetsFailed && !renderError && (
              <div className="pointer-events-none absolute inset-0 grid place-items-center">
                <div className="flex flex-col items-center gap-2 text-muted-foreground">
                  <span className="size-6 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                  <span className="text-xs">{t("rendering label…")}</span>
                </div>
              </div>
            )}
          </div>
          {/* Preview toolbar, in every view. It makes the same room for the
              inspector sheet as the pane above. On a phone it wraps onto a
              second row instead of scrolling sideways, its fixed height
              becoming a minimum to fit it, mouse or finger; on a touch screen it
              also grows to fit its 44px controls. */}
          <div className={cn("flex h-8 shrink-0 items-center overflow-x-auto border-t border-border bg-sidebar px-2 touch:h-auto",
            phone && "h-auto min-h-8 flex-wrap", "transition-[margin] duration-200",
            active && inspected && phone && !narrow && "mr-[300px]")}>
            {/* The "%" sits inside the border so the readout is one control;
                clicking it focuses the input. */}
            <label className={`flex shrink-0 items-center px-1 py-0.5 focus-within:text-foreground focus-within:ring-2 focus-within:ring-ring ${STATUS_CONTROL}`}>
            <input
              ref={zoomField}
              value={zoomDraft ?? String(shownZoomPct)}
              onChange={(e) => setZoomDraft(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => applyTypedZoom()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                else if (e.key === "Escape") {
                  e.preventDefault();
                  // Blur commits the draft, so clear it before that handler runs.
                  flushSync(() => setZoomDraft(null));
                  e.currentTarget.blur();
                }
              }}
              title={t("Type a zoom percentage. 100 fits the view.")}
              aria-label={t("Zoom percentage")}
              className="w-8 bg-transparent text-right tabular-nums outline-none touch:w-10 touch:text-tap" />
            %
            </label>
            <span className="mx-2 h-3.5 w-px shrink-0 bg-border" />
            {/* Pick a view directly; keys 1–4 do the same. Mid-split (Compare)
                none is pressed and the group is described by the Compare
                note. Each label starts with its visible text. */}
            <div role="group" aria-label={t("View mode")} aria-keyshortcuts="1 2 3 4"
              aria-describedby={view === "compare" ? compareId : undefined}
              className="flex shrink-0 overflow-hidden rounded border border-border">
              {VIEWS.map((v) => {
                const warm = twoD && (v.state === "rendered" || v.state === "can")
                  ? () => prepareView(v.state === "rendered" ? "flat" : canSceneMode) : undefined;
                const command = byId(v.id);
                return (
                  <button key={v.id} type="button" aria-pressed={view === v.state}
                    title={t("{{name}} view ({{shortcut}})", { name: command.label, shortcut: command.key })}
                    onPointerEnter={warm} onFocus={warm}
                    onPointerLeave={warm && cancelPreparation} onBlur={warm && cancelPreparation}
                    onClick={() => command.run()}
                    className={segmentClass(view === v.state)}>
                    {command.label}
                  </button>
                );
              })}
            </div>
            {view === "compare" && <span id={compareId} className="ml-2 shrink-0 text-xs text-muted-foreground">{t("Compare")}</span>}
            {proofProfile && view !== "mask" && <>
              <button type="button" aria-pressed={proof.enabled} aria-busy={proof.pending}
                title={t("Preview print colors with {{profile}}", { profile: proofProfile.name })}
                onClick={proof.toggle}
                className={`ml-2 flex shrink-0 items-center gap-1.5 rounded border border-border ${segmentClass(proof.enabled)}`}>
                {proof.pending && <span aria-hidden="true" className="size-3 animate-spin rounded-full border border-current border-r-transparent" />}
                {t("Proof colors")}
              </button>
            </>}
            {viewMode === "can" && (
              <div role="group" aria-label={t("Cans shown")}
                className="ml-2 flex shrink-0 overflow-hidden rounded border border-border">
                {([1, 4] as const).map((n) => (
                  <button key={n} type="button" aria-pressed={cans === n}
                    title={n === 1 ? t("One can") : t("Four-pack")}
                    aria-label={n === 1 ? t("One can") : t("Four-pack")}
                    onClick={() => setCans(n)}
                    className={segmentClass(cans === n)}>
                    {n === 1 ? <Can className="size-4" /> : <FourPack className="size-4" />}
                  </button>
                ))}
              </div>
            )}
            {viewMode === "can" && (
              <label title={t("Turn the lights around the can")}
                className="ml-2 flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                {t("Lighting")}
                <input type="range" aria-label={t("Lighting")} min={-180} max={180} step={5}
                  value={lightDeg} onChange={(e) => setLightDeg(Number(e.target.value))}
                  className="w-24 accent-primary touch:min-h-tap" />
                <span className="w-10 tabular-nums">{lightDeg}°</span>
              </label>
            )}
            {viewMode === "rendered" && (
              <label title={t("Bend the label like it's on a can: 0% flat, 100% the can's curve")}
                className="ml-2 flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                {t("Curve")}
                <input type="range" aria-label={t("Curve")} min={0} max={100} step={1}
                  value={curvePct} onChange={(e) => setCurvePct(Number(e.target.value))}
                  className="w-24 accent-primary touch:min-h-tap" />
                <span className="w-8 tabular-nums">{curvePct}%</span>
              </label>
            )}
          </div>
        </section>
        {/* One selection-driven Sheet: floating on desktop, docked on phones. Open
            while a layer is selected, closed (Esc, the inspector's close button
            or a click on the empty pasteboard) by clearing it. Non-modal and
            overlay-free so the preview and the Layers list stay clickable
            while inspecting. active gate: the
            sheet portals to document.body, escaping the shell's display:none. */}
        <Sheet open={active && !!inspected && !settingsOpen} modal={false}
          // Only a deliberate close clears the selection — the sheet has no
          // backdrop, so every click in the list or on the canvas reports as
          // "outside-press", and honouring it wiped ⇧/⌘ selections.
          // Escape is deliberate only when nothing else claimed it: Base UI
          // listens on the document and ignores defaultPrevented, so Escape
          // that cancels a field's draft/suggestions or a canvas drag, or
          // finishes an on-canvas text edit, would otherwise also close this
          // and deselect.
          onOpenChange={(open, details) => {
            if (open) return;
            if (details.reason === "escape-key") {
              if (details.event.defaultPrevented || isTypingTarget(details.event.target)) details.cancel();
              else clearSelection();
            } else if (details.reason === "close-press") clearSelection();
          }}>
          <SheetContent side={phone ? (narrow ? "bottom" : "right") : "floating"}
            showOverlay={false} showCloseButton={false} inert={covered || inspectorHidden}
            // Opening follows a selection, so focus stays where the user
            // selected: Base UI's default would land in the rename box and
            // turn Backspace/arrows into text edits instead of delete/nudge.
            initialFocus={false}
            finalFocus={(closeType) => closeType === "keyboard"}
            // The dialog's name is the layer's, from LayerInspector's name box (#616).
            aria-labelledby={inspected ? `${inspected.layer.id}-name` : undefined}
            className={cn("gap-0 p-0", phone
              ? "z-30 overflow-y-auto border-l-0! bg-sidebar data-[side=right]:w-[300px] data-[side=right]:sm:max-w-none data-[side=bottom]:h-(--bottom-sheet-height)"
              : "group/inspector pointer-events-none w-max max-w-screen max-h-dvh bg-transparent shadow-none transition-opacity duration-100 motion-reduce:transition-none",
              inspectorHidden && "invisible")}>
            {inspected && (
              <LayerInspector key={inspected.layer.id} layer={inspected.layer} error={errors[inspected.layer.id]}
                anchor={phone ? undefined : {
                  pane: previewPane, page: inspectorPage, liveView, surface, box: inspectorBox, layerId: inspected.layer.id,
                }}
                section={inspectorSection} onSection={setInspectorSection}
                unit={unit}
                more={{ typography: moreTypography, position: morePosition }}
                onMore={(section) => (section === "typography" ? setMoreTypography : setMorePosition)((open) => !open)}
                layerNames={rows.map((r) => ({ id: r.layer.id, name: r.layer.name }))}
                overridden={overridden}
                onChange={(p) => patchShared(inspected.layer, p)}
                onFormat={(key, mode) => patchMany(formatPatch(inspected.layer, peersOf(inspected.layer.id), key, mode))}
                onReset={resetOverride}
                onPickGuide={() => {
                  if (!twoD) show2d("art");
                  anchors.start();
                }}
                onResetGuide={anchors.resetSelected}
                onMatchGuide={anchors.matchSelected}
                onDetachGuide={anchors.detachSelected}
                onUnbind={() => onUnbind(inspected.layer.id)}
                onBind={(to, side) => {
                  const box = rowBoxes()?.get(inspected.layer.id);
                  if (box) patch(inspected.layer.id, bindingPatch(inspected.layer, to, side, box));
                }}
                onEditText={rowDraws(inspected) && inspected.layer.kind === "text"
                  && (!inspected.layer.input || (inspected.layer.input === "number" && !inspected.layer.choices?.length))
                  ? () => !!previewPane.current && !!previewRef.current?.editText(
                    inspected.layer.id, previewPane.current.getBoundingClientRect())
                  : undefined}
                content={contentFor(inspected.layer)}
                pastDie={pastDie.has(inspected.layer.id)}
                rasterArt={isRaster(inspected.layer)}
                fontFamily={family}
                others={peersOf(inspected.layer.id)}
                offVariant={inspected.variant && !inspected.variant.enabled ? inspected.variant.name : undefined}
                onRemove={() => onRemoveLayer(inspected.layer.id)}
                onDuplicateMask={() => duplicateLayer(inspected.layer.id)}
                showCloseButton />
            )}
          </SheetContent>
        </Sheet>
        {active && <CommandMenu actions={commands} checked={checked} />}
      </div>
      </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}, makeHiddenPropsEqual<DocumentEditorProps>("render"));
