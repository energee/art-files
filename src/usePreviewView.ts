// usePreviewView.ts — how the preview is being looked at: Label, Mask, Rendered
// or Can, its zoom and pan, and which layer's text is being edited on it. None
// of it is part of the document.
import { useMemo, useRef, useState } from "react";
import type { CanViewHandle } from "@/components/CanView";
import { createLayerHover } from "@/components/layerHover";
import type { PreviewCompareHandle } from "@/components/PreviewCompare";
import { type ViewMode, viewState } from "@/components/StatusBar";
import type { LayerRow } from "@/model/rows";
import { strokeSpec } from "@/plan";
import { EditSurface } from "@/surface";
import type { CanSceneMode } from "@/three/canScene";
import { usePreviewToastAnchor } from "@/toastAnchor";
import { useZoomPan } from "@/useZoomPan";

export function usePreviewView(active: boolean, rowById: ReadonlyMap<string, LayerRow>) {
  // The layer being edited in place on the preview, if any.
  const [editSession, setEditSession] = useState<string | null>(null);
  const editingLayer = editSession ? rowById.get(editSession)?.layer : undefined;
  // For the once-registered Delete and nudge listeners: the session owns
  // those keys even when a press beside its box left focus on <body>.
  const editSessionRef = useRef(editSession);
  editSessionRef.current = editSession;
  const [layerHover] = useState(createLayerHover);
  const [transforming, setTransforming] = useState(false);
  // Divider position reported by PreviewCompare (% of width showing
  // white-ink), so the View menu can check off whichever end it sits at.
  const [split, setSplit] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>("2d");
  // How many cans the 3D view shows — one, or the 2x2 four-pack.
  const [cans, setCans] = useState<1 | 4>(1);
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
  let canSceneMode: CanSceneMode = cans === 4 ? "pack" : "can";
  if (viewMode === "rendered") canSceneMode = "flat";
  const twoD = viewMode === "2d";
  const surfaceMode = twoD ? null : canSceneMode;
  const surface = useMemo(() => surfaceMode ? new EditSurface() : undefined, [surfaceMode]);
  const shownZoomPct = viewMode === "2d" ? Math.round(zoom * 100) : camZoomPct;
  const view = viewState(viewMode, split);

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
  // Native text strokes use miter joins. Keep outlined text on the round-join
  // canvas, just as Mask and Compare keep their own plate colors while editing.
  const domInk = twoD && split === 0 && editingLayer?.kind === "text" && !strokeSpec(editingLayer.style);
  return {
    setSplit, viewMode, setViewMode, twoD, view, show2d, cans, setCans, canSceneMode, surfaceMode, surface, domInk,
    previewPane, canView, previewRef,
    zoom, shownZoomPct, liveView, zoomLayer, zoomField, carried, onCameraChange,
    zoomDraft, setZoomDraft, zoomTo, applyTypedZoom, panning, onPanStart, onPanMove, onPanEnd,
    onPanePointerDownCapture, onPaneClickCapture,
    editSession, setEditSession, editSessionRef, editingLayer, layerHover, transforming, setTransforming,
  };
}
export type PreviewView = ReturnType<typeof usePreviewView>;
