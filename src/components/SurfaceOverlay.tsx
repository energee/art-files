import { useLayoutEffect, useRef, useState, type PointerEventHandler } from "react";
import type { LayerBox } from "@/hittestLayers";
import { useTranslation } from "@/i18n";
import { BLEED_SHIFT, PAGE } from "@/layout";
import type { Box } from "@/model/place";
import type { ResizeHandle } from "@/model/edit";
import { lengthLabel, type LengthUnit } from "@/rulers";
import type { EditSurface } from "@/surface";
import { HANDLES, type SnapLines } from "./previewOverlay";
import { surfaceFrame, surfaceLine } from "./surfaceOverlayGeometry";

type SurfaceGuide = { axis: "x" | "y"; point: number; manual?: boolean };

interface SurfacePress {
  snap: SnapLines;
  readout: { id: string; moved: { dx: number; dy: number } | null } | null;
  tick: (id: string, handle: ResizeHandle) => {
    onPointerDown: PointerEventHandler<HTMLSpanElement>;
    onPointerMove: PointerEventHandler<HTMLSpanElement>;
    onPointerUp: PointerEventHandler<HTMLSpanElement>;
    onPointerCancel: PointerEventHandler<HTMLSpanElement>;
  };
}

type Props = {
  surface: EditSurface;
  frames: readonly LayerBox[];
  hoverBox: LayerBox | null | undefined;
  groupBox: Box | null | undefined;
  editing: string | null;
  press: SurfacePress;
  boxesById: ReadonlyMap<string, LayerBox>;
  unit: LengthUnit;
  /** Live PAGE coordinates (unlike snap marks, already rebased for bleed). */
  guides?: readonly SurfaceGuide[];
};

/** Only grips take pointer events. All other ink is transparent to the
 * scene's orbit/pan and sheet presses, including on partly hidden labels. */
export function SurfaceOverlay({ surface, frames, hoverBox, groupBox, editing, press, boxesById, unit, guides }: Props) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const elements = useRef(new Map<string, SVGPathElement | HTMLSpanElement | HTMLDivElement>());
  const [copies, setCopies] = useState(() => surface.projection?.copies ?? 0);
  const remember = (key: string) => (element: SVGPathElement | HTMLSpanElement | HTMLDivElement | null) => {
    if (element) elements.current.set(key, element);
    else elements.current.delete(key);
  };
  const { snap, readout } = press;
  const measured = readout && boxesById.get(readout.id);
  let rows: string[] = [];
  if (readout && measured) {
    rows = readout.moved
      ? [t("X {{value}}", { value: lengthLabel(readout.moved.dx, unit) }), t("Y {{value}}", { value: lengthLabel(readout.moved.dy, unit) })]
      : [t("W {{value}}", { value: lengthLabel(measured.w, unit) }), t("H {{value}}", { value: lengthLabel(measured.h, unit) })];
  }

  useLayoutEffect(() => {
    const host = root.current!;
    const draw = () => {
      const projection = surface.projection;
      const count = projection?.copies ?? 0;
      if (count !== copies) setCopies(count);
      // Zero copies already removes every grip. Changing display here would
      // resize the observer's own target when the first projection arrives.
      if (!projection) return;
      // project() returns client pixels; the viewport may be offset by the
      // sidebar, pane chrome, scrolling, or the comparison split.
      const rect = host.getBoundingClientRect();
      const origin = { x: rect.left, y: rect.top };
      const path = (key: string, d: string) => elements.current.get(key)?.setAttribute("d", d);
      const place = (key: string, x: number, y: number, copy: number) => {
        const element = elements.current.get(key);
        if (!element) return;
        const point = projection.project(x, y, copy);
        element.style.visibility = point ? "visible" : "hidden";
        if (point) {
          element.style.left = `${point.x - origin.x}px`;
          element.style.top = `${point.y - origin.y}px`;
        }
      };
      for (let copy = 0; copy < copies; copy++) {
        for (const box of frames) {
          const key = `${copy}:frame:${box.id}`;
          path(key, surfaceFrame(projection, copy, box, origin));
          if (box !== hoverBox && !box.locked && !editing) {
            for (const h of HANDLES) place(`${key}:${h.key}`, box.x + box.w * (h.handle.hx + 1) / 2, box.y + box.h * (h.handle.hy + 1) / 2, copy);
          }
        }
        if (groupBox) {
          path(`${copy}:group`, surfaceFrame(projection, copy, groupBox, origin));
          place(`${copy}:count`, groupBox.x, groupBox.y, copy);
        }
        for (const axis of ["x", "y"] as const) {
          const mark = snap[axis];
          if (!mark) continue;
          const at = mark.at + BLEED_SHIFT, from = mark.from + BLEED_SHIFT, to = mark.to + BLEED_SHIFT;
          path(`${copy}:snap:${axis}`, surfaceLine(projection, copy,
            axis === "x" ? { x: at, y: from } : { x: from, y: at },
            axis === "x" ? { x: at, y: to } : { x: to, y: at }, origin));
        }
        guides?.forEach((guide, i) => {
          path(`${copy}:guide:${i}`, surfaceLine(projection, copy,
            guide.axis === "x" ? { x: guide.point, y: 0 } : { x: 0, y: guide.point },
            guide.axis === "x" ? { x: guide.point, y: PAGE.h } : { x: PAGE.w, y: guide.point }, origin));
        });
        if (measured) place(`${copy}:readout`, measured.x, measured.y, copy);
      }
    };
    const unsubscribe = surface.subscribe(draw);
    const resize = new ResizeObserver(draw);
    resize.observe(host);
    window.addEventListener("scroll", draw, true);
    draw();
    return () => {
      unsubscribe();
      resize.disconnect();
      window.removeEventListener("scroll", draw, true);
    };
  }, [surface, copies, frames, hoverBox, groupBox, editing, snap, guides, measured]);

  return (
    <div ref={root} data-slot="surface-overlay" aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      {Array.from({ length: copies }, (_, copy) => (
        <div key={copy} data-surface-copy={copy} className="pointer-events-none absolute inset-0">
          <svg width="100%" height="100%" className="absolute overflow-visible" fill="none" strokeWidth={1}>
            {guides?.map((guide, i) => <path key={`guide:${i}`} ref={remember(`${copy}:guide:${i}`)} data-guide={guide.axis} data-manual-guide={guide.manual || undefined} stroke="var(--info)" strokeDasharray={guide.manual ? undefined : "4 3"} />)}
            {(["x", "y"] as const).map((axis) => snap[axis] && <path key={axis} ref={remember(`${copy}:snap:${axis}`)} data-snap-axis={axis} stroke={snap[axis].guide ? "var(--info)" : "var(--primary)"} />)}
            {groupBox && <path ref={remember(`${copy}:group`)} stroke="#717b89" strokeDasharray="4 3" />}
          </svg>
          {groupBox && <span ref={remember(`${copy}:count`)} className="absolute -translate-y-full rounded-sm bg-info-soft px-1 text-[10px] font-medium leading-4 text-info-text">{t("{{count}} layer", { count: frames.filter((box) => box !== hoverBox).length })}</span>}
          {frames.map((box) => (
            <div key={box.id} data-layer-frame={box.id} data-layer-hover={box === hoverBox ? box.id : undefined}
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", scale: "none", boxShadow: "none" }}>
              <svg width="100%" height="100%" className="absolute overflow-visible" fill="none">
                <path ref={remember(`${copy}:frame:${box.id}`)} stroke="currentColor" />
              </svg>
              {box !== hoverBox && !box.locked && !editing && HANDLES.map((h) => {
                const handlers = press.tick(box.id, h.handle);
                return <span key={h.key} ref={remember(`${copy}:frame:${box.id}:${h.key}`)} data-resize-handle={h.key}
                  title={t("Drag to resize (shift: keep proportions)")}
                  className={`pointer-events-auto absolute grid size-[10px] -translate-1/2 touch-none place-items-center before:rounded-[2px] before:border before:border-slate-600 before:bg-white before:shadow-xs ${h.cls}`}
                  onClick={(event) => event.stopPropagation()} {...handlers}
                  onPointerDown={(event) => { surface.copy = copy; handlers.onPointerDown(event); }} />;
              })}
            </div>
          ))}
          {measured && <div ref={remember(`${copy}:readout`)} className="pointer-events-none absolute">
            <div className="absolute bottom-1 left-0 whitespace-nowrap rounded-sm bg-neutral-900/90 px-1.5 py-1 text-[10px] leading-3 text-white tabular-nums">
              {rows.map((row) => <div key={row}>{row}</div>)}
            </div>
          </div>}
        </div>
      ))}
    </div>
  );
}
