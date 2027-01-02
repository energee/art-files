// FloatingInspectorGrip.tsx — the desktop inspector's drag grip, and the
// effect that places the floating inspector beside the selection: it follows
// zoom and pan, holds still while hovered or in use, and stays where a drag
// or the arrow keys put it until Enter or a click resets it.
import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import { GripVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { constrain, paneBounds, toolbarPosition, type Position } from "./inspectorPlacement";
import type { LiveView } from "@/useZoomPan";
import type { EditSurface } from "@/surface";

export type InspectorAnchor = {
  pane: RefObject<HTMLDivElement | null>;
  page: () => HTMLDivElement | null;
  /** PAGE points, including bleed, just like the selection outline. */
  box?: { x: number; y: number; w: number; h: number };
  liveView: LiveView;
  surface?: EditSurface;
  layerId: string;
};

/** Positions the portal without re-rendering the inspector on every zoom or pointer move. */
export function FloatingInspectorGrip({ anchor }: { anchor: InspectorAnchor }) {
  const { t } = useTranslation();
  const instructions = useId();
  const grip = useRef<HTMLButtonElement>(null);
  const latest = useRef(anchor);
  const controller = useRef<{ update: (manual?: Position | null) => void; follow: () => void; position: Position } | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; start: Position; moved: boolean } | null>(null);

  useLayoutEffect(() => {
    latest.current = anchor;
    controller.current?.follow();
  }, [anchor]);

  useLayoutEffect(() => {
    const pane = anchor.pane.current;
    const sheet = grip.current?.closest<HTMLElement>('[data-slot="sheet-content"]');
    if (!sheet || !pane) return;
    let pinned = false;
    let hovering = false;
    let previousHeight = 0;
    let previousWidth = 0;
    // The pane size last written, as numbers: CSSOM rounds a fractional
    // length when read back, so the written style can't be compared.
    let previousPane = "";
    let frame: number | undefined;
    let observedPage: HTMLDivElement | null = null;
    const schedule = () => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        update();
      });
    };
    const observer = new ResizeObserver(schedule);
    // Keystrokes can resize the selection but must not move the fields under
    // the pointer or caret. Only measure then if a ResizeObserver, camera or
    // viewport event asks for it. Leave and focusout catch up with the box.
    const interacting = () => hovering || sheet.contains(document.activeElement);
    const follow = () => {
      if (latest.current.page() !== observedPage || (!pinned && !interacting())) update();
    };
    const update = (manual?: Position | null) => {
      const page = latest.current.page();
      if (page !== observedPage) {
        if (observedPage) observer.unobserve(observedPage);
        observedPage = page;
        if (page) observer.observe(page);
      }
      const bounds = paneBounds(pane);
      const maxWidth = `${bounds.right - bounds.left}px`;
      const maxHeight = `${bounds.bottom - bounds.top}px`;
      const paneSize = `${maxWidth} ${maxHeight}`;
      const paneResized = paneSize !== previousPane;
      if (paneResized) {
        previousPane = paneSize;
        sheet.style.maxWidth = maxWidth;
        sheet.style.setProperty("--inspector-max-width", maxWidth);
        sheet.style.maxHeight = maxHeight;
      }
      const toolsHeight = sheet.querySelector('[data-slot="inspector-tools"]')?.getBoundingClientRect().height ?? 0;
      sheet.style.setProperty("--inspector-body-height", `${Math.max(0, bounds.bottom - bounds.top - toolsHeight - 8)}px`);
      const { width, height } = sheet.getBoundingClientRect();
      const previous = controller.current?.position;
      if (manual !== undefined) pinned = !!manual;
      // Hold still during a scrub or edit, but reconsider the side when a panel
      // opens: the bar may fit above the selection while the full panel won't.
      const resized = paneResized || height !== previousHeight || width !== previousWidth;
      const next = manual === undefined && (pinned || (!resized && interacting())) ? previous : manual;
      const position = next ? constrain(next, bounds, width, height)
        : toolbarPosition(page?.getBoundingClientRect(), latest.current.box, bounds, width, height, latest.current.surface);
      previousHeight = height;
      previousWidth = width;
      controller.current = { update, position, follow };
      sheet.style.left = `${position.left}px`;
      sheet.style.top = `${position.top}px`;
      // A drag must not swap the grip and the panel under the pointer.
      if (!pinned) sheet.dataset.placement = position.placement;
    };
    const enter = () => { hovering = true; };
    const leave = () => { hovering = false; schedule(); };
    observer.observe(pane);
    observer.observe(sheet);
    // A camera change invalidates a stationary inspector's relationship to the
    // selection, even if a button still has focus from the last click.
    const unsubscribe = (anchor.surface ?? anchor.liveView).subscribe(() => update(pinned ? undefined : null));
    update();
    sheet.addEventListener("pointerenter", enter);
    sheet.addEventListener("pointerleave", leave);
    sheet.addEventListener("focusout", schedule);
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    return () => {
      controller.current = null;
      drag.current = null;
      unsubscribe();
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      sheet.removeEventListener("pointerenter", enter);
      sheet.removeEventListener("pointerleave", leave);
      sheet.removeEventListener("focusout", schedule);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
      for (const property of ["top", "left", "max-height", "max-width", "--inspector-max-width", "--inspector-body-height"]) {
        sheet.style.removeProperty(property);
      }
      delete sheet.dataset.placement;
    };
  }, [anchor.pane, anchor.layerId, anchor.liveView, anchor.surface]);

  const hint = t("Drag to move. Use arrow keys to move, or press Enter to reset.");
  return <>
    <Button ref={grip} type="button" variant="ghost" size="icon-sm"
      className="cursor-grab touch-none active:cursor-grabbing"
      aria-label={t("Move inspector")} aria-describedby={instructions} title={hint}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary || !controller.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: controller.current.position, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId || e.buttons === 0) return;
        const dx = e.clientX - d.x, dy = e.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < 3) return;
        d.moved = true;
        controller.current?.update({ left: d.start.left + dx, top: d.start.top + dy, placement: "free" });
      }}
      onPointerCancel={() => { drag.current = null; }}
      onClick={(e) => {
        if (e.detail === 0 || !drag.current?.moved) controller.current?.update(null);
        drag.current = null;
      }}
      onKeyDown={(e) => {
        const position = controller.current?.position;
        if (!position || !e.key.startsWith("Arrow")) return;
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        controller.current?.update({ left: position.left + dx, top: position.top + dy, placement: "free" });
      }}>
      <GripVertical aria-hidden="true" />
    </Button>
    <span id={instructions} className="sr-only">{hint}</span>
  </>;
}
