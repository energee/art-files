// PreviewPane.tsx — the label in the middle of the window: the 2D preview or
// the 3D view, with its rulers and guides, the notes over it while it renders
// or exports, dropping art onto it, and the status bar under it.
import { useMemo, useRef, useState } from "react";
import { AssetDropOverlay } from "@/components/AssetDropOverlay";
import { PreviewCompare } from "@/components/PreviewCompare";
import { Rulers } from "@/components/Rulers";
import { StatusBar } from "@/components/StatusBar";
import type { FontFamilyId } from "@/fontCatalog";
import { useCachedT } from "@/i18n";
import { cn } from "@/lib/utils";
import { learnValueIn, setContentIn } from "@/model/edit";
import { DEFAULT_MARGIN_PT, layoutGuides, RULER_SIZE } from "@/rulers";
import type { RenderSettings } from "@/settings";
import { useCanScene } from "@/useCanScene";
import type { DocumentEdits } from "@/useDocumentEdits";
import type { EditorCommands } from "@/useEditorCommands";
import type { EditorPanels } from "@/useEditorPanels";
import type { LabelExport } from "@/useExport";
import type { useGuideAnchors } from "@/useGuideAnchors";
import type { LabelArt } from "@/useLabelArt";
import type { LabelProblems } from "@/useLabelProblems";
import type { LayerGestures } from "@/useLayerGestures";
import type { LayerSelection } from "@/useLayerSelection";
import type { PreviewLayers } from "@/usePreviewLayers";
import type { PreviewView } from "@/usePreviewView";
import type { RenderSource } from "@/useRenderSource";
import type { ProofPreview } from "@/useSoftProof";
import { useStableCallback } from "@/useStableCallback";
import type { useViewPrefs } from "@/useViewPrefs";

export function PreviewPane({
  active, render, panels, edits, layerSelection, preview, prefs, problems, art, fontFamily, source, proof, proofProfile,
  preparationReady, anchors, previewLayers, drawBoxes, gestures, exporting, byId,
}: {
  active: boolean;
  render: RenderSettings;
  panels: Pick<EditorPanels, "phone" | "narrow">;
  edits: DocumentEdits;
  layerSelection: LayerSelection;
  preview: PreviewView;
  prefs: ReturnType<typeof useViewPrefs>;
  problems: Pick<LabelProblems, "renderError" | "setRenderError">;
  art: Pick<LabelArt, "drawLayers" | "onTexture" | "onMask">;
  fontFamily: FontFamilyId;
  source: Pick<RenderSource, "previewReady" | "assetsFailed">;
  proof: ProofPreview;
  proofProfile: RenderSettings["printerProfile"];
  /** The label is drawn and nothing else is going on, so a 3D view may load early. */
  preparationReady: boolean;
  anchors: ReturnType<typeof useGuideAnchors>;
  previewLayers: PreviewLayers["previewLayers"];
  drawBoxes: PreviewLayers["drawBoxes"];
  gestures: LayerGestures;
  exporting: LabelExport["exporting"];
  byId: EditorCommands["byId"];
}) {
  const t = useCachedT();
  const { phone, narrow } = panels;
  const { doc, edit, editMaster, patch } = edits;
  const { selected, inspected, pick, clearSelection, shownLayer, tabToLayer, setInspectorSection } = layerSelection;
  const {
    viewMode, twoD, view, cans, setCans, canSceneMode, surfaceMode, surface, setSplit,
    previewPane, canView, previewRef, zoom, shownZoomPct, liveView, zoomLayer, zoomField, carried, onCameraChange,
    zoomDraft, setZoomDraft, applyTypedZoom, panning, onPanStart, onPanMove, onPanEnd, onPanePointerDownCapture,
    onPaneClickCapture, editSession, setEditSession, layerHover, transforming, setTransforming,
  } = preview;
  const { showRulers, showGuides, unit, setUnit, lightDeg, setLightDeg } = prefs;
  const { renderError, setRenderError } = problems;
  const { drawLayers, onTexture, onMask } = art;
  const { previewReady, assetsFailed } = source;
  const { picker } = anchors;
  const { onDrag, onResize, cancelGesture, snapGuidePoint } = gestures;
  // Rulers locks the master's margin inset behind an unlock.
  const marginPt = doc.master.guides.top ?? DEFAULT_MARGIN_PT;
  // Each in-place session's history key: its edits fold into one step, and an
  // undo mid-session (which clears the key) makes the next edit a step of its own.
  const inPlaceSessions = useRef(0);
  const inPlaceStep = (first: boolean): string => {
    if (first) inPlaceSessions.current += 1;
    return `in-place-${inPlaceSessions.current}`;
  };
  // The Rendered view's bend, % of the can's curvature. A subtle default.
  // ponytail: per-tab and unsaved; move to Settings if it should persist.
  const [curvePct, setCurvePct] = useState(15);
  const { CanView, intent, opening, prepareView, cancelPreparation } = useCanScene({
    active, ready: preparationReady, doc, preview, setRenderError, canvasSource: proof.canvasSource, drawLayers, render,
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
  const rulerMargin = useStableCallback((margin: number) =>
    editMaster((m) => ({ ...m, guides: { ...m.guides, left: margin, right: margin, top: margin, bottom: margin } })));
  const rulerSnap = useStableCallback(snapGuidePoint);
  return (
    /* Under 768px wide the inspector rises from the bottom: the section
        (preview pane and toolbar) keeps the sheet's height clear, so the
        toolbar rests on the sheet. Both read --bottom-sheet-height
        (index.css), which yields on a short screen to keep the preview. */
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
          fontFamily={fontFamily}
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
  );
}
