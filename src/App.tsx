// App.tsx — one document's editor, put together. Each part of it is a file of
// its own: a hook (src/use*.ts) that holds some state and returns what others
// may read or call, or a component that draws one area of the window. This file
// only calls them, in order, and hands each what it needs. New behavior goes in
// the part it belongs to, or in a new one (tests/module-size.test.ts keeps this
// file small).
//
// The document is `{ master, label }` (model/layers.ts — a Master is its
// layers in draw order plus variants, a LabelFile the master reference,
// enabled variants and filled values) in an undo history (useDocumentEdits.ts).
//
// Rendering is one pipeline for every surface: resolveLayers → the drawing
// layers (page art bound to the loaded texture/mask slots, see useLabelArt.ts)
// → planLayers' display list → drawPlate on the 2D preview and the 3D can,
// buildArtPdf / buildMaskPdf / buildPsd on export (useExport.ts).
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
// inactive ones, so any part that registers window/document-level
// listeners or renders a singleton surface (the native menu) MUST honor the
// `active` prop — and per-document renders are dropped while inactive
// (canvasRender in PreviewPane.tsx; useRenderSource for the decoded source).
// The editor reports its DocumentMeta upward through onMeta; the shell owns
// tabs, file-open routing, render settings, and the updater.
import { memo, useEffect, useMemo, useRef } from "react";
import { useCachedT } from "@/i18n";
import { exportBase as exportBaseOf, titleOf } from "@/model/resolveLayers";
import { guideLines } from "@/model/convert";
import { makeHiddenPropsEqual, type TabMeta } from "@/tabs";
import { useExport } from "@/useExport";
import { useViewPrefs } from "@/useViewPrefs";
import { useGuideAnchors } from "@/useGuideAnchors";
import { useLabelArt } from "@/useLabelArt";
import { useLayerGestures } from "@/useLayerGestures";
import { useRenderSource } from "@/useRenderSource";
import { useSoftProof } from "@/useSoftProof";
import { useSettledQr } from "@/useSettledQr";
// setBleed is aliased so the call site reads as what it writes: the
// document's actual geometry (layout.ts), not a view option.
import {
  BLEED_SHIFT, setBleed as setLayoutBleed, setOutputDpi,
} from "@/layout";
import { setCmykPdf, type RenderSettings } from "@/settings";
import { CommandMenu } from "@/components/CommandMenu";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { EditorHeader } from "@/components/EditorHeader";
import { EditorSidebar } from "@/components/EditorSidebar";
import { InspectorSheet } from "@/components/InspectorSheet";
import { MasterDialogs } from "@/components/MasterDialogs";
import { PreviewPane } from "@/components/PreviewPane";
import { SettingsPage } from "@/components/SettingsPage";
import { useDocumentEdits } from "@/useDocumentEdits";
import { useEditorCommands } from "@/useEditorCommands";
import { useEditorKeys } from "@/useEditorKeys";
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
  updateStatusHost?: (el: HTMLDivElement | null) => void;
  /** Ref callback for the tab-strip host: the ACTIVE editor mounts an empty
   *  slot just under its menubar row and the shell portals the strip into it. */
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
  const { toastId } = toasts;
  const edits = useDocumentEdits({ exportStale: () => exportStale(), toastId });
  const { doc, past, future, undo, ownsStep, dirty, edited, markDirty, mutating, patchMany, setContent } = edits;
  const { master } = doc;

  // Which instance the window/document-level key listeners (useEditorKeys.ts) belong to.
  const activeRef = useRef(active);
  activeRef.current = active;
  const panels = useEditorPanels(active);
  const { phone, sidebarOpen, setSidebarOpen, covered, closeLayers, settingsOpen } = panels;
  const layerSelection = useLayerSelection({ doc, activeRef, phone });
  const { rows, rowById, errors, selected, clearSelection, inspected } = layerSelection;
  const guides = useMemo(
    () => guideLines({ physical: master.physical, guides: master.guides }),
    [master.physical, master.guides]);
  const preview = usePreviewView(active, rowById);
  const { viewMode, show2d, domInk, panning, editSession, transforming } = preview;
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
  const prefs = useViewPrefs(active);

  const { family, fontOverrides, assetError } = useLabelFonts(active, master, rows);
  const problems = useLabelProblems({ active, layerSelection, setSidebarOpen });
  const { renderError, blocked, onMissingGlyph } = problems;
  const art = useLabelArt({ active, rows, doc, past, future, guides, markDirty, setContent });
  const { texture, mask, customImages, liveImages, drawLayers, pageOn, pageArt, planAssetsOf } = art;

  // Export metadata comes from the artwork, not the local filename.
  const contentTitle = titleOf(drawLayers) || t("Untitled");
  const exportBase = exportBaseOf(drawLayers);
  // exportStale and commandTable.exportAgain are called from handlers only,
  // after this render has declared both hooks.
  const exporter = useExport({
    drawLayers, family, liveImages, planAssets: planAssetsOf, pageArt, title: contentTitle, exportBase,
    onMissingGlyph, exportAgain: (format) => commandTable.exportAgain(format),
  });
  const { exporting, exportStale, forgetExportPaths } = exporter;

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
  const { shared, rowBoxes, waitForBoxes } = layerEdits;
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
  const { previewLayers, drawBoxes, pastDie, flaggedLayers } = usePreviewLayers({
    doc, errors, preview, anchors, settledLayers, canvasAssets: source.canvasAssets,
  });
  const gestures = useLayerGestures({
    selected, drawLayers, drawBoxes, guides, anchors, patchMany, ownsStep, undo: mutating(undo),
  });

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
  const masterSave = useMasterSave({
    edits, art, masterFile, refreshLibrary: masters.refreshLibrary, toasts, masterSaveSlot,
  });
  const { bootReady, missingMaster } = useOpenLabel({
    fileToOpen, onOpenSettled, recoveryKey, activeRef, edits, clearSelection, art, masterFile, masters, persistence,
    forgetExportPaths, toasts,
  });

  // The 3D view may load early only while the editor is idle (useCanScene.ts).
  const preparationReady = bootReady && previewReady && !!proof.canvasSource
    && !fileToOpen && !blocked && !assetsFailed && !renderError && !exporting
    && !editSession && !transforming && !panning && !settingsOpen && !covered
    && !missingMaster && !masterSave.pendingSave;
  const commandTable = useEditorCommands({
    onNewTab, onCloseTab, onOpenProject, render, onRenderChange, activeRef, edits, layerSelection, layerEdits, panels, preview,
    prefs, guardExport: problems.guardExport, exporter, masterDirty, openMasterPicker: masters.openMasterPicker,
    masterSave, persistence,
  });
  const { commands, checked, commandsRef, byId } = commandTable;
  useEditorKeys({ activeRef, edits, layerSelection, preview, commandsRef, nudge: gestures.nudge });

  return (
    <TooltipProvider>
      <MasterDialogs active={active} edits={edits} missingMaster={missingMaster} masterSave={masterSave} unit={prefs.unit} />
      {/* Figma-style three-region shell: collapsible left Sidebar (Layers),
          preview center, inspector sheet right. On a phone Layers slides
          over the preview instead of sitting beside it. */}
      <SidebarProvider hotkey={active} open={sidebarOpen}
        onOpenChange={(open) => (open ? setSidebarOpen(true) : closeLayers())} className="min-h-0 h-full">
        <EditorSidebar active={active} edits={edits} layerSelection={layerSelection} layerEdits={layerEdits} panels={panels}
          layerHover={preview.layerHover} templateMoved={templateMoved} masters={masters} masterSave={masterSave}
          flaggedLayers={flaggedLayers} />
        <SidebarInset className="flex h-full flex-col overflow-hidden">
          <EditorHeader active={active} panels={panels} commandTable={commandTable} problems={problems} masters={masters}
            toasts={toasts} onCheckForUpdates={onCheckForUpdates} updateInstalled={updateInstalled}
            updateStatusHost={updateStatusHost} />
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
              <PreviewPane active={active} render={render} panels={panels} edits={edits} layerSelection={layerSelection}
                preview={preview} prefs={prefs} problems={problems} art={art} fontFamily={family} source={source} proof={proof}
                proofProfile={proofProfile} preparationReady={preparationReady} anchors={anchors} previewLayers={previewLayers}
                drawBoxes={drawBoxes} gestures={gestures} exporting={exporting} byId={byId} />
              <InspectorSheet active={active} render={render} panels={panels} edits={edits} layerSelection={layerSelection}
                layerEdits={layerEdits} preview={preview} prefs={prefs} art={art} fontFamily={family} anchors={anchors}
                previewLayers={previewLayers} drawBoxes={drawBoxes} pastDie={pastDie} />
              {active && <CommandMenu actions={commands} checked={checked} />}
            </div>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}, makeHiddenPropsEqual<DocumentEditorProps>("render"));
