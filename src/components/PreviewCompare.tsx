// PreviewCompare.tsx — the single preview: both plates painted straight from
// the v3 display list (planLayers) by the canvas backend and stacked; a
// resizable divider reveals the white-ink layer (left side) over the art
// (right side). Click selects the layer under the cursor (hittestLayers);
// clicking the selected text layer, double-clicking (or double-tapping) it,
// Enter, the inspector's T button or Tab edits it IN PLACE — the
// same rich-lines field the sidebar uses (TextEditor's useTextField), sized
// to the drawn glyphs, a pill toolbar floating above it, or a plain box for
// a number/code layer — applying live, one undo step per session. Pointer-
// down on an unlocked layer arms a two-axis drag that reports cumulative
// deltas; App turns them into the layer's position patch (moveBy) and folds
// the drag into one undo step the same way.
//
// The overlay geometry (page-space boxes, trim guide, selection ticks) lives
// in previewOverlay.ts, the rich-text in-place session in InPlaceRichField.tsx
// (#433), and the presses (move, resize, tap, double-tap) in useSheetPress.ts;
// this file owns the plates, hit-testing and the in-place session.
import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
} from "react";
import { ChevronsLeftRight } from "lucide-react";
import { useTranslation } from "@/i18n";
import { useStableCallback } from "@/useStableCallback";
import { watchDisplayScale } from "@/displayScale";
import { drawPlate, type CanvasRenderSource } from "@/canvas/draw";
import type { PaintedFrame } from "@/useOpeningFrame";
import { planLayerScene } from "@/planLayers";
import { hitBoxesFromLayout, hitTestBoxes, selectionBounds, type LayerBox } from "@/hittestLayers";
import type { ResizeHandle } from "@/model/edit";
import type { Layer, TextLine } from "@/model/layers";
import {
  ART, BLEED_SHIFT, PAGE, PREVIEW_MAX_W, PREVIEW_RASTER_MAX_EDGE, previewRasterScale,
} from "@/layout";
import { labelFontCss } from "@/fonts";
import type { SelectMods } from "@/selection";
import { errMsg } from "@/lib/utils";
import { lengthLabel, type LengthUnit } from "@/rulers";
import {
  BLEED, BLEED_STROKE, cornerRadius, dieRadius, GROUP_PAD, HANDLES, pageBox, pagePointOf,
  SEL_PAD, snapColor, type GestureSnap, type SnapLines,
} from "./previewOverlay";
import { InPlaceRichField } from "./InPlaceRichField";
import { paneBounds, toolbarPosition } from "./inspectorPlacement";
import { InPlacePlainField } from "./InPlacePlainField";
import { usesRichText } from "./TextEditor";
import { useSheetPress } from "./useSheetPress";
import { watchPreviewPaint } from "./previewPaint";
import type { EditSurface } from "@/surface";
import type { Box } from "@/model/place";
import { SurfaceField } from "./SurfaceField";
import { SurfaceOverlay } from "./SurfaceOverlay";
import { CanvasPositionControls } from "./CanvasPositionControls";
import { useHoveredLayer, type LayerHover } from "./layerHover";
import type { LiveView } from "@/useZoomPan";
import type { Patch } from "./LayerInspectorControls";

function releasePlate(canvas: HTMLCanvasElement | null) {
  if (canvas?.width) canvas.width = canvas.height = 0;
}

/** Drag snap distance to a guide or another layer's edge/middle, in label points. */
export const SNAP_PT = 6;

/** Wheel/pinch events arrive every frame. Keep the CSS transform immediate,
 *  then replace its backing bitmap once the gesture pauses. */
const RASTER_DEBOUNCE_MS = 160;

export interface PreviewCompareHandle {
  showArt: () => void;
  showMask: () => void;
  /** Open a layer from the inspector, unless it is outside the visible pane. */
  editText: (id: string, pane: DOMRect) => boolean;
  /** The exact page box rulers measure; its client rect includes App's CSS transform. */
  getPageElement: () => HTMLDivElement | null;
  /** A press is down on a layer (move) or a tick (resize), started or not. */
  layerGestureArmed: () => boolean;
  /** Ends that gesture exactly as Escape does: undoes its step if it had
   *  moved (onDragCancel), clears the snap lines and readout, and drops it
   *  so later moves do nothing. */
  cancelLayerGesture: () => void;
  /** A second finger landed: the first finger's press is no tap. */
  endTap: () => void;
  /** The tick resize's finger, if one is down, at its latest point: the pane
   *  can pinch with it while the resize has not started. */
  resizeFinger: () => { pointerId: number; x: number; y: number; started: boolean } | null;
}

export const PreviewCompare = forwardRef<
  PreviewCompareHandle,
  {
    /** Only the front tab has a render source. */
    canvasRender: CanvasRenderSource | null;
    /** The lazy scene stays inside the sheet so canvas presses go through
     * the same editor even while its geometry and camera change. */
    children?: React.ReactNode;
    surface?: EditSurface;
    surfaceBoxes?: ReadonlyMap<string, Box>;
    surfaceGuides?: React.ComponentProps<typeof SurfaceOverlay>["guides"];
    painted?: React.RefObject<PaintedFrame | null>;
    /** The resolved layers that draw (enabled, values applied), in draw
     *  order — what the display list, the hit boxes and the drag targets are
     *  all computed from, so they cannot disagree. A QR's value trails the
     *  typing (useSettledQr). */
    layers: Layer[];
    /** Maps a resolved layer to the one the in-place editor opens on (App:
     *  its stored value, if the resolver rejected it — see shownLayer). */
    editLayerOf: (layer: Layer) => Layer;
    /** Which layers the list (or previous clicks here) have selected — one
     *  outline is drawn per id. */
    selected: readonly string[];
    hover?: LayerHover;
    /** Called with the clicked layer's id (null for empty background) and
     *  the click's modifiers, so shift/⌘ on the canvas extend the selection
     *  exactly as they do in the Layers list. */
    onPick: (id: string | null, mods: SelectMods) => void;
    /** Called on every keystroke of an in-place session with the layer's
     *  new lines. `first` is true on the session's opening keystroke; App
     *  uses it to fold the whole session into one undo step. */
    onEditText: (id: string, lines: TextLine[], first: boolean) => void;
    /** An in-place session that changed something ended — Enter, Escape,
     *  click-away, or the preview going away; every end keeps the typing.
     *  Called once, after the last onEditText; App learns the final value
     *  into the layer's choices here, never per keystroke (the sidebar
     *  picker's commit rule). */
    onEditCommit: (id: string) => void;
    onEditUppercase: (id: string, uppercase: boolean, first: boolean) => void;
    /** The pill's font and size. False when the patch changed nothing (no
     *  undo step), so the session's next edit still opens one. */
    onEditType?: (id: string, patch: Patch, first: boolean) => boolean;
    fontFamily?: string;
    /** Drag-to-move: called on every pointermove past the threshold with
     *  the CUMULATIVE delta from the drag's start, in label points, `first`
     *  true on the movement that crosses the threshold — App applies moveBy
     *  against the layer as it was at the start (and every other selected
     *  layer, if `id` is selected) and folds the drag into one undo step.
     *  Returns the lines the drag snapped to, which drive
     *  the highlights here. */
    onDrag: (id: string, dx: number, dy: number, first: boolean, snapping?: GestureSnap) => SnapLines;
    /** Escape mid-drag or mid-resize: App undoes the gesture's single step,
     *  if it opened one. Never called when the drag never crossed the
     *  threshold (a plain click). */
    onDragCancel: () => void;
    /** Corner-handle resize, same session contract as onDrag: cumulative
     *  page-space pointer deltas and the grabbed handle, `uniform` while shift is held, `first` on the
     *  movement that opens the undo step. App applies resizeBy, and reports
     *  back what the grabbed edge snapped to (same contract as onDrag). */
    onResize: (id: string, handle: ResizeHandle, dx: number, dy: number, uniform: boolean, first: boolean, snapping?: GestureSnap) => SnapLines;
    /** The layer currently being edited on the preview, null when idle. */
    onEditSession: (id: string | null) => void;
    onTransforming?: (active: boolean) => void;
    liveView?: LiveView;
    onOpenProperties?: () => void;
    onTabOut?: (id: string) => boolean;
    /** Divider position as % of width showing white-ink, on every change. */
    onSplit?: (pct: number) => void;
    /** Draw the trim guide at the edge of the art box. One of the overlays
     *  App's Guides toggle switches together with the ruler guides. */
    bleed?: boolean;
    /** Die-cut corner radius, % of the label's short side. */
    cornerRadiusPct: number;
    /** The settled CSS zoom: it trails a gesture, so nothing here should
     *  position against it. Rasterization follows it after a short debounce. */
    zoom: number;
    /** Repaint trigger only: the paint effect reads geometry from the live
     *  PAGE, which App's render already updated via setLayoutBleed. */
    bleedIn: number;
    /** A failed frame, for App's error strip; "" on the next good frame. */
    onRenderError?: (message: string) => void;
    /** The app's length unit (rulers.ts), which the drag/resize readout speaks. */
    unit: LengthUnit;
  }
>(function PreviewCompare(
  {
    children, surface, surfaceBoxes, surfaceGuides,
    canvasRender, painted, layers, editLayerOf, selected, hover, onPick, onEditText, onEditCommit, onEditUppercase, onEditType, fontFamily, onDrag,
    onDragCancel, onResize, onEditSession, onTransforming, liveView, onOpenProperties, onTabOut, onSplit, bleed, cornerRadiusPct, zoom, bleedIn, onRenderError, unit,
  },
  ref,
) {
  const { t } = useTranslation();
  const dieR = dieRadius(cornerRadiusPct);
  const artCanvas = useRef<HTMLCanvasElement>(null);
  const maskCanvas = useRef<HTMLCanvasElement>(null);
  const paintSequence = useRef(0);
  const pageElement = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(0); // % width showing white-ink
  const changeSplit = useCallback((value: number) => {
    const next = Math.max(0, Math.min(100, value));
    setSplit(next); onSplit?.(next);
  }, [onSplit]);
  // Repaint trigger: a boolean, so dragging the divider repaints only when
  // the mask plate is first revealed (or hidden again), not per pixel.
  const maskShown = split > 0;
  const [rasterScale, setRasterScale] = useState(() =>
    previewRasterScale(zoom, window.devicePixelRatio));

  const paintingPlates = !!canvasRender && !surface;
  useEffect(() => {
    if (!paintingPlates) return;
    // Settle zoom before reallocating both plates, but a display change
    // needs a fresh raster even when the zoom and pane size stay the same.
    const update = () => setRasterScale(previewRasterScale(zoom, window.devicePixelRatio));
    const timeout = window.setTimeout(update, RASTER_DEBOUNCE_MS);
    const unsubscribe = watchDisplayScale(update);
    return () => {
      window.clearTimeout(timeout);
      unsubscribe();
    };
  }, [zoom, paintingPlates]);

  // The display list and boxes, measured once per layers/source/Bleed change. A throw here
  // (a bad binding, an unparsable payload) is caught by the paint effect
  // below, so the last frame stays up.
  const plan = useMemo<ReturnType<typeof planLayerScene> | Error | null>(() => {
    if (!canvasRender || surface) return null;
    try {
      return planLayerScene(layers, canvasRender.m, canvasRender.planAssets, { skip: canvasRender.skip });
    } catch (err) {
      return err instanceof Error ? err : new Error(String(err));
    }
    // bleedIn is unused in here, but the plan reads the page size it sets (#789).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers, canvasRender, bleedIn, surface]);

  const layout = surface ? surfaceBoxes : plan && !(plan instanceof Error) ? plan.boxes : undefined;
  const hitBoxes = useMemo(() => layout ? hitBoxesFromLayout(layers, layout) : [], [layers, layout]);
  const boxesById = useMemo(() => new Map(hitBoxes.map((b) => [b.id, b])), [hitBoxes]);
  // An invisible mask should never intercept a click on the artwork.
  const artHits = useMemo(() => {
    let masks: Set<string> | undefined;
    for (const l of layers) {
      if (l.kind === "image" && l.role === "printMask") (masks ??= new Set()).add(l.id);
    }
    return masks ? hitBoxes.filter((b) => !masks.has(b.id)) : hitBoxes;
  }, [layers, hitBoxes]);

  // Release backing stores even when an event or closing portal keeps the DOM
  // alive. A 3D handoff detaches the plates but doesn't unmount this component.
  const releasePlates = useStableCallback(() => {
    releasePlate(artCanvas.current);
    releasePlate(maskCanvas.current);
  });
  useLayoutEffect(() => releasePlates, [releasePlates]);

  // A split change needs only the newly exposed mask. Never reuse pixels
  // after suspension, context loss, a failed paint or a raster size change.
  const localFrame = useRef<PaintedFrame | null>(null);
  const frame = painted ?? localFrame;
  useEffect(() => {
    if (!canvasRender || !plan) return;
    const art = artCanvas.current;
    const mask = maskCanvas.current;
    if (!art || !mask) return;
    if (!maskShown) releasePlate(mask);
    art.dataset.previewState = "pending";
    return watchPreviewPaint((recovering) => {
      try {
        const previous = frame.current;
        frame.current = null;
        if (plan instanceof Error) throw plan;
        // Long-edge guard: rasterScale alone would let a user-expanded bleed
        // grow the backing store past PREVIEW_RASTER_MAX_EDGE. PAGE.w and
        // PAGE.h both move linearly with BLEED, so their ratio (and so the
        // derived edge) never depends on which one triggered the cap.
        const rawW = PAGE.w * rasterScale, rawH = PAGE.h * rasterScale;
        const cap = Math.min(1, PREVIEW_RASTER_MAX_EDGE / Math.max(rawW, rawH));
        const w = Math.round(rawW * cap);
        const h = Math.round(rawH * cap);
        const paint = (canvas: HTMLCanvasElement, mode: "art" | "mask") => {
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          drawPlate(canvas.getContext("2d")!, plan.items, canvasRender.drawAssets, mode, canvasRender.fontCss);
        };
        if (recovering || previous?.art !== art || previous.plan !== plan.items
          || previous.source !== canvasRender || art.width !== w || art.height !== h) paint(art, "art");
        if (maskShown) paint(mask, "mask");
        frame.current = { source: canvasRender, layers, bleedIn, plan: plan.items, art, mask: maskShown ? mask : null };
        art.dataset.previewFrame = String(++paintSequence.current);
        art.dataset.previewState = "painted";
        onRenderError?.("");
      } catch (err) {
        art.dataset.previewState = "error";
        // Routed to App's error strip; the canvases keep whatever frame
        // last painted successfully.
        onRenderError?.(errMsg(err));
      }
    }, [art, mask]);
    // onRenderError is a useState setter in App — identity-stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasRender, plan, rasterScale, bleedIn, maskShown, layers, frame]);

  // Which layer under the event, or null — undefined means "can't tell":
  // source not assembled, not laid out, or the click was really the divider.
  function hitOf(e: React.MouseEvent): string | null | undefined {
    if (!canvasRender) return undefined;
    // The handle tracks the pointer while dragging, so at drag-end the
    // synthesized click still lands over it; ignore anything whose target
    // is the handle so finishing a drag can't change the selection.
    if (e.target instanceof Element && e.target.closest('[data-slot="resizable-handle"]')) return undefined;
    if (surface) {
      const hit = surface.projection?.pick(e.clientX, e.clientY);
      if (!hit) return null;
      // A hover over a second can must not re-anchor an active edit.
      if (e.type !== "pointermove") surface.copy = hit.copy;
      return hitTestBoxes(hit.x, hit.y, hitBoxes);
    }
    const p = pagePointOf(pageElement.current!, e.clientX, e.clientY);
    if (!p) return undefined;
    return hitTestBoxes(p.xPt, p.yPt, p.xPt < PAGE.w * split / 100 ? hitBoxes : artHits);
  }

  // Inline text editing: click the selected text layer (or double-click or
  // double-tap one), or use Enter, the inspector's T button or Tab, to edit
  // it IN PLACE over the artwork. Every keystroke goes straight to the
  // document (see onEditText's doc), so the drawn render is the feedback.
  const [editing, setEditing] = useState<string | null>(null);
  const [startPoint, setStartPoint] = useState<{ x: number; y: number }>();
  // The open session's click-away boundary.
  const sessionRef = useRef<HTMLDivElement>(null);
  // The pill portals to <body>, so click-away must ask it separately.
  const toolbarRef = useRef<HTMLDivElement>(null);
  // Whether this session has applied any keystroke yet — the first one opens
  // the undo step, and a session that typed nothing commits nothing.
  const edited = useRef(false);

  /** Opens text layer `id` in place, locked too (a lock stops moving, not typing). */
  const startEditing = useStableCallback((id: string, from: React.MouseEvent | DOMRect) => {
    const layer = layers.find((l) => l.id === id);
    const b = boxesById.get(id);
    if (layer?.kind !== "text" || !canvasRender || !b || !pageElement.current) return false;
    const sheet = pageElement.current;
    // Never hand keyboard focus to an editor clipped by the sheet or pane.
    if (surface) {
      if (!("clientX" in from) && !surface.focus(b, from)) return false;
    } else if (!("clientX" in from)) {
      const r = sheet.getBoundingClientRect();
      const sx = r.width / PAGE.w, sy = r.height / PAGE.h;
      if (!sx || !sy || r.left + b.x * sx < Math.max(from.left, r.left)
        || r.top + b.y * sy < Math.max(from.top, r.top)
        || r.left + (b.x + b.w) * sx > Math.min(from.right, r.right)
        || r.top + (b.y + b.h) * sy > Math.min(from.bottom, r.bottom)) return false;
    }
    setStartPoint("clientX" in from ? { x: from.clientX, y: from.clientY } : undefined);
    hover?.set(null);
    setEditing(id);
    return true;
  });

  const [snapEnabled, setSnapEnabled] = useState(true);
  // Presses on the sheet and its ticks: move, resize, tap, double-tap.
  const press = useSheetPress({
    pageElement, surface, boxesById, editing, sessionRef, toolbarRef, endEditing: () => setEditing(null),
    hitOf, startEditing: (e, id) => startEditing(id, e),
    selected, onPick, onDrag, onResize, onDragCancel, snapEnabled,
  });
  const { snap, readout, cancelLayerGesture } = press;
  // A camera/mode switch invalidates a drag's coordinate system and any
  // editor tied to a particular copy of the label.
  useLayoutEffect(() => {
    setEditing(null);
    if (press.gesture.layerGestureArmed()) cancelLayerGesture();
  }, [surface, cancelLayerGesture, press.gesture]);
  // The readout's lifetime covers a real drag/resize, not a click or tap.
  const transforming = !!readout;
  useLayoutEffect(() => { onTransforming?.(transforming); }, [onTransforming, transforming]);

  useImperativeHandle(ref, () => ({
    showArt: () => changeSplit(0),
    showMask: () => changeSplit(100),
    editText: startEditing,
    getPageElement: () => pageElement.current,
    ...press.gesture,
  }), [changeSplit, press.gesture, startEditing]);

  // No source, no preview: end the session and any armed move or resize (a
  // hidden tab keeps no gesture), and free both plates' backing
  // stores, up to 51MB each on a zoomed tab. The paint effect above resizes
  // them when a source returns (#734).
  useEffect(() => {
    if (canvasRender) return;
    hover?.set(null);
    setEditing(null);
    cancelLayerGesture();
    localFrame.current = null;
    releasePlates();
  }, [canvasRender, cancelLayerGesture, hover, releasePlates]);

  // Report the open session so App can render its draft, and COMMIT the
  // one that just ended if it changed anything.
  // One effect covers every open/close path.
  const openSession = useRef<string | null>(null);
  useEffect(() => {
    const ended = openSession.current;
    openSession.current = editing;
    if (ended && ended !== editing && edited.current) onEditCommit(ended);
    edited.current = false;
    onEditSession(editing);
    // onEditSession is a useState setter in App — identity-stable; this
    // render's onEditCommit already sees the session's last keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  // Click-away ends the session (capture phase, so it beats stopPropagation
  // anywhere in the app). The pill portals outside this component's DOM
  // tree, so "inside the session" must be asked of that node itself.
  useEffect(() => {
    if (!editing) return;
    const onDown = (e: PointerEvent) => {
      if (
        e.target instanceof Node
        && !sessionRef.current?.contains(e.target)
        && !toolbarRef.current?.contains(e.target)
        && !(e.target instanceof Element && e.target.closest('[data-slot="inline-font-list"], [data-surface-session]'))
        // Sheet presses close in useSheetPress, which remembers that a
        // deliberate click should continue editing the next text layer.
        && !pageElement.current?.contains(e.target)
      ) setEditing(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [editing]);

  // Selection changes reuse the scene's boxes; they never remeasure text or codes.
  const boxes = useMemo(
    () => [...new Set(editing ? [...selected, editing] : selected)]
      .map((id) => boxesById.get(id)).filter((b): b is LayerBox => !!b),
    [selected, editing, boxesById],
  );
  const selBoxes = useMemo(
    () => boxes.filter((b) => selected.includes(b.id)),
    [boxes, selected],
  );
  // A multi-selection's union box: the dashed group frame below, so a group
  // drag reads as one thing moving rather than several outlines drifting.
  const groupBox = useMemo(() => selBoxes.length > 1 ? selectionBounds(selBoxes) : null, [selBoxes]);
  const editBox = useMemo(
    () => boxes.find((b) => b.id === editing) ?? null,
    [boxes, editing],
  );
  const found = editing ? layers.find((l) => l.id === editing) : undefined;
  const editLayer = found && editLayerOf(found);

  // A change of input type can replace the portal mid-session.
  const toolbarKind = editLayer?.kind !== "text" || !editBox ? null
    : usesRichText(editLayer) ? "rich" : surface || editLayer.choices?.length ? "plain" : null;
  const position = useStableCallback(() => {
    const tools = toolbarRef.current;
    const sheet = pageElement.current;
    if (!tools || !sheet || !editBox) return;
    const bounds = paneBounds(sheet.closest<HTMLElement>('[data-slot="preview-pane"]'));
    tools.style.maxWidth = `${bounds.right - bounds.left}px`;
    const { width, height } = tools.getBoundingClientRect();
    const { left, top } = toolbarPosition(sheet.getBoundingClientRect(), editBox, bounds, width, height, surface);
    tools.style.left = `${left}px`;
    tools.style.top = `${top}px`;
  });
  useLayoutEffect(() => {
    const tools = toolbarRef.current;
    const sheet = pageElement.current;
    if (!toolbarKind || !tools || !sheet) return;
    const pane = sheet.closest<HTMLElement>('[data-slot="preview-pane"]');
    position();
    const observer = new ResizeObserver(position);
    observer.observe(pane ?? sheet.parentElement!);
    observer.observe(sheet);
    observer.observe(tools);
    const unsubscribe = (surface ?? liveView)?.subscribe(position);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      unsubscribe?.();
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [editing, toolbarKind, liveView, position, surface]);

  // Hold still while typing unless the text grows under the toolbar.
  useLayoutEffect(() => {
    const tools = toolbarRef.current;
    if (!tools || !editBox || tools.contains(document.activeElement)) return;
    if (surface) { position(); return; }
    const sheet = pageElement.current!.getBoundingClientRect();
    const scale = sheet.width / PAGE.w;
    const x = sheet.left + editBox.x * scale;
    const y = sheet.top + editBox.y * scale;
    const p = tools.getBoundingClientRect();
    if (p.left < x + editBox.w * scale && p.right > x
      && p.top < y + editBox.h * scale && p.bottom > y) position();
  }, [editBox, position, surface]);
  const hovered = useHoveredLayer(hover);
  const hoverBox = hovered && !transforming && !selected.includes(hovered) && hovered !== editing
    ? boxesById.get(hovered) : undefined;
  // Keep the same keyed frame from hover through press to click. Only the
  // grips appear when selection lands; a drag still owns its usual threshold.
  const frames = hoverBox ? [...selBoxes, hoverBox] : selBoxes;
  return (
    <div
      ref={pageElement}
      // The pasteboard around this sheet belongs to the pane, not to us: the
      // pane's own click handler deselects when a click misses this box.
      data-slot="label-sheet"
      // Only paint native glyphs when the canvas omitted this layer.
      data-plate-ink={!surface && editing && !canvasRender?.skip.has(editing) ? "" : undefined}
      tabIndex={surface ? -1 : undefined}
      className={surface ? "relative size-full overflow-hidden" : "relative m-auto w-full overflow-hidden border border-plate-edge bg-input"}
      style={surface ? undefined : {
        // Width cap in the style object, not the class list, so the 3D scene
        // can import the same rule (fitSheetWidth) and frame its label to
        // this sheet: at most PREVIEW_MAX_W, and no wider than the zoom
        // layer's height (cqh; App makes it the size container) allows, so
        // 100% shows the whole label on a short pane.
        maxWidth: `min(${PREVIEW_MAX_W}px, ${(100 * PAGE.w) / PAGE.h}cqh)`,
        aspectRatio: `${PAGE.w} / ${PAGE.h}`,
        // Query container, so the in-place editor can size its invisible
        // glyphs as a share of the page height (cqh) at any zoom.
        containerType: "size",
        ...cornerRadius(dieR + BLEED, PAGE.w, PAGE.h),
      }}
      {...press.sheet}
      onPointerMoveCapture={(e) => {
        press.sheet.onPointerMoveCapture(e);
        if (!hover || e.buttons || e.pointerType === "touch") return;
        // Portaled tools, the comparison divider and handles aren't artwork.
        hover.set(e.target instanceof HTMLCanvasElement || e.target === e.currentTarget ? hitOf(e) ?? null : null);
      }}
      onPointerLeave={() => hover?.set(null)}
    >
      {children}
      {surface ? (
        <SurfaceOverlay surface={surface} frames={frames} hoverBox={hoverBox} groupBox={groupBox}
          editing={editing} press={press} boxesById={boxesById} unit={unit} guides={surfaceGuides} />
      ) : <>
      {(canvasRender || !painted) && <>
        <canvas ref={artCanvas} data-preview-plate="art" className="absolute inset-0 h-full w-full" />
        <canvas
          ref={maskCanvas}
          className="absolute inset-0 h-full w-full"
          style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
        />
      </>}
      <div role="separator" tabIndex={0} aria-label={t("White ink comparison")} title={t("White ink comparison")}
        aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split)}
        data-slot="resizable-handle"
        className="absolute inset-y-0 z-10 w-3 -translate-x-1/2 cursor-col-resize touch-none focus-visible:outline focus-visible:outline-ring"
        style={{ left: `${split}%` }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          e.stopPropagation();
          const box = pageElement.current!.getBoundingClientRect();
          if (box.width) changeSplit((e.clientX - box.left) / box.width * 100);
        }}
        onPointerUp={(e) => { e.stopPropagation(); e.currentTarget.releasePointerCapture(e.pointerId); }}
        onPointerCancel={(e) => { e.stopPropagation(); e.currentTarget.releasePointerCapture(e.pointerId); }}
        onKeyDown={(e) => {
          const value = e.key === "Home" ? 0 : e.key === "End" ? 100
            : e.key === "ArrowLeft" ? split - (e.shiftKey ? 10 : 1)
            : e.key === "ArrowRight" ? split + (e.shiftKey ? 10 : 1) : undefined;
          if (value === undefined) return;
          e.preventDefault(); e.stopPropagation(); changeSplit(value);
        }}>
        <span className="absolute inset-y-0 left-1/2 w-px bg-border/60" />
        {/* The grip: a pill with a glyph, big enough to find on the label's
            edge at split 0. Fixed dark fill, white glyph and edge, not theme
            colours: it sits on label art, light or dark, whatever the theme.
            A border, not a ring, so the sheet's clip can't cut it. Slid by
            -split% of its own width so it stays inside the sheet at both ends
            (the sheet clips; at 0% a centred grip lost half). */}
        <span data-divider-grip className="absolute top-1/2 left-1/2 flex h-10 w-4 items-center justify-center rounded-full border border-white bg-neutral-900 text-white"
          style={{ transform: `translate(-${split}%, -50%)` }}>
          <ChevronsLeftRight className="size-3" aria-hidden="true" />
        </span>
      </div>
      {/* Trim guide: the ART box. Percentages off PAGE so it tracks the
          wrapper at any size, same trick as the selection box below. */}
      {bleed && (
        <div
          className="pointer-events-none absolute"
          style={{
            ...pageBox(ART.x, ART.y, ART.w, ART.h),
            ...BLEED_STROKE,
            ...cornerRadius(dieR, ART.w, ART.h),
          }}
        />
      )}
      {/* The live measurement badge: how far a move has travelled, or the
          W x H a resize has reached — Photoshop's readout, hung off the top-
          left of the layer under the gesture. */}
      {readout && boxesById.get(readout.id) && (() => {
        const b = boxesById.get(readout.id)!;
        const rows = readout.moved
          ? [t("X {{value}}", { value: lengthLabel(readout.moved.dx, unit) }), t("Y {{value}}", { value: lengthLabel(readout.moved.dy, unit) })]
          : [t("W {{value}}", { value: lengthLabel(b.w, unit) }), t("H {{value}}", { value: lengthLabel(b.h, unit) })];
        return (
          <div
            className="pointer-events-none absolute"
            style={pageBox(b.x, b.y, 0, 0)}
          >
            <div className="absolute bottom-1 left-0 whitespace-nowrap rounded-sm bg-neutral-900/90 px-1.5 py-1 text-[10px] leading-3 text-white tabular-nums">
              {rows.map((r) => <div key={r}>{r}</div>)}
            </div>
          </div>
        );
      })()}
      {/* The smart guide: a segment along the line that was caught, running
          from the moving box to the far end of what it lined up with — so the
          indicator names the thing you aligned to, not just the coordinate.
          Points are master-space at the master's own bleed; BLEED_SHIFT
          re-bases them to the live bleed the way hittestLayers does.
          Its 1px thickness is INLINE, not a `w-px` class: this element also
          carries an inline `width`/`height` for its length, and an inline
          declaration beats a class — which is why the old full-page version
          of this line was `width: 0` and never drew. */}
      {snap.x && (
        <div
          className={`pointer-events-none absolute ${snapColor(snap.x)}`}
          style={{
            left: `${((snap.x.at + BLEED_SHIFT) / PAGE.w) * 100}%`,
            top: `${((snap.x.from + BLEED_SHIFT) / PAGE.h) * 100}%`,
            height: `${((snap.x.to - snap.x.from) / PAGE.h) * 100}%`,
            width: 1,
          }}
        />
      )}
      {snap.y && (
        <div
          className={`pointer-events-none absolute ${snapColor(snap.y)}`}
          style={{
            left: `${((snap.y.from + BLEED_SHIFT) / PAGE.w) * 100}%`,
            top: `${((snap.y.at + BLEED_SHIFT) / PAGE.h) * 100}%`,
            width: `${((snap.y.to - snap.y.from) / PAGE.w) * 100}%`,
            height: 1,
          }}
        />
      )}
      {groupBox && (
        <div
          className="pointer-events-none absolute border border-dashed border-slate-500"
          style={pageBox(groupBox.x, groupBox.y, groupBox.w, groupBox.h, GROUP_PAD)}
        >
          <span className="absolute -top-5 left-0 rounded-sm bg-info-soft px-1 text-[10px] font-medium leading-4 text-info-text">
            {t("{{count}} layer", { count: selBoxes.length })}
          </span>
        </div>
      )}
      {frames.map((b) => (
        <div key={b.id} aria-hidden="true" className="pointer-events-none absolute"
          style={pageBox(b.x, b.y, b.w, b.h, SEL_PAD)}>
          <div data-layer-frame={b.id} data-layer-hover={b === hoverBox ? b.id : undefined}>
            <svg width="100%" height="100%" className="absolute overflow-visible" fill="none">
              <rect width="100%" height="100%" stroke="currentColor" shapeRendering="crispEdges" />
            </svg>
            {b !== hoverBox && !b.locked && !editing && HANDLES.map((h) => (
              <span
                key={h.key} data-resize-handle={h.key}
                title={t("Drag to resize (shift: keep proportions)")}
                className={`pointer-events-auto absolute grid size-[10px] -translate-1/2 touch-none place-items-center before:rounded-[2px] before:border before:border-slate-600 before:bg-white before:shadow-xs ${h.cls}`}
                // The lift already picked on touch; a mouse resize mustn't pick.
                onClick={(e) => e.stopPropagation()}
                {...press.tick(b.id, h.handle)}
              />
            ))}
          </div>
        </div>
      ))}
      </>}
      {!editing && selBoxes.length > 0 && (
        <CanvasPositionControls container={pageElement.current?.closest('[data-slot="preview-pane"]')}
          boxes={selBoxes} layers={layers} onDrag={onDrag} onResize={onResize}
          snapEnabled={snapEnabled} onSnapEnabled={setSnapEnabled} snap={snap} />
      )}
      {/* The same native field owns typing and history in every mode. */}
      {editing && editLayer?.kind === "text" && editBox && canvasRender && (() => {
        const layer = editLayer;
        const b = editBox;
        const fontCss = layer.fontFamily ? labelFontCss(layer.fontFamily) : canvasRender.fontCss;
        const apply = (lines: TextLine[]) => {
          onEditText(editing, lines, !edited.current);
          edited.current = true;
        };
        const close = () => setEditing(null);
        const tabOut = () => {
          if (!onTabOut?.(editing)) return false;
          close();
          return true;
        };
        const field = usesRichText(layer) ? (
            <InPlaceRichField
              key={editing}
              layer={layer}
              fontCss={fontCss}
              proof={canvasRender.drawAssets.proof}
              fontFamily={fontFamily}
              onEditType={onEditType && ((patch) => {
                if (onEditType(editing, patch, !edited.current)) edited.current = true;
              })}
              box={b}
              point={surface ? undefined : startPoint}
              onTabOut={tabOut}
              onApply={apply}
              onUppercase={(uppercase) => {
                onEditUppercase(editing, uppercase, !edited.current);
                edited.current = true;
              }}
              onClose={close}
              fieldRef={sessionRef}
              toolbarRef={toolbarRef}
              onOpenProperties={onOpenProperties}
            />
        ) : (
          <InPlacePlainField
            key={editing}
            layer={layer}
            fontCss={fontCss}
            proof={canvasRender.drawAssets.proof}
            box={b}
            measure={canvasRender.m}
            toolbarRef={toolbarRef}
            onTabOut={tabOut}
            onApply={apply}
            onClose={close}
            fieldRef={sessionRef}
          />
        );
        return surface ? (
          <SurfaceField key={editing} surface={surface} box={b} fieldRef={sessionRef}
            point={layer.input === "number" ? undefined : startPoint} rotated={layer.rotation === 90}>
            {field}
          </SurfaceField>
        ) : field;
      })()}
    </div>
  );
});
