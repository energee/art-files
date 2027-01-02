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
// Label editing routes content and overrides to the label. Edit Master
// uses the same history and recovery, but shows only template defaults
// and writes directly to the shared draft. Save Master reviews publication.
//
// TabsShell mounts one DocumentEditor per workspace tab and hides the
// inactive ones, so anything here that registers window/document-level
// listeners or renders a singleton surface (the native menu) MUST honor the
// `active` prop — and per-document renders are dropped while inactive
// (canvasRender below; useRenderSource for the decoded source). The editor
// reports its DocumentMeta upward through onMeta; the shell owns tabs,
// file-open routing, render settings, and the updater.
import { Button } from "@/components/ui/button";
import { Redo2, Undo2 } from "lucide-react";
import { DialogLoadFailed, DialogLoading, loadFailedMessage } from "@/components/LazyDialog";
import { SettingsNav } from "@/components/SettingsNav";
import { Suspense, lazy, memo, type ComponentPropsWithRef, useEffect, useId, useMemo, useRef, useState } from "react";
import { t as translate, useCachedT } from "@/i18n";
import { commitFieldDraft, dialogOpen, isTypingTarget, shortcutLabel } from "@/keys";
import { useEditorShortcuts } from "@/useEditorShortcuts";
import { useMenuPresentation } from "@/useMenuPresentation";
import { printCommands } from "@/printCommands";
import { useTheme } from "@/theme";
import { useDocumentEdits } from "@/useDocumentEdits";
import { useDocumentArtwork } from "@/useDocumentArtwork";
import { useDocumentOpening } from "@/useDocumentOpening";
import { useLabelPersistence } from "@/useLabelPersistence";
import { useMasterImpact } from "@/masterImpact";

import { useMasterSave } from "@/useMasterSave";
import { useMasterSwitch } from "@/useMasterSwitch";
import { useMasterSession } from "@/useMasterSession";
import type { AddLayerKind, Layer } from "@/model/layers";
import { bindingOf, PAGE_ART_ID, uppercaseOf } from "@/model/layers";
import { applyDiff, exportBase as exportBaseOf, titleOf, withStoredValue } from "@/model/resolveLayers";
import type { DeepPartial } from "@/model/merge";
import { formatPatch, isPage, sharedPatch, type Peer } from "@/model/multiEdit";
import {
  addLabelLayer, addLayer, addVariant, bindingPatch, unbindPatch, clearLabelOverride, isLabelOnly,
  masterDiff, removeVariantIn, renameVariant, showVersion, moveLayersIn, duplicateLayerIn,
  overrideBadges, removeLayerIn, setContentIn, learnValueIn, referencedFontIds,
} from "@/model/edit";
import { layerRows, rowDraws, withPageArt } from "@/model/rows";
import { guideLines } from "@/model/convert";
import { formatLink, parseLink } from "@/model/format";

import { layerBoxes, outsideGuides } from "@/planLayers";
import { hitBoxesFromLayout, selectionBounds } from "@/hittestLayers";
import { useLayerGestures } from "@/useLayerGestures";
import { makeHiddenPropsEqual, type TabMeta } from "@/tabs";
import type { RecoveredMaster } from "@/recovery";
import type { FileVersion } from "@/fileVersions";
import type { CustomFile, LoadedRaster } from "@/assets/io";
import { useExport } from "@/useExport";
import type { BatchDocumentHandle } from "@/batchExport";
import { useArtworkApproval } from "@/components/ArtworkApproval";
import { usePrintPreflight } from "@/components/PrintPreflight";
import { useViewPrefs } from "@/useViewPrefs";
import { useGuideAnchors } from "@/useGuideAnchors";
import { useLayerClipboard } from "@/useLayerClipboard";
import { pasteLayers } from "@/model/clipboard";
import { useZoomPan, ZOOM_FACTOR } from "@/useZoomPan";
import { EditSurface } from "@/surface";
import { useRenderSource } from "@/useRenderSource";
import { useSoftProof } from "@/useSoftProof";
import { useSettledQr } from "@/useSettledQr";
import { usePreviewToastAnchor } from "@/toastAnchor";
import { overlayTitlebar } from "@/titlebar";
import { useOwnedToast } from "@/useOwnedToast";
import { useAdaptivePreviewPreparation } from "@/useAdaptivePreviewPreparation";
import { useOpeningFrame } from "@/useOpeningFrame";
import { startPreviewAssets } from "@/three/previewAssets";
// setBleed is aliased so the call site reads as what it writes: the
// document's actual geometry (layout.ts), not a view option.
import {
  BLEED_SHIFT, setBleed as setLayoutBleed, setOutputDpi,
} from "@/layout";
import { StatusBar, viewState, type ViewMode } from "@/components/StatusBar";
import { LayerList } from "@/components/LayerList";
import { createLayerHover } from "@/components/layerHover";
import { useStableCallback } from "@/useStableCallback";
import { LayerInspector, type InspectorSection } from "@/components/LayerInspector";
import { alignmentLayers, selectionAlignment } from "@/model/selectionAlignment";
import { resetInspectorProperty, type InspectorResetSource } from "@/components/inspectorProperties";
import { ChoiceBox, TextEditor, tabOutKey } from "@/components/TextEditor";
import { FileDrop } from "@/components/FileDrop";
import { ArtworkImportFeedback } from "@/components/ArtworkImportFeedback";
import { MasterPicker } from "@/components/MasterPicker";
import { AssetDropOverlay } from "@/components/AssetDropOverlay";
import { setCmykPdf, type RenderSettings } from "@/settings";
import {
  EMPTY_SELECTION, gestureIds, resolveSelect, type Selection, type SelectMods,
} from "@/selection";
import { CommandMenu, type Command } from "@/components/CommandMenu";
import { AppMenu } from "@/components/AppMenu";
import { EditHistory } from "@/components/EditHistory";
import { openGuide } from "@/guide";
import { PreviewCompare, type PreviewCompareHandle } from "@/components/PreviewCompare";
import { Rulers } from "@/components/Rulers";
import type { CanViewHandle } from "@/components/CanView";
import { DEFAULT_MARGIN_PT, layoutGuides, RULER_SIZE } from "@/rulers";
import {
  Sidebar, SidebarContent, SidebarInset, SidebarProvider, SidebarTrigger,
} from "@/components/ui/sidebar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QrDestination } from "@/components/QrDestination";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn, errMsg } from "@/lib/utils";
import { notify } from "@/notify";
import { COARSE, useMedia, usePhoneLayout } from "@/usePhoneLayout";
import { importedFamilies, importedFontBundle, loadLabelFaces } from "@/fonts";
import { fontFamilyOf, usedFontFamilies, type FontFamilyId } from "@/fontCatalog";
import { strokeSpec, type PlanAssets } from "@/plan";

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

// Settings load on first open, not with the editor (#410). The ⌘K palette
// and master dialogs follow the same pattern in their own modules. Like
// CanView, a chunk that fails to load says so where the surface would have
// opened instead of unmounting the editor and its unsaved edits; while one
// loads, DialogLoading keeps the keys off the tab (LazyDialog.tsx).
const RenderSettingsFields = lazy<typeof import("@/components/RenderSettings").RenderSettings>(() => import("@/components/RenderSettings").then(
  (m) => ({ default: m.RenderSettings }),
  (err: unknown) => ({
    default: () => <p className="text-xs text-destructive-text">{loadFailedMessage(translate("Settings"), err)}</p>,
  })));

const MasterDesigner = lazy<typeof import("@/components/MasterDesigner").MasterDesigner>(() => import("@/components/MasterDesigner").then(
  (m) => ({ default: m.MasterDesigner }),
  (err: unknown) => ({
    default: ({ onClose }: { onClose: () => void }) =>
      <DialogLoadFailed title={translate("Master design")} what={translate("Master design")} err={err}
        open onOpenChange={(open) => { if (!open) onClose(); }} />,
  })));

/** Master-save warnings and the Switched notice belong to this tab; the
 *  opening coordinator owns label-open and recovery warnings. */
const TAB_TOASTS = ["image-warning", "switched"] as const;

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
    if (!field || field.closest("[hidden], [inert], [data-base-ui-inert]")) {
      if (framesLeft-- > 0) requestAnimationFrame(focusWhenMounted);
      return;
    }
    const held = document.activeElement;
    if (held instanceof HTMLElement && held.closest("[data-sonner-toaster]")) held.blur();
    // Browse is the image layer's field. Navigation must not open a file dialog.
    if (field instanceof HTMLButtonElement && !field.hasAttribute("data-file-drop-browse")) field.click();
    else field.focus();
  };
  requestAnimationFrame(focusWhenMounted);
}

/** Focus once when the lazy settings fields mount, not on each settings edit. */
function focusSettings(el: HTMLDivElement | null): void {
  el?.querySelector<HTMLElement>("button, input, [tabindex]")?.focus();
}

// The inert sheet keeps its local section and input state through gestures,
// but only needs the final geometry when it becomes visible again.
const InspectorContent = memo(({ children }: { hidden: boolean; children: React.ReactNode }) => children,
  (before, after) => before.hidden && after.hidden);

/** A file the shell wants this editor to open. seq is monotonic — a new
 *  value triggers the open, so a re-render can never re-open. Exactly one
 *  of path (Tauri), handle (FS-Access picker), or file (hidden-input
 *  fallback, a window-dropped .label, or a crash-recovery snapshot — no
 *  save identity) is set. `recovered` is that snapshot's recovery.ts key:
 *  the opened tab stays unsaved, and takes the snapshot over from the key.
 *  `recoveredPath` is the file that tab was bound to (desktop): Save binds
 *  back to it when the shell found that safe (recovery.ts canRebind), and
 *  otherwise a note names it while Save asks where. Its `version` is the
 *  saved content baseline, carried into the rebound tab's snapshots.
 *  `available` rechecks the shell's latest path claims before reconnecting.
 *  `recoveredMaster` is the snapshot's unsaved master, opened in place of the
 *  one on disk. */
export type FileToOpen = {
  seq: number;
  portable?: boolean;
  path?: string;
  handle?: FileSystemFileHandle;
  file?: File;
  recovered?: string;
  recoveredPath?: { path: string; rebind: boolean; version?: FileVersion; available?: () => boolean };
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
   *  open, so the shell can remove a still-pristine provisional tab. */
  onOpenSettled: (seq: number) => void;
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
  onOpenPackage?: () => void;
  onBatchExport?: () => void;
  batchSlot?: { current: BatchDocumentHandle | null };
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
  onOpenProject, onOpenPackage, onBatchExport, batchSlot, onNewTab, onCloseTab, onCheckForUpdates,
  updateInstalled, tabStripHost, updateStatusHost,
  recoveryKey,
}: DocumentEditorProps) {
  const t = useCachedT();
  const toastBase = useId();
  const toastId = (source: string) => `${toastBase}:${source}`;
  const edits = useDocumentEdits(() => exportStale(), toastId("edit-refused"));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [design, setDesign] = useState<{ layer?: string; version: string | null } | null>(null);
  const {
    doc, docRef, canUndo, canRedo,
    dirty, setDirty, edited, mutating,
    edit, editMaster, editLabel, patch, patchMany, setContent,
  } = edits;
  const { master, label } = doc;

  const session = useMasterSession(docRef);
  const { pristineMaster, masterFilePath, savedTick } = session;
  // THE WORKING VERSION: the variant the canvas is drawing, which is also the
  // one a promotion lands in (docs/plans/label-first-editing.md, Task 12).
  // It is READ OFF THE LABEL rather than held beside it: the master Select
  // names one version and switching moves `enabledVariants` (showVersion), so
  // the label already records the answer — and undo restores the version along
  // with the variant that created it. Last enabled wins, the same rule
  // resolveLayers and the row badges use.
  const version = label.enabledVariants.at(-1) ?? null;
  // Keep the full diff off the drag path. Filled values and overrides can
  // both be promoted, but neither makes the master itself unsaved.
  const templateMoved = useMemo(
    () => masterDiff(pristineMaster.current, master),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- savedTick re-reads the ref
    [master, savedTick]);

  // Which layers the inspector shows — Figma's model: an ordered selection
  // plus an anchor a shift-range extends from, driven by the Layers list or
  // PreviewCompare's click-to-select (selection.ts).
  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const clearSelection = () => setSelection(EMPTY_SELECTION);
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
  const artwork = useDocumentArtwork({ active, edits, session, clearSelection });
  const {
    texture, mask, customImages, liveImages, savedAssetsRef, alive,
    installArtwork, adoptMasterAssets, undo, redo, jump, cancelAdopt,
    labelAssets, onTexture, onMask, onLayerImage, clearTexture, clearMask, clearLayerImage, importFeedback,
  } = artwork;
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
  // The layer being edited in place on the preview, if any.
  const [editSession, setEditSession] = useState<string | null>(null);
  const editingLayer = editSession ? rowById.get(editSession)?.layer : undefined;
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
  // A warning about this editor's own content (the label or master it opened,
  // the master it saved) goes with the tab, and so does the Switched notice, as
  // its Undo would act on a closed editor. Load and save failures stay up: no
  // other part of the editor reports them.
  useEffect(() => () => {
    for (const source of TAB_TOASTS) notify.dismiss(`${toastBase}:${source}`);
  }, [toastBase]);
  const reportLoadError = (text: string) => { notify.error(text, { id: toastId("load-error") }); };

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
    moreTypography, setMoreTypography, morePosition, setMorePosition, singleKeyShortcuts,
  } = useViewPrefs(active);
  const [theme, setTheme] = useTheme();
  // Rulers locks the master's margin inset behind an unlock.
  const marginPt = master.guides.top ?? DEFAULT_MARGIN_PT;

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
    if (edit((d) => ids.reduce((next, key) => removeLayerIn(next, key, boxes), d), false))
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

  /** Activate a new variant and return its id for inline naming. */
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
  const resetOverride = (path: string, source: InspectorResetSource, variantId?: string) => {
    if (!inspected) return;
    const id = inspected.layer.id;
    edit((d) => resetInspectorProperty(d, id, path, source, variantId), false);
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

  // Delayed field focus and rename must never move to another editor.
  const activeRef = useRef(active);
  activeRef.current = active;

  // Position hides the content field, but an explicit edit must still reach it.
  function editContent(id: string) {
    if (!phone && inspectorSection === "position") setInspectorSection(null);
    focusContentField(id, () => activeRef.current);
  }

  // Invalid filled values (such as a bad UPC) block exports. An export command
  // on a blocked label builds nothing and shows the "Can't export yet" toast
  // (guardExport), whose Show layer selects the first of them and focuses its
  // value field; the Layers list marks each with a dot.
  const errorList = Object.entries(errors).map(([id, e]) => `${rowById.get(id)?.layer.name ?? id}: ${e}`);
  const blocked = errorList.length > 0;
  const selectInvalidLayer = (id = Object.keys(errors)[0]) => {
    if (!id) return;
    // On phones the Layers drawer makes the inspector inert.
    setSidebarOpen(!phone);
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
      action: { label: t("Show layer"), onClick: () => selectInvalidRef.current(layerId) },
    });
  }
  const guardExport = (run: () => void) => () => {
    if (blocked) showExportBlock(blockedWhy);
    else run();
  };
  const invalidLayers = useMemo(() => new Map(Object.entries(errors)), [errors]);


  /** The planner's asset descriptors: every image's intrinsic aspect (an
   *  SVG source's ink too, so it plans as paths), plus the page art under
   *  PAGE_ART_ID while the slots hold it. */
  const rasterDescriptor = ({ aspect, pixels }: LoadedRaster | CustomFile) =>
    pixels ? { aspect, art: { kind: "raster" as const, ...pixels } } : { aspect };
  const planAssetsOf = (): PlanAssets => ({
    guides,
    custom: {
      ...Object.fromEntries(Object.entries(liveImages).map(([id, c]) => [
        id,
        c.image.kind === "svg" ? { aspect: c.aspect, art: { kind: "svg" as const, svg: c.image.svg } } : rasterDescriptor(c),
      ])),
      ...(texture ? { [PAGE_ART_ID.background]: rasterDescriptor(texture) } : {}),
      ...(mask ? { [PAGE_ART_ID.mask]: rasterDescriptor(mask) } : {}),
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
  const approval = useArtworkApproval({
    active, approval: label.approval, editLabel, render, exportBase, title: contentTitle, drawLayers,
    family, liveImages, texture, mask, guides, planAssets: planAssetsOf,
  });
  const preflight = usePrintPreflight(active, selectInvalidLayer, errors, approval.open, {
    // Invalidate the same frozen print inputs as approval and proof comparison.
    layers: drawLayers, revision: approval.warning,
    apply: (layer, correction) => { patch(layer.id, correction, false); selectInvalidLayer(layer.id); },
  });
  // The PDF/PSD/AI exports and the export-in-flight state (useExport.ts). Its
  // exportStale runs from markDirty and edit above, which only fire from
  // handlers, after this render has declared it.
  const outputs = useExport({
    drawLayers, family, liveImages, planAssets: planAssetsOf, pageArt, title: contentTitle, exportBase,
    inspect: preflight.inspect,
    getApprovalWarning: label.approval ? approval.warning : undefined,
    getValidationErrors: () => loadingFile ? [loadingFile] : errorList,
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
  const { exporting, checking, checkPrint, exportStale, forgetExportPaths, exportPackage, createBatchJob } = outputs;
  if (batchSlot) batchSlot.current = { createBatchJob };

  const project = useLabelPersistence({
    docRef, savedAssetsRef, liveImages, masterFilePath, pristineMaster, templateMoved, exportBase,
    forgetExportPaths, setDirty, saveErrorId: toastId("save-error"), recoveryKey,
    dirty, edited, contentTitle, onMeta, fileHandleSlot, onPacked: artwork.onPacked,
  });
  const { filePath, fileStem, saveProject, title } = project;

  const hasKnownLabels = useMasterImpact({ title, filePath, label, saved: !!fileStem, getAssets: labelAssets });
  const {
    library, refreshLibrary, resolveLibraryMaster, offerSwitch,
    openMasterPicker, openLibrary, closeMasterPicker, choosing, tryParseMaster,
    dialogs: masterDialogs, input: masterInput,
  } = useMasterSwitch({
    session, edits, active, coarse, fileStem, templateMoved, savedAssetsRef, liveImages, labelAssets,
    alive, installArtwork, cancelAdopt, adoptMasterAssets,
    clearSelection, undo, switchedId: toastId("switched"), reportLoadError,
  });
  const { canSaveMaster, requestMasterSave, review: masterReview, cancelReview, saveBeforeClose } = useMasterSave({
    session, edits, artwork: savedAssetsRef.current, version, templateMoved, active, unit,
    hasKnownLabels, offerSwitch, refreshLibrary, reportLoadError, imageWarningId: toastId("image-warning"),
  });

  const { bootReady, readingFile, missingMaster, dialog: openDialog } = useDocumentOpening({
    active, fileToOpen, onOpenSettled, recoveryKey, edits, session, artwork, project,
    refreshLibrary, closeMasterPicker: () => { closeMasterPicker(); setDesign(null); }, cancelReview, tryParseMaster,
    clearSelection, forgetExportPaths, reportLoadError, toastId,
  });

  // Save, proof, batch and close must all see the committed inputs, never
  // a blank startup tab or just the faster half of an artwork/mask pair.
  const loadingFile = readingFile || artwork.importing ? t("Loading file… Wait before saving or exporting.") : null;
  const exportBusy = !!loadingFile || checking || exporting !== null || approval.saving;
  saveSlot.current = loadingFile ? null : saveProject;
  if (masterSaveSlot) masterSaveSlot.current = loadingFile ? null : saveBeforeClose;

  // The render source for BOTH views, assembled off the asset inputs alone
  // (useRenderSource.ts): what the preview draws with, and the font metrics
  // and plan assets the hit boxes and the die check measure with.
  // Native text strokes use miter joins. Keep outlined text on the round-join
  // canvas, just as Mask and Compare keep their own plate colors while editing.
  const domInk = twoD && split === 0 && editingLayer?.kind === "text" && !strokeSpec(editingLayer.style);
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
    && !missingMaster && !masterReview && !choosing && !design;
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

  /** Hold each QR at its last settled value while typing into a linked field. */
  const settledLayers = useSettledQr(drawLayers);
  // Include disabled layers when measuring a binding or releasing an anchor.
  const rowBoxes = () => canvasAssets
    ? layerBoxes(rows.map((r) => r.layer), canvasAssets.m, canvasAssets.planAssets)
    : undefined;
  const clipboard = useLayerClipboard({
    active: active && !settingsOpen, editing: !!editSession, rows, rowById, selected, family,
    rowBoxes, waitForBoxes, images: customImages, toastId: toastId("clipboard"),
    sameDocument: artwork.currentDocument,
    remove: () => onRemoveLayer(selected[selected.length - 1]),
    commit: (clip, images) => {
      const pasted = pasteLayers(doc, clip);
      if (!edit(d => d === doc ? pasted.doc : pasteLayers(d, clip, pasted.ids).doc, false)) return;
      // Mint previews only after validation, and keep them in the same undo
      // asset store as artwork dropped through the inspector.
      artwork.addImages(images);
      setSelection({ ids: pasted.ids, anchor: pasted.ids[pasted.ids.length - 1] });
    },
  });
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
  const { onDrag, onResize, cancelGesture, snapGuidePoint, nudge } = useLayerGestures({
    layers: drawLayers, selected, boxes: drawBoxes, guides, anchors, edits, undo: mutating(undo),
  });

  /** The inspector's Unbind: the bound layer's current resolved top, written
   *  as its numeric `y` — only the planner knows where the layer above ends. */
  const onUnbind = (id: string) => {
    const box = rowBoxes()?.get(id);
    const layer = rowById.get(id)?.layer;
    if (box && layer) patch(id, unbindPatch(layer, box));
  };

  // The on-label toolbar or suggestions take the floating inspector's place.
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
  const alignmentMembers = useMemo(() => drawBoxes ? alignmentLayers(drawLayers, drawBoxes, selected) : [],
    [drawLayers, drawBoxes, selected]);
  /** File → Save Master… and the picker's button: the review writes into the
   *  version the picker names, and both say which. */
  const saveLabel = version === null ? t("Save Master…") : t("Save Variant…");
  // The palette, menu and shortcuts share one table. Modified shortcuts
  // also fire in text fields; leave their editing keys (A/C/V/X/Z) alone.
  const commands: Command[] = [
    { id: "tab-new", label: t("New Tab"), key: "n", mods: "⌘", run: onNewTab },
    { id: "tab-close", label: t("Close Tab"), key: "w", mods: "⌘", run: onCloseTab },
    { id: "project-open", label: t("Open Label…"), key: "o", mods: "⌘", run: onOpenProject },
    { id: "project-import", label: t("Open portable project…"), disabled: !onOpenPackage, run: () => onOpenPackage?.() },
    { id: "artwork-approval", label: t("Artwork approval…"), disabled: exportBusy, run: approval.open },
    { id: "project-save", label: t("Save Label"), key: "s", mods: "⌘",
      disabled: !!loadingFile || !dirty, run: () => void saveProject() },
    { id: "project-save-as", label: t("Save Label As…"), key: "s", mods: "⇧⌘",
      disabled: !!loadingFile, run: () => void saveProject(true) },
    { id: "master-open", label: t("Open Master…"), run: () => void openMasterPicker() },
    { id: "master-edit", label: t("Edit Master…"), disabled: !!loadingFile || !bootReady, run: () => {
      setDesign({ layer: inspected?.layer.id, version });
      clearSelection();
      if (phone) closeLayers();
    } },
    { id: "master-library", label: t("Master Library…"), run: openLibrary },
    // Names the version it writes into, like the picker's button (saveLabel).
    { id: "master-save", label: saveLabel, disabled: !!loadingFile || !canSaveMaster,
      run: () => requestMasterSave(false) },
    { id: "master-save-as", label: t("Save Master As…"), disabled: !!loadingFile, run: () => requestMasterSave(true) },
    { id: "print-preflight", label: t("Print Preflight…"), disabled: exportBusy, run: () => void checkPrint() },
    ...printCommands(t, outputs, filePath, render.twoFilePdfExport, exportBusy, guardExport),
    { id: "export-batch", label: t("Batch export…"), disabled: !onBatchExport, run: () => onBatchExport?.() },
    { id: "export-package", label: t("Export portable project…"),
      disabled: exportBusy, run: () => void exportPackage({
        master, label, masterAssets: session.pristineAssets.current,
        labelAssets: { ...labelAssets(), fonts: importedFontBundle(referencedFontIds(master, label)) },
      }, { labelPath: filePath }) },
    { id: "pdf-cmyk", label: t("Use CMYK for PDFs"),
      run: () => onRenderChange({ ...render, cmykPdf: !render.cmykPdf }) },
    { id: "undo", label: t("Undo"), shortcut: "⌘Z", disabled: !canUndo, run: mutating(undo) },
    { id: "redo", label: t("Redo"), shortcut: "⇧⌘Z", disabled: !canRedo, run: mutating(redo) },
    { id: "edit-history", label: t("Edit history…"), run: () => { commitFieldDraft(); setHistoryOpen(true); } },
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
    // Only show the shortcuts. Native Edit roles and the browser dispatch
    // clipboard events, so fields retain their own copy, cut and paste.
    { id: "layer-copy", label: t("Copy Layers"), shortcut: "⌘C",
      disabled: !clipboard.canCopy, run: () => void clipboard.copy() },
    { id: "layer-paste", label: t("Paste Layers"), shortcut: "⌘V",
      disabled: settingsOpen || !!editSession, run: () => void clipboard.paste() },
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
    { id: "view-label", label: t("Label"), key: singleKeyShortcuts ? "1" : undefined, run: () => show2d("art") },
    { id: "view-mask", label: t("Mask"), key: singleKeyShortcuts ? "2" : undefined, run: () => show2d("mask") },
    { id: "view-rendered", label: t("Rendered"), key: singleKeyShortcuts ? "3" : undefined, run: () => setViewMode("rendered") },
    { id: "view-can", label: t("Can"), key: singleKeyShortcuts ? "4" : undefined, run: () => setViewMode("can") },
    { id: "view-one-can", label: t("One Can"), disabled: viewMode !== "can", run: () => setCans(1) },
    { id: "view-four-pack", label: t("Four-Pack"), disabled: viewMode !== "can", run: () => setCans(4) },
    // ⌘B is display-only: SidebarProvider's own listener handles the key.
    { id: "layers", label: t("Layers"), shortcut: "⌘B", run: () => setSidebarOpen((open) => !open) },
    { id: "rulers", label: t("Rulers"), key: singleKeyShortcuts ? "r" : undefined,
      disabled: !twoD, run: () => setShowRulers((shown) => !shown) },
    { id: "guides", label: t("Guides"), key: singleKeyShortcuts ? "g" : undefined,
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
  const index: Record<string, Command> = {};
  for (const command of commands) index[command.id] = command;
  const byId = (id: string): Command => {
    const c = index[id];
    if (!c) throw new Error(`Unknown command: ${id}`);
    return c;
  };
  const commandsRef = useRef(commands);
  const menu = useMenuPresentation(commands, checked, commandsRef);
  const runAfterDraft = useEditorShortcuts({
    active, commands: commandsRef, editing: !!editSession, nudge,
    editSelected(target) {
      if ((target !== document.body && target !== previewRef.current?.getPageElement())
        || selected.length !== 1 || !inspected || inspected.layer.kind === "image") return false;
      editContent(inspected.layer.id);
      return true;
    },
  });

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
        return <FileDrop key={`${id}:${artwork.feedbackVersion}`} browseId={id} label={t("Texture")} accept={{ "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"] }}
          fileName={texture?.name} previewUrl={texture?.previewUrl} pixels={texture?.pixels}
          importStatus={importFeedback.texture}
          onFile={(f) => void onTexture(f)} onClear={clearTexture} />;
      }
      if (layer.role === "mask") {
        return <FileDrop key={`${id}:${artwork.feedbackVersion}`} browseId={id} label={t("Metallic mask")} accept={{ "image/png": [".png"], "image/webp": [".webp"] }}
          fileName={mask?.name} previewUrl={mask?.previewUrl} pixels={mask?.pixels}
          importStatus={importFeedback.mask}
          onFile={(f) => void onMask(f)} onClear={clearMask} />;
      }
      const file = customImages[layer.asset];
      const printMask = layer.role === "printMask";
      return <FileDrop key={`${id}:${artwork.feedbackVersion}`} browseId={id} label={printMask ? t("Mask") : t("Image")} accept={{
        "image/svg+xml": [".svg"], "image/png": [".png"],
        ...(printMask ? { "image/webp": [".webp"] } : { "image/jpeg": [".jpg", ".jpeg"] }),
      }}
        fileName={file?.sourceName ?? file?.name} previewUrl={file?.previewUrl} pixels={file?.pixels}
        vector={file?.image.kind === "svg"} importStatus={importFeedback[`layer:${layer.id}`]}
        onFile={(f) => onLayerImage(layer, f)}
        // In history (the well names ⌘Z): returns no undo of its own. Its own
        // step (coalesce false), so ⌘Z right after a fast drop-then-X brings
        // the art back instead of undoing the drop too.
        onClear={() => clearLayerImage(layer)} />;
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
  // Reordering can change the shared master. Undoing that conflict must not
  // also discard a private label edit made in the same half-second.
  const listReorder = useStableCallback((id: string, delta: number) =>
    edit((d) => moveLayersIn(d, gestureIds(selected, id), id, delta), false));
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

  return (
    <TooltipProvider>
      {openDialog}
      {preflight.dialog}
      {approval.dialog(createBatchJob, loadingFile ?? blockedWhy)}
      {masterDialogs}
      {active && design && !masterReview && <Suspense fallback={<DialogLoading />}>
        <MasterDesigner edits={edits} assets={session.pristineAssets.current} initial={design}
          unit={unit} changed={templateMoved} onClose={() => setDesign(null)}
          onReview={(defaults) => { setDesign(null); requestMasterSave(false, defaults); }} />
      </Suspense>}
      {masterReview}
      {active && historyOpen && <EditHistory past={edits.past} doc={doc} future={edits.future}
        onJump={index => { if (index !== edits.past.length) mutating(() => jump(index))(); }}
        onClose={() => setHistoryOpen(false)} />}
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
              onMaster={offerSwitch} onNewVariant={onNewVariant}
              onRenameVersion={onRenameVersion} onRemoveVersion={onRemoveVersion}
              onOpenMaster={() => runAfterDraft("master-open")} onSaveMaster={() => runAfterDraft("master-save")}
              onEditMaster={() => runAfterDraft("master-edit")} canEdit={!byId("master-edit").disabled}
              onLibrary={() => runAfterDraft("master-library")}
              onSaveMasterAs={() => runAfterDraft("master-save-as")}
              canSave={!byId("master-save").disabled} canSaveAs={!byId("master-save-as").disabled}
              saveLabel={saveLabel} templateMoved={templateMoved}
              version={version} onVersion={switchVersion} />
            <LayerList rows={rows} selected={selected} hover={layerHover}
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
            <AppMenu {...menu} onNativeError={menuError}
              onCheckForUpdates={onCheckForUpdates} updateInstalled={!!updateInstalled} />
          </div>}
          {/* The blocked-export reason's announcement, mounted before the
              label is blocked so a screen reader hears it appear. The visible
              explanation is the toast an export attempt shows. */}
          <span role="status" data-export-blocked-status className="sr-only">
            {blocked ? t("Export blocked: {{reason}}", { reason: blockedWhy }) : ""}
          </span>
          {masterInput}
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
          {active && <div className="ml-auto flex items-center gap-2" inert={covered}>
            {!settingsOpen && !phone && (
              <Button className="hidden lg:inline-flex" variant="outline" size="sm"
                disabled={exportBusy} onClick={() => runAfterDraft("print-preflight")}>
                {byId("print-preflight").label}
              </Button>
            )}
            <div ref={updateStatusHost} className="flex shrink-0 items-center empty:hidden" />
          </div>}
        </header>
      {/* The slot under the menubar for the workspace tab strip and the
          updater's plain bar. The strip is hidden, not
          unmounted, while the Settings page is up: settings belong to the
          app, not to a tab. */}
      {active && <div className={settingsOpen ? "contents *:data-tab-strip:hidden" : "contents"} ref={tabStripHost} inert={covered} />}
      {active && !settingsOpen && !covered && loadingFile && (
        <div role="status" className="border-b bg-muted px-3 py-1 text-xs">{loadingFile}</div>
      )}
      {active && !settingsOpen && !covered && !loadingFile && label.approval && approval.status({
        dirty, exportBusy, onSave: () => runAfterDraft("project-save"), onReview: () => runAfterDraft("artwork-approval"),
      })}
      {active && !settingsOpen && session.update && (
        <div role="status" className="flex items-center gap-2 border-b bg-muted px-3 py-1 text-xs" inert={covered}>
          <span className="min-w-0 flex-1 truncate">{t("A newer version of “{{name}}” is available.", { name: session.update.master.name })}</span>
          <Button variant="outline" size="sm" onClick={() => {
            commitFieldDraft();
            const update = session.currentUpdate.current;
            if (update) offerSwitch(update, true);
          }}>{t("Review update")}</Button>
        </div>
      )}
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
            onPointerMoveCapture={onPanMove}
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
                {{ pdf: t("Building PDF…"), pdfs: t("Building PDFs…"), psd: t("Building PSD…"), psds: t("Building PSDs…"), ai: t("Building Illustrator (.ai)…"), package: t("Building portable project…") }[exporting]}
              </>}
            </span>
            {/* Drop a texture or mask anywhere in the window; the overlay
                draws over this pane only, so the sidebar and the inspector's
                drop wells stay visible. Only the active tab mounts the
                window-level listeners. */}
            {active && <AssetDropOverlay
              onTexture={(f) => void onTexture(f)}
              onMask={(f) => void onMask(f)} />}
            <div role="status" aria-atomic="true" data-artwork-imports
              className="pointer-events-none absolute left-7 right-2 top-7 flex flex-col items-start gap-2">
              {Object.entries(importFeedback).filter(([, state], index, entries) =>
                state.phase !== "ready" || index === entries.length - 1).map(([key, state]) => (
                <div key={key} className="max-w-full rounded-md border bg-background p-2 shadow-sm">
                  <div className="mb-1 flex items-center justify-between gap-2 text-xs font-medium">
                    {state.label}
                    {(state.phase === "ready" || state.phase === "error") &&
                      <Button type="button" size="xs" variant="ghost" className="pointer-events-auto shrink-0"
                        onClick={() => artwork.dismissImport(key)}>{t("Close")}</Button>}
                  </div>
                  <ArtworkImportFeedback state={state} />
                </div>
              ))}
            </div>
            {!previewReady && !exporting && !assetsFailed && !renderError && (
              <div className="pointer-events-none absolute inset-0 grid place-items-center">
                <div className="flex flex-col items-center gap-2 text-muted-foreground">
                  <span className="size-6 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                  <span className="text-xs">{t("rendering label…")}</span>
                </div>
              </div>
            )}
          </div>
          <StatusBar phone={phone} besideInspector={active && !!inspected && phone && !narrow}
            singleKeyShortcuts={singleKeyShortcuts}
            zoomField={zoomField} zoomDraft={zoomDraft} setZoomDraft={setZoomDraft}
            applyTypedZoom={applyTypedZoom} shownZoomPct={shownZoomPct}
            view={view} byId={byId} canSceneMode={canSceneMode}
            prepareView={prepareView} cancelPreparation={cancelPreparation}
            proofProfile={proofProfile} proof={proof} cans={cans} setCans={setCans}
            lightDeg={lightDeg} setLightDeg={setLightDeg} curvePct={curvePct} setCurvePct={setCurvePct} />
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
              <InspectorContent key={inspected.layer.id} hidden={inspectorHidden}>
              <LayerInspector layer={inspected.layer} error={errors[inspected.layer.id]}
                anchor={phone ? undefined : {
                  pane: previewPane, page: inspectorPage, liveView, surface, box: inspectorBox, layerId: inspected.layer.id,
                }}
                section={inspectorSection} onSection={setInspectorSection}
                unit={unit}
                more={{ typography: moreTypography, position: morePosition }}
                onMore={(section) => (section === "typography" ? setMoreTypography : setMorePosition)((open) => !open)}
                layerNames={rows.map((r) => ({ id: r.layer.id, name: r.layer.name }))}
                overridden={overridden}
                inspection={{ master, label }}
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
                alignment={{
                  count: alignmentMembers.length,
                  available: alignmentMembers.some(layer => !layer.locked),
                  onAlign: (alignment, target) => {
                    if (drawBoxes) patchMany(selectionAlignment(drawLayers, drawBoxes, selected, alignment, target), false);
                  },
                }}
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
              </InspectorContent>
            )}
          </SheetContent>
        </Sheet>
        {active && <CommandMenu {...menu} />}
      </div>
      </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}, makeHiddenPropsEqual<DocumentEditorProps>("render"));
