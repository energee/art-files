// Rulers.tsx — fixed screen-space rulers and preview-only layout/manual guides
// registered to the transformed 2D PDF page. Guides is one switch for every
// guide kind here (margin, center, manual) and for creating new ones; a manual
// guide is removed from the × that appears in the ruler when its handle is
// hovered or selected (pressed or tabbed to, so a tap shows it on touch), by
// dragging it back into a ruler, or with Delete while focused. All of that is
// session view state; the settings popover's margin inset is the exception —
// it writes the master's guides, so it sits locked under a "Master" heading.
import {
  memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type MouseEvent, type PointerEvent, type RefObject,
} from "react";
import { useTranslation } from "@/i18n";
import { ART, PAGE } from "@/layout";
import {
  clampMargin, layoutGuides, pointToScreen, pointToUnit, RULER_SIZE, rulerTicks, screenToPoint,
  unitToPoint, VERTICAL_LABEL_GAP, withCornerClear,
  type GuideAxis, type ManualGuide, type LengthUnit,
} from "@/rulers";
import { cn } from "@/lib/utils";
import { decimalsOf } from "@/numeric";
import type { PreviewCompareHandle } from "@/components/PreviewCompare";
import type { LiveView } from "@/useZoomPan";
import { ScrubField } from "@/components/ScrubField";
import { Label } from "@/components/ui/label";
import {
  Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger,
} from "@/components/ui/popover";
import { RulerUnitPicker } from "@/components/RulerUnitPicker";
import { Lock, LockOpen } from "lucide-react";

/** The manual-guide × (px) — sits centred in the ruler's thickness. */
const REMOVE_SIZE = 14;
const MARGIN_STROKE = "stroke-cyan-500/70";
const CENTER_STROKE = "stroke-cyan-400/80 [stroke-dasharray:4_3]";

interface Geometry {
  width: number;
  height: number;
  paneLeft: number;
  paneTop: number;
  /** The pane's border: the view's origin sits inside it, the rects outside. */
  borderLeft: number;
  borderTop: number;
  pageLeft: number;
  pageTop: number;
  pageWidth: number;
  pageHeight: number;
  /** The white-ink divider's grip, in the same frame as the page; null when
   *  the sheet has none. The guides leave a hole there. */
  grip: { left: number; top: number; width: number; height: number } | null;
}

/** `pulled`: the pointer has left the rulers for the page at least once, so
 *  releasing back over a ruler is a cancelled drag rather than a click. */
type Drag = { axis: GuideAxis; id?: number; point: number; pulled?: boolean };

/** The margin inset's typing and nudge step per unit. Its decimals are what
 *  the field shows, as for every NumberRoot. */
const MARGIN_STEP: Record<LengthUnit, number> = { in: 0.125, mm: 0.5, pt: 1, px: 25 };

/** The compact form inside the ruler-corner settings popover: guide
 *  buttons and the app's length unit (saved per operator, shared with View →
 *  Units), then the master's margin inset. */
function RulerSettings(props: {
  unit: LengthUnit;
  onUnitChange: (unit: LengthUnit) => void;
  marginPt: number;
  onMarginChange: (points: number) => void;
  onAddManual: (axis: GuideAxis, point: number) => void;
  /** Guides is on: with it off a new guide would be invisible yet still snap. */
  canAdd: boolean;
}) {
  const { t } = useTranslation();
  const { unit, onUnitChange, marginPt, onMarginChange, canAdd } = props;
  // The inset is master geometry, unlike everything else here: locked each
  // time the popover opens (the popover unmounts on close), behind a lock
  // button shaped like LayerList's per-layer Lock toggle.
  const [marginLocked, setMarginLocked] = useState(true);
  const marginValue = pointToUnit(marginPt, 0, unit);
  const marginMax = pointToUnit(Math.min(ART.w, ART.h) / 2, 0, unit);


  return (
    <div className="flex flex-col gap-2.5">
      <button type="button" className="text-xs disabled:opacity-50" disabled={!canAdd} onClick={() => props.onAddManual("x", PAGE.w / 2)}>{t("Add vertical guide")}</button>
      <button type="button" className="text-xs disabled:opacity-50" disabled={!canAdd} onClick={() => props.onAddManual("y", PAGE.h / 2)}>{t("Add horizontal guide")}</button>
      <RulerUnitPicker unit={unit} onUnitChange={onUnitChange} />
      <div className="flex items-center justify-between">
        <Label className="text-xs text-muted-foreground">{t("Master")}</Label>
        <button type="button"
          onClick={() => setMarginLocked((locked) => !locked)}
          aria-label={t("Margin inset: locked")} aria-pressed={marginLocked}
          title={marginLocked ? t("Unlock to change the master's margin") : t("Unlocked")}
          className="grid size-5 place-items-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&>svg]:size-3">
          {marginLocked ? <Lock /> : <LockOpen />}
        </button>
      </div>
      {/* The inspector's numeric field, so the inset scrubs like every other
          number in the app and clamps/rounds the same way (NumberRoot). */}
      <ScrubField id="guide-margin" label={t("Margin inset")} unit={unit}
        value={Number(marginValue.toFixed(decimalsOf(MARGIN_STEP[unit])))}
        min={0} max={marginMax} step={MARGIN_STEP[unit]} disabled={marginLocked}
        onChange={(value) => onMarginChange(clampMargin(unitToPoint(value, 0, unit)))} />
    </div>
  );
}

/** The pointer's position on each ruler. Its own component so a pointer move
 *  repaints these two marks, not the tick strips (#728). Mounted only with the
 *  rulers, the one place the marks exist. The pane offset comes from the
 *  measured geometry rather than a fresh rect: re-measuring per move is a
 *  forced layout flush up to 120 times a second, and nothing can move the pane
 *  without a measure running anyway. */
function CursorMarkers({ paneRef, paneLeft, paneTop }: {
  paneRef: RefObject<HTMLDivElement | null>;
  paneLeft: number;
  paneTop: number;
}) {
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    const move = (event: globalThis.PointerEvent) =>
      setCursor({ x: event.clientX - paneLeft, y: event.clientY - paneTop });
    const leave = () => setCursor(null);
    pane.addEventListener("pointermove", move);
    pane.addEventListener("pointerleave", leave);
    return () => {
      pane.removeEventListener("pointermove", move);
      pane.removeEventListener("pointerleave", leave);
    };
  }, [paneRef, paneLeft, paneTop]);
  if (!cursor || cursor.x <= RULER_SIZE || cursor.y <= RULER_SIZE) return null;
  return (
    <>
      <path d={`M ${cursor.x - 3} 0 h 6 l -3 5 z`} className="fill-primary" />
      <path d={`M 0 ${cursor.y - 3} v 6 l 5 -3 z`} className="fill-primary" />
    </>
  );
}

/** Memoized, so typing in the inspector skips it (#605); App passes stable
 *  callbacks. A zoom or pan reaches it through `view`, not a render of App. */
export const Rulers = memo(function Rulers(props: {
  paneRef: RefObject<HTMLDivElement | null>;
  previewRef: RefObject<PreviewCompareHandle | null>;
  view: Pick<LiveView, "get" | "subscribe">;
  showRulers: boolean;
  unit: LengthUnit;
  onUnitChange: (unit: LengthUnit) => void;
  /** One switch for every guide kind — margin, center, manual — and for
   *  whether dragging off a ruler creates a new one. Decided once in App
   *  (it also gates the View menu), so nothing here re-derives it per kind. */
  showGuides: boolean;
  marginPt: number;
  onMarginChange: (points: number) => void;
  manual: readonly ManualGuide[];
  onAddManual: (axis: GuideAxis, point: number) => void;
  onMoveManual: (id: number, point: number) => void;
  onRemoveManual: (id: number) => void;
  /** Where a dragged guide should actually land: App snaps it to the layers,
   *  the master's guides and the other manual guides. Identity when nothing
   *  is in range. */
  onSnapGuide?: (axis: GuideAxis, point: number, id?: number) => number;
  /** Not read here: the ticks read PAGE, ART and OUTPUT_DPI, module state App
   *  sets from these two settings while rendering. Props so the memo
   *  re-renders when either changes. */
  bleedIn: number;
  dpi: number;
  /** Not read here either: the divider's position, so moving it re-measures
   *  the grip the guides are cut around. */
  split: number;
}) {
  const { t } = useTranslation();
  const guidesClip = useId();
  const {
    paneRef, previewRef, view, showRulers, unit, onUnitChange, showGuides,
    marginPt, onMarginChange, manual, onAddManual, onMoveManual, onRemoveManual,
    onSnapGuide,
  } = props;
  const transform = useSyncExternalStore(view.subscribe, view.get);
  // The last measure with the view taken out: the page's box at z=1, x=y=0
  // from the view's origin, so a zoom or pan is arithmetic on it (below).
  const [fitted, setFitted] = useState<Geometry | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const suppressClick = useRef(false);

  // Reads only refs, stable props and a state setter, so its identity is stable.
  const measure = useCallback(() => {
    const paneElement = paneRef.current;
    const pane = paneElement?.getBoundingClientRect();
    const page = previewRef.current?.getPageElement()?.getBoundingClientRect();
    if (!paneElement || !pane?.width || !pane.height || !page?.width || !page.height) return;
    const { z, x, y } = view.get();
    const grip = previewRef.current?.getPageElement()?.querySelector("[data-divider-grip]")
      ?.getBoundingClientRect();
    setFitted({
      width: pane.width,
      height: pane.height,
      paneLeft: pane.left,
      paneTop: pane.top,
      borderLeft: paneElement.clientLeft,
      borderTop: paneElement.clientTop,
      pageLeft: (page.left - pane.left - paneElement.clientLeft - x) / z,
      pageTop: (page.top - pane.top - paneElement.clientTop - y) / z,
      pageWidth: page.width / z,
      pageHeight: page.height / z,
      grip: grip?.width ? {
        left: (grip.left - pane.left - paneElement.clientLeft - x) / z,
        top: (grip.top - pane.top - paneElement.clientTop - y) / z,
        width: grip.width / z,
        height: grip.height / z,
      } : null,
    });
  }, [paneRef, previewRef, view]);

  // Observers cover pane/sidebar and responsive page resizing. Toggling the
  // rulers pads the page, which moves it without resizing it at its size cap.
  // The divider's grip moves with the split, inside the page, unobserved.
  useLayoutEffect(() => { measure(); }, [measure, showRulers, props.split]);
  useEffect(() => {
    const pane = paneRef.current;
    const page = previewRef.current?.getPageElement();
    if (!pane || !page) return;
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(page);
    return () => observer.disconnect();
  }, [measure, paneRef, previewRef]);

  // CSS transforms do not trigger ResizeObserver, and need not: the view
  // scales the fitted page about the origin, then offsets it.
  const geometry = useMemo(() => fitted && {
    ...fitted,
    pageLeft: fitted.borderLeft + transform.x + fitted.pageLeft * transform.z,
    pageTop: fitted.borderTop + transform.y + fitted.pageTop * transform.z,
    pageWidth: fitted.pageWidth * transform.z,
    pageHeight: fitted.pageHeight * transform.z,
    grip: fitted.grip && {
      left: fitted.borderLeft + transform.x + fitted.grip.left * transform.z,
      top: fitted.borderTop + transform.y + fitted.grip.top * transform.z,
      width: fitted.grip.width * transform.z,
      height: fitted.grip.height * transform.z,
    },
  }, [fitted, transform]);

  const horizontalTicks = useMemo(() => geometry && showRulers ? rulerTicks({
    visibleStart: RULER_SIZE,
    visibleEnd: geometry.width,
    frameStart: geometry.pageLeft,
    frameSize: geometry.pageWidth,
    pageSize: PAGE.w,
    origin: ART.x,
    unit,
  }) : [], [geometry, showRulers, unit]);
  const verticalTicks = useMemo(() => geometry && showRulers ? withCornerClear(rulerTicks({
    visibleStart: RULER_SIZE,
    visibleEnd: geometry.height,
    frameStart: geometry.pageTop,
    frameSize: geometry.pageHeight,
    pageSize: PAGE.h,
    origin: ART.y,
    unit,
  }), RULER_SIZE) : [], [geometry, showRulers, unit]);
  const locked = useMemo(() => layoutGuides(marginPt), [marginPt]);

  if (!geometry) return null;

  const xOf = (point: number) =>
    pointToScreen(point, geometry.pageLeft, geometry.pageWidth, PAGE.w);
  const yOf = (point: number) =>
    pointToScreen(point, geometry.pageTop, geometry.pageHeight, PAGE.h);
  const pointAt = (axis: GuideAxis, event: PointerEvent<HTMLElement>) => axis === "x"
    ? screenToPoint(event.clientX - geometry.paneLeft, geometry.pageLeft, geometry.pageWidth, PAGE.w)
    : screenToPoint(event.clientY - geometry.paneTop, geometry.pageTop, geometry.pageHeight, PAGE.h);
  const contentStart = showRulers ? RULER_SIZE : 0;
  const { grip } = geometry;
  const overRuler = (event: PointerEvent<HTMLElement>) => showRulers && (
    event.clientX - geometry.paneLeft <= RULER_SIZE
    || event.clientY - geometry.paneTop <= RULER_SIZE
  );

  function startNew(axis: GuideAxis, event: PointerEvent<HTMLDivElement>) {
    suppressClick.current = false;
    if (!showGuides || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ axis, point: pointAt(axis, event) });
  }

  function startExisting(guide: ManualGuide, event: PointerEvent<HTMLDivElement>) {
    suppressClick.current = false;
    if (event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ axis: guide.axis, id: guide.id, point: guide.point });
  }

  function moveDrag(event: PointerEvent<HTMLElement>) {
    if (!drag) return;
    const point = pointAt(drag.axis, event);
    setDrag({
      ...drag, point: onSnapGuide?.(drag.axis, point, drag.id) ?? point,
      pulled: drag.pulled || !overRuler(event),
    });
  }

  function endDrag(event: PointerEvent<HTMLElement>) {
    if (!drag) return;
    if (overRuler(event)) {
      if (drag.id !== undefined) onRemoveManual(drag.id);
      suppressClick.current = drag.id !== undefined || !!drag.pulled;
    } else {
      if (drag.id === undefined) onAddManual(drag.axis, drag.point);
      else onMoveManual(drag.id, drag.point);
      suppressClick.current = true;
    }
    setDrag(null);
  }

  function cancelDrag() {
    suppressClick.current = true;
    setDrag(null);
  }

  function onStripClick(event: MouseEvent) {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.stopPropagation();
  }

  const shownManual = showGuides ? manual : [];
  /** A guide line across its axis. `span: "pane"` (manual guides and the one
   *  being dragged) runs the full content box, stopping at the rulers;
   *  `span: "page"` (margin and centre) stops at the bleed page, 0..PAGE, so
   *  they don't cross the grey around the label. One shape for all four kinds,
   *  so a stroke or clipping change lands once. */
  const guideLine = (
    axis: GuideAxis, point: number, key: string, className: string, span: "page" | "pane" = "pane",
  ) => {
    const onPage = span === "page";
    if (axis === "x") {
      const [top, bottom] = onPage ? [yOf(0), yOf(PAGE.h)] : [contentStart, geometry.height];
      return <line key={key} x1={xOf(point)} x2={xOf(point)} y1={top} y2={bottom} className={className} />;
    }
    const [left, right] = onPage ? [xOf(0), xOf(PAGE.w)] : [contentStart, geometry.width];
    return <line key={key} x1={left} x2={right} y1={yOf(point)} y2={yOf(point)} className={className} />;
  };
  // The dragged guide is painted at its live point instead of its stored one;
  // a brand-new one (no id yet) is simply appended.
  const paintedManual = drag
    ? [...shownManual.filter((guide) => guide.id !== drag.id),
      { id: -1, axis: drag.axis, point: drag.point }]
    : shownManual;

  return (
    // The pane deselects on a click that misses the label sheet; this overlay
    // sits in the pane but is NOT pasteboard — dragging out a guide or hitting
    // a guide's remove button must not clear the selection.
    <div data-slot="rulers" className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
      <svg width={geometry.width} height={geometry.height} className="absolute inset-0" aria-hidden="true">
        {/* Guides are painted before the opaque rulers so lines stop cleanly
            at their edges even when the transformed page sits underneath.
            The divider's grip lives in that transformed sheet, which no
            z-index lifts above this overlay, so the guides skip its box
            (an even-odd hole) to leave it on top. */}
        {grip && (
          <clipPath id={guidesClip}>
            <path clipRule="evenodd" d={`M0 0H${geometry.width}V${geometry.height}H0Z`
              + `M${grip.left} ${grip.top}h${grip.width}v${grip.height}h-${grip.width}Z`} />
          </clipPath>
        )}
        <g clipPath={grip ? `url(#${guidesClip})` : undefined}>
          {showGuides && locked.verticalMargins.map((point, index) =>
            guideLine("x", point, `margin-x-${index}`, MARGIN_STROKE, "page"))}
          {showGuides && locked.horizontalMargins.map((point, index) =>
            guideLine("y", point, `margin-y-${index}`, MARGIN_STROKE, "page"))}
          {showGuides && guideLine("x", locked.center, "center-x", CENTER_STROKE, "page")}
          {showGuides && guideLine("y", locked.middle, "center-y", CENTER_STROKE, "page")}
          {paintedManual.map((guide) =>
            guideLine(guide.axis, guide.point, `manual-${guide.id}`, "stroke-primary"))}
        </g>

        {showRulers && (
          <>
            {/* One continuous L-shaped surface. Separate stroked rectangles
                doubled the seams around the corner and made its trigger look
                like a small input pasted over the rulers. */}
            <rect width={geometry.width} height={RULER_SIZE} className="fill-sidebar" />
            <rect width={RULER_SIZE} height={geometry.height} className="fill-sidebar" />
            <line x1={0} x2={geometry.width} y1={RULER_SIZE} y2={RULER_SIZE}
              className="stroke-border" />
            <line x1={RULER_SIZE} x2={RULER_SIZE} y1={0} y2={geometry.height}
              className="stroke-border" />
            {horizontalTicks.map((tick) => (
              <g key={`x-${tick.value}`}>
                <line x1={tick.screen} x2={tick.screen} y1={tick.major ? 10 : 14}
                  y2={RULER_SIZE} className="stroke-muted-foreground" />
                {tick.label !== undefined && (
                  <text x={tick.screen + 2} y={8} className="fill-muted-foreground text-[8px]">
                    {tick.label}
                  </text>
                )}
              </g>
            ))}
            {verticalTicks.map((tick) => (
              <g key={`y-${tick.value}`}>
                <line x1={tick.major ? 10 : 14} x2={RULER_SIZE}
                  y1={tick.screen} y2={tick.screen} className="stroke-muted-foreground" />
                {tick.label !== undefined && (
                  <text transform={`translate(8 ${tick.screen - VERTICAL_LABEL_GAP}) rotate(-90)`}
                    className="fill-muted-foreground text-[8px]">
                    {tick.label}
                  </text>
                )}
              </g>
            ))}
            <CursorMarkers paneRef={paneRef} paneLeft={geometry.paneLeft} paneTop={geometry.paneTop} />
          </>
        )}
      </svg>

      {/* Eight-pixel invisible handles make a one-pixel guide practical to
          grab without turning the whole overlay into a selection blocker.
          Each handle and its × share a `group` wrapper spanning the guide's
          full run, ruler included, so hovering anywhere along the guide
          reveals the × sitting in the ruler at the guide's own tick — and
          keyboard focus on the handle reveals it too. The × is inert until
          revealed: an invisible-but-clickable target in the ruler would
          delete a guide the moment someone dragged a new one out at the same
          spot. On a touch screen, which has no hover, the × always shows, its
          reach 44px along the ruler and only the ruler's width across it, so
          it never takes a press on the preview. The reach is sized from the
          × as drawn, 11.4px (size-3.5 at the 13px root), not REMOVE_SIZE:
          17px = ⌈(44 − 11.4) / 2⌉ along the ruler; across it, 3px is the ×'s
          offset from the ruler's outer edge, so the reach starts at that edge
          and stops short of the inner one. Two side effects are accepted:
          guides closer than about 28px have overlapping reaches (the later
          guide in DOM order wins), and a press in the ruler within about
          23px of a guide hits its × instead of starting a new guide. */}
      {shownManual.map((guide) => {
        const vertical = guide.axis === "x";
        const kind = t(vertical ? "Vertical" : "Horizontal");
        return (
          <div key={`hit-${guide.id}`}
            className={cn("group pointer-events-none absolute",
              vertical ? "top-0 bottom-0 w-0" : "left-0 right-0 h-0")}
            style={vertical ? { left: xOf(guide.point) } : { top: yOf(guide.point) }}>
            <div
              className={cn("pointer-events-auto absolute outline-none focus-visible:bg-primary/15",
                vertical
                  ? "left-0 bottom-0 w-2 -translate-x-1 cursor-col-resize"
                  : "top-0 right-0 h-2 -translate-y-1 cursor-row-resize")}
              style={vertical ? { top: contentStart } : { left: contentStart }}
              data-guide-control role="button" tabIndex={0}
              aria-label={t("{{kind}} manual guide; arrow keys move, Delete removes", { kind })}
              onPointerDown={(event) => startExisting(guide, event)}
              onKeyDown={(event) => {
                if (event.key === "Delete" || event.key === "Backspace") {
                  event.preventDefault(); event.stopPropagation(); onRemoveManual(guide.id);
                } else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
                  event.preventDefault(); event.stopPropagation();
                  const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
                  onMoveManual(guide.id, guide.point + (forward ? 1 : -1) * (event.shiftKey ? 10 : 1));
                }
              }}
              onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={cancelDrag}
            onClick={onStripClick} />
            <button type="button"
              data-guide-control aria-label={t("Remove {{kind}} manual guide", { kind: kind.toLowerCase() })} title={t("Remove guide")}
              onClick={() => onRemoveManual(guide.id)}
              className={cn(
                "absolute z-10 grid size-3.5 place-items-center rounded-sm bg-sidebar text-[10px] leading-none",
                "pointer-events-none text-muted-foreground opacity-0",
                "group-hover:pointer-events-auto group-hover:opacity-100",
                "group-focus-within:pointer-events-auto group-focus-within:opacity-100",
                "touch:pointer-events-auto touch:opacity-100 touch:after:absolute touch:after:content-['']",
                "hover:bg-destructive-soft hover:text-destructive-text focus-visible:ring-2 focus-visible:ring-ring",
                vertical
                  ? "left-0 -translate-x-1/2 touch:after:-inset-x-[17px] touch:after:-inset-y-[3px]"
                  : "top-0 -translate-y-1/2 touch:after:-inset-y-[17px] touch:after:-inset-x-[3px]")}
              style={vertical
                ? { top: (RULER_SIZE - REMOVE_SIZE) / 2 }
                : { left: (RULER_SIZE - REMOVE_SIZE) / 2 }}>
              ×
            </button>
          </div>
        );
      })}

      {showRulers && (
        <>
          {/* Sized from RULER_SIZE, not Tailwind literals that happen to
              match it: these strips have to stay flush with the painted
              rulers above, which read the constant. */}
          <div className={cn("pointer-events-auto absolute top-0 right-0",
              showGuides ? "cursor-row-resize" : "cursor-default")}
            style={{ left: RULER_SIZE, height: RULER_SIZE }}
            title={showGuides ? t("Drag down to create a horizontal guide") : t("Turn on Guides to add guides")}
            onPointerDown={(event) => startNew("y", event)}
            onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={cancelDrag}
            onClick={onStripClick} />
          <div className={cn("pointer-events-auto absolute bottom-0 left-0",
              showGuides ? "cursor-col-resize" : "cursor-default")}
            style={{ top: RULER_SIZE, width: RULER_SIZE }}
            title={showGuides ? t("Drag right to create a vertical guide") : t("Turn on Guides to add guides")}
            onPointerDown={(event) => startNew("x", event)}
            onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={cancelDrag}
            onClick={onStripClick} />
          <Popover>
            {/* On a touch screen the corner grows to a 44px target over the
                rulers' ends; the right and bottom padding keep the unit
                centred in the painted corner. */}
            <PopoverTrigger
              style={{ height: RULER_SIZE, width: RULER_SIZE }}
              className="pointer-events-auto absolute top-0 left-0 z-10 grid place-items-center rounded-none bg-transparent p-0 touch:min-h-tap touch:min-w-tap touch:pr-6 touch:pb-6 text-[8px] leading-none font-normal text-muted-foreground outline-none hover:bg-muted/70 touch:hover:bg-transparent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              title={t("Ruler settings ({{unit}})", { unit })} aria-label={t("Ruler settings, current unit {{unit}}", { unit })}>
              {unit}
            </PopoverTrigger>
            <PopoverContent align="start" side="bottom" className="w-80 gap-3">
              <PopoverHeader>
                <PopoverTitle>{t("Ruler settings")}</PopoverTitle>
              </PopoverHeader>
              <RulerSettings onAddManual={onAddManual} canAdd={showGuides} unit={unit} onUnitChange={onUnitChange}
                marginPt={marginPt} onMarginChange={onMarginChange} />
            </PopoverContent>
          </Popover>
        </>
      )}
    </div>
  );
});
