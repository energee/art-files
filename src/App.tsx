// App.tsx — one document's editor: the v3 document `{ master, label }`
// (model/layers.ts — a Master is its layers in draw order plus variants, a
// LabelFile the master reference, enabled variants and filled values) in an
// undo history, validation, and on-demand full-resolution exports, plus
// whole-project save/open (.label / .master — see model/files.ts). The
// texture/mask assets (full-res + preview-res pairs) and the per-id image
// store are useLabelArt.ts.
//
// Rendering is one pipeline for every surface: resolveLayers → the drawing
// layers (page art bound to the loaded texture/mask slots, see useLabelArt.ts)
// → planLayers' display list → drawPlate on the 2D preview and the 3D can,
// buildArtPdf / buildMaskPdf / buildPsd on export (useExport.ts). The asset
// file I/O (decoding drops and packed assets, the bytes a Save packs) is
// assets/io.ts; the .label Save/Save As binding is useProjectSave.ts; dragging,
// resizing and snapping layers on the label is useLayerGestures.ts.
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
import { Button } from "@/components/ui/button";
import { Redo2, Undo2 } from "lucide-react";
import { SettingsNav } from "@/components/SettingsNav";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useCachedT } from "@/i18n";
import { commitFieldDraft, dialogOpen, isTypingTarget, keyOwner, shortcutLabel } from "@/keys";
import { useTheme } from "@/theme";
import { readArchiveFile } from "@/labelfile";
import type { AddLayerKind } from "@/model/layers";
import { exportBase as exportBaseOf, titleOf } from "@/model/resolveLayers";
import { formatPatch, isPage } from "@/model/multiEdit";
import {
  bindingPatch, clearLabelOverride, isLabelOnly, moveLayersIn, setContentIn, learnValueIn,
} from "@/model/edit";
import { rowDraws } from "@/model/rows";
import { guideLines } from "@/model/convert";
import { MASTER_EXT } from "@/model/files";
import { hitBoxesFromLayout, selectionBounds } from "@/hittestLayers";
import { makeHiddenPropsEqual, type TabMeta } from "@/tabs";
import { useExport } from "@/useExport";
import { useViewPrefs } from "@/useViewPrefs";
import { useGuideAnchors } from "@/useGuideAnchors";
import { useLabelArt } from "@/useLabelArt";
import { useLayerGestures } from "@/useLayerGestures";
import { ZOOM_FACTOR } from "@/useZoomPan";
import { useRenderSource } from "@/useRenderSource";
import { useSoftProof } from "@/useSoftProof";
import { useSettledQr } from "@/useSettledQr";
import { overlayTitlebar } from "@/titlebar";
// setBleed is aliased so the call site reads as what it writes: the
// document's actual geometry (layout.ts), not a view option.
import {
  BLEED_SHIFT, setBleed as setLayoutBleed, setOutputDpi,
} from "@/layout";
import { StatusBar } from "@/components/StatusBar";
import { LayerList } from "@/components/LayerList";
import { useStableCallback } from "@/useStableCallback";
import { LayerContent } from "@/components/LayerContent";
import { LayerInspector } from "@/components/LayerInspector";
import { MasterPicker } from "@/components/MasterPicker";
import { AssetDropOverlay } from "@/components/AssetDropOverlay";
import { setCmykPdf, type RenderSettings } from "@/settings";
import { gestureIds, resolveSelect, type Selection, type SelectMods } from "@/selection";
import { CommandMenu, type Command } from "@/components/CommandMenu";
import { AppMenu } from "@/components/AppMenu";
import { openGuide } from "@/guide";
import { PreviewCompare } from "@/components/PreviewCompare";
import { Rulers } from "@/components/Rulers";
import {
  DEFAULT_MARGIN_PT, layoutGuides, RULER_SIZE,
} from "@/rulers";
import {
  Sidebar, SidebarContent, SidebarInset, SidebarProvider, SidebarTrigger,
} from "@/components/ui/sidebar";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn, errMsg } from "@/lib/utils";
import { notify } from "@/notify";
import { COARSE, useMedia } from "@/usePhoneLayout";
import { MasterDialogs } from "@/components/MasterDialogs";
import { SettingsPage } from "@/components/SettingsPage";
import { useCanScene } from "@/useCanScene";
import { useDocumentEdits } from "@/useDocumentEdits";
import { useEditorPanels } from "@/useEditorPanels";
import { useEditorToasts } from "@/useEditorToasts";
import { useLabelFonts } from "@/useLabelFonts";
import { useLabelPersistence } from "@/useLabelPersistence";
import { useLabelProblems } from "@/useLabelProblems";
import { useLayerEdits } from "@/useLayerEdits";
import { useLayerSelection } from "@/useLayerSelection";
import { useMasterFile } from "@/useMasterFile";
import { useMasterLibrary } from "@/useMasterLibrary";
import { useMasterSave } from "@/useMasterSave";
import { type FileToOpen, useOpenLabel } from "@/useOpenLabel";
import { usePreviewLayers } from "@/usePreviewLayers";
import { usePreviewView } from "@/usePreviewView";

/** Shift + an arrow key moves the selection this many points instead of one —
 *  the coarse step, as in every design tool. */
const NUDGE_SHIFT_PT = 10;

export type { FileToOpen } from "@/useOpenLabel";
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
  const toasts = useEditorToasts();
  const { toastId, reportLoadError } = toasts;
  const edits = useDocumentEdits({ exportStale: () => exportStale(), toastId });
  const {
    doc, version, past, future, undo, redo, ownsStep, canUndo, canRedo, dirty, edited, markDirty, mutating,
    edit, editMaster, editLabel, patch, patchMany, setContent,
  } = edits;
  const { master } = doc;

  // Which instance the window/document-level key listeners below belong to.
  const activeRef = useRef(active);
  activeRef.current = active;
  const {
    phone, narrow, sidebarOpen, setSidebarOpen, layersToggle, covered, closeLayers, settingsOpen, setSettingsOpen,
  } = useEditorPanels(active);
  const layerSelection = useLayerSelection({ doc, activeRef, phone });
  const {
    rows, rowById, errors, selection, setSelection, selected, removable, clearSelection, listOrder, pick,
    inspected, inspectorSection, setInspectorSection, editContent, tabToLayer, shownLayer, renameSelected,
  } = layerSelection;
  const coarse = useMedia(COARSE);
  /** Selection mode (LayerList): row taps toggle. It holds the selection the
   *  list last made in the mode, so anything else that sets the selection (a
   *  canvas pick, Add layer, Remove) ends it; so do no live layer selected
   *  and Layers closing. A later tap on a row then picks one layer again. */
  const [modeSelection, setModeSelection] = useState<Selection | null>(null);
  const selecting = modeSelection === selection && removable && sidebarOpen;
  if (modeSelection && !selecting) setModeSelection(null);
  const guides = useMemo(
    () => guideLines({ physical: master.physical, guides: master.guides }),
    [master.physical, master.guides]);
  // Each in-place session's history key: its edits fold into one step, and an
  // undo mid-session (which clears the key) makes the next edit a step of its own.
  const inPlaceSessions = useRef(0);
  const inPlaceStep = (first: boolean): string => {
    if (first) inPlaceSessions.current += 1;
    return `in-place-${inPlaceSessions.current}`;
  };
  const preview = usePreviewView(active, rowById);
  const {
    setSplit, viewMode, setViewMode, twoD, view, show2d, cans, setCans, canSceneMode, surfaceMode, surface, domInk,
    previewPane, canView, previewRef,
    zoom, shownZoomPct, liveView, zoomLayer, zoomField, carried, onCameraChange,
    zoomDraft, setZoomDraft, zoomTo, applyTypedZoom, panning, onPanStart, onPanMove, onPanEnd,
    onPanePointerDownCapture, onPaneClickCapture,
    editSession, setEditSession, editSessionRef, editingLayer, layerHover, transforming, setTransforming,
  } = preview;
  // The Rendered view's bend, % of the can's curvature. A subtle default.
  // ponytail: per-tab and unsaved; move to Settings if it should persist.
  const [curvePct, setCurvePct] = useState(15);
  // Published to layout.ts during render, not from an effect: the rulers
  // and the px length unit read PAGE and OUTPUT_DPI while rendering.
  // ACTIVE editor only: a hidden editor's memo bail freezes its `render`.
  if (active) {
    setLayoutBleed(render.bleedIn);
    setOutputDpi(render.dpi);
    setCmykPdf(render.cmykPdf, render.printerProfile);
  }

  // Visibility and units are view preferences. A guide used for positioning
  // belongs to the layer, even when guides are hidden.
  const {
    showRulers, setShowRulers, unit, setUnit, showGuides, setShowGuides, lightDeg, setLightDeg,
    moreTypography, setMoreTypography, morePosition, setMorePosition,
  } = useViewPrefs(active);
  const [theme, setTheme] = useTheme();
  // Rulers locks the master's margin inset behind an unlock.
  const marginPt = master.guides.top ?? DEFAULT_MARGIN_PT;

  const { family, fontOverrides, assetError } = useLabelFonts(active, master, rows);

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
  }, [editSessionRef]);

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
  }, [editSessionRef]);

  const {
    renderError, setRenderError, blocked, blockedWhy, guardExport, onMissingGlyph,
  } = useLabelProblems({ active, layerSelection, setSidebarOpen });

  const art = useLabelArt({ active, rows, doc, past, future, guides, markDirty, setContent });
  const {
    texture, mask, customImages, liveImages, drawLayers, pageOn, pageArt, planAssetsOf,
    onTexture, onMask, onLayerImage, clearTexture, clearMask,
  } = art;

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
    onMissingGlyph,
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
  const source = useRenderSource({
    active, keepSource, family, fontOverrides, liveImages, texture, mask,
    bgOn: pageOn("background"), maskOn: pageOn("mask"), guides, editSession: domInk ? editSession : null,
    pageArt, planAssets: planAssetsOf, assetError,
  });
  const { canvasSource: originalSource, previewReady, assetsFailed } = source;
  const proofProfile = render.cmykPdf ? render.printerProfile : undefined;
  const proof = useSoftProof(originalSource, active, proofProfile);

  const layerEdits = useLayerEdits({ edits, layerSelection, show2d, customImages, source, toastId });
  const {
    isRaster, peersOf, shared, patchShared, rowBoxes, waitForBoxes,
    onAddLayer, duplicateLayer, onRemoveLayer, onUnbind, overridden, resetOverride,
    switchVersion, onNewVariant, onRenameVersion, onRemoveVersion,
  } = layerEdits;
  /** Hold each QR at its last settled value while typing into a linked field. */
  const settledLayers = useSettledQr(drawLayers);
  const anchors = useGuideAnchors({
    active: active && viewMode === "2d" && !settingsOpen && !covered,
    layer: inspected?.layer, selected, rows, layers: settledLayers, guides, shift: BLEED_SHIFT,
    // Each guide choice, move or removal is a distinct undo step, even
    // when it immediately follows another edit; only a held arrow key's
    // repeats fold into the step its first press opened.
    shared, patchMany: (entries, held = false) => patchMany(entries, held), rowBoxes, waitForBoxes,
  });
  const { picker } = anchors;
  const { previewLayers, drawBoxes, pastDie, flaggedLayers } = usePreviewLayers({
    doc, errors, preview, anchors, settledLayers, canvasAssets: source.canvasAssets,
  });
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
  const { onDrag, onResize, cancelGesture, snapGuidePoint, nudge } = useLayerGestures({
    selected, drawLayers, drawBoxes, guides, anchors, patchMany, ownsStep, undo: mutating(undo),
  });
  nudgeRef.current = nudge;

  const masterFile = useMasterFile(doc);
  const { templateMoved, masterDirty } = masterFile;
  const persistence = useLabelPersistence({ edits, art, masterFile, exportBase, forgetExportPaths, toastId, recoveryKey });
  const { filePath, fileStem, saveProject, boundHandle } = persistence;

  const title = fileStem || contentTitle;
  // masterUnsaved is templateMoved, NOT the Save Master `masterDirty`:
  // label overrides ride in the .label, so ⌘S already saves them.
  // Keep this above useMasterSave and useOpenLabel: they report a finished save
  // or open, and the shell must have this tab's new state first.
  useEffect(() => {
    onMeta({ title, dirty, edited, masterUnsaved: templateMoved, filePath });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, dirty, edited, templateMoved, filePath]);
  saveSlot.current = () => saveProject();
  if (fileHandleSlot) fileHandleSlot.current = boundHandle;
  const masters = useMasterLibrary({ active, edits, clearSelection, adoptMasterAssets: art.adoptMasterAssets, masterFile, toasts });
  const {
    library, resolveLibraryMaster, forgetLibraryMaster, pickLibraryMaster, openMasterPicker, openMasterBytes, masterInput,
  } = masters;
  const masterSave = useMasterSave({
    edits, art, masterFile, refreshLibrary: masters.refreshLibrary, toasts, masterSaveSlot,
  });
  const { pendingSave, requestMasterSave, saveLabel } = masterSave;
  const { bootReady, missingMaster } = useOpenLabel({
    fileToOpen, onOpenSettled, recoveryKey, activeRef, edits, clearSelection, art, masterFile, masters, persistence,
    forgetExportPaths, toasts,
  });

  const preparationReady = bootReady && previewReady && !!proof.canvasSource
    && !fileToOpen && !blocked && !assetsFailed && !renderError && !exportBusy
    && !editSession && !transforming && !panning && !settingsOpen && !covered
    && !missingMaster && !pendingSave;
  const { CanView, intent, opening, prepareView, cancelPreparation } = useCanScene({
    active, ready: preparationReady, doc, preview, setRenderError, canvasSource: proof.canvasSource, drawLayers, render,
  });

  /** Every command the app exposes, once. The palette and AppMenu read this
   *  list, while the key listener dispatches off `key`. A ⌘ key here fires
   *  even inside a text field, so never bind one a field needs (A/C/V/X/Z). */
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
      <MasterDialogs active={active} edits={edits} missingMaster={missingMaster} masterSave={masterSave} unit={unit} />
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
      {settingsOpen && <SettingsPage active={active} render={render} onRenderChange={onRenderChange} />}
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
          <StatusBar phone={phone} besideInspector={active && !!inspected && phone && !narrow}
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
                content={<LayerContent layer={shownLayer(inspected.layer)} rows={rows} errors={errors}
                  texture={texture} mask={mask} customImages={customImages}
                  onTexture={onTexture} onMask={onMask} onLayerImage={onLayerImage}
                  clearTexture={clearTexture} clearMask={clearMask} setContent={setContent} tabToLayer={tabToLayer} />}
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
