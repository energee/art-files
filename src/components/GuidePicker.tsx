// GuidePicker.tsx — the "Anchor to guide" overlay. While picking it replaces
// the ruler controls over the preview pane: every built-in and custom guide on
// the requested axes is a hit strip, hovering or focusing one previews the
// suggested edge, and a strip of three edge buttons chooses another. It only
// reports targets (onPreview / onChoose); useGuideAnchors writes the layers.
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical,
  AlignStartHorizontal, AlignStartVertical, List, X, type LucideIcon,
} from "lucide-react";
import { useTranslation } from "@/i18n";
import { ART, BLEED_SHIFT, PAGE } from "@/layout";
import type { GuideTarget } from "@/model/guideAnchor";
import { anchorFraction, type GuideLines } from "@/model/position";
import { guidePositionLabel, pointToScreen, type GuideAxis, type LengthUnit, type ManualGuide } from "@/rulers";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

export interface GuidePickerState {
  axes: readonly GuideAxis[];
  guides: GuideLines;
  onPreview: (target: GuideTarget | null) => void;
  onChoose: (target: GuideTarget) => void;
  onCancel: () => void;
}

interface Geometry {
  width: number;
  height: number;
  paneLeft: number;
  paneTop: number;
  pageLeft: number;
  pageTop: number;
  pageWidth: number;
  pageHeight: number;
}

interface PickLine {
  key: string;
  label: string;
  position?: string;
  target: GuideTarget;
  screen: number;
}

const clamp = (value: number, size: number, extent: number, inset = 8) =>
  Math.max(inset, Math.min(value, extent - size - inset));

/** Custom lines use the nearest trim edge or midpoint, independent of zoom and bleed. */
function suggestedTarget(guide: ManualGuide): GuideTarget {
  const line = { id: guide.id, point: guide.point - BLEED_SHIFT };
  if (guide.axis === "x") {
    const x = (guide.point - ART.x) / ART.w;
    return { axis: "x", line, edge: x < 0.25 ? "left" : x > 0.75 ? "right" : "center" };
  }
  const y = (guide.point - ART.y) / ART.h;
  return { axis: "y", line, edge: y < 0.25 ? "top" : y > 0.75 ? "bottom" : "middle" };
}

/** Each icon including its margins takes a third of the strip. Put the
 *  suggested icon's centre (1/6, 1/2 or 5/6) under the pointer. */
function buttonOffset(point: number, extent: number, anchor = 0.5) {
  const percent = (0.5 + 2 * anchor) * 100 / 3;
  return `clamp(0px, ${point}px - ${percent}%, ${extent}px - 100%)`;
}

/** This replaces ruler controls while picking: manual guides stay immutable,
 *  and the full pane catches input before it can move the layer underneath. */
export function GuidePicker({ picker, manual, unit, geometry }: {
  picker: GuidePickerState;
  manual: readonly ManualGuide[];
  unit: LengthUnit;
  geometry: Geometry;
}) {
  const { t } = useTranslation();
  const overlayRef = useRef<HTMLDivElement>(null);
  const suggestedRef = useRef<HTMLButtonElement>(null);
  const previewing = useRef<string | null>(null);
  const [active, setActive] = useState<{ key: string; x: number; y: number; focus: boolean } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const lines: PickLine[] = [];
  const add = (key: string, label: string, target: GuideTarget, pagePoint: number, position?: string) => {
    if (!picker.axes.includes(target.axis)) return;
    const vertical = target.axis === "x";
    lines.push({ key, label, target, position, screen: pointToScreen(pagePoint,
      vertical ? geometry.pageLeft : geometry.pageTop,
      vertical ? geometry.pageWidth : geometry.pageHeight,
      vertical ? PAGE.w : PAGE.h) });
  };
  const { guides } = picker;
  add("left", t("Left guide"), { axis: "x", line: "left", edge: "left" }, guides.left + BLEED_SHIFT);
  add("center", t("Center guide"), { axis: "x", line: "center", edge: "center" }, guides.center + BLEED_SHIFT);
  add("right", t("Right guide"), { axis: "x", line: "right", edge: "right" }, guides.right + BLEED_SHIFT);
  add("top", t("Top guide"), { axis: "y", line: "top", edge: "top" }, guides.top + BLEED_SHIFT);
  add("middle", t("Middle guide"), { axis: "y", line: "middle", edge: "middle" }, (guides.top + guides.bottom) / 2 + BLEED_SHIFT);
  add("bottom", t("Bottom guide"), { axis: "y", line: "bottom", edge: "bottom" }, guides.bottom + BLEED_SHIFT);
  for (const guide of manual) {
    const position = guidePositionLabel(guide.axis, guide.point, unit);
    add(`custom-${guide.id}`, t(guide.axis === "x" ? "Vertical guide at {{position}}" : "Horizontal guide at {{position}}", { position }),
      suggestedTarget(guide), guide.point, position);
  }
  const chosenLine = lines.find((line) => line.key === active?.key);
  const target = chosenLine?.target;
  const verticalGuide = target?.axis === "x";
  const suggested = target && anchorFraction(target.edge);
  const options: { label: string; icon: LucideIcon; target: GuideTarget }[] = [];
  if (target?.axis === "x") {
    options.push(
      { label: t("Left"), icon: AlignStartVertical, target: { ...target, edge: "left" } },
      { label: t("Center"), icon: AlignCenterVertical, target: { ...target, edge: "center" } },
      { label: t("Right"), icon: AlignEndVertical, target: { ...target, edge: "right" } },
    );
  } else if (target?.axis === "y") {
    options.push(
      { label: t("Top"), icon: AlignStartHorizontal, target: { ...target, edge: "top" } },
      { label: t("Middle"), icon: AlignCenterHorizontal, target: { ...target, edge: "middle" } },
      { label: t("Bottom"), icon: AlignEndHorizontal, target: { ...target, edge: "bottom" } },
    );
  }

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    overlay.focus();
    // Pane zoom uses a native listener, which runs before React's bubbling
    // wheel handler. Stop it here without preventing the guide list scrolling,
    // but cancel a ctrl wheel (a pinch): with the pane's handler skipped,
    // nothing else stops the browser zooming the whole page.
    const stopWheel = (event: WheelEvent) => {
      event.stopPropagation();
      if (event.ctrlKey) event.preventDefault();
    };
    overlay.addEventListener("wheel", stopWheel, { passive: false });
    return () => overlay.removeEventListener("wheel", stopWheel);
  }, []);
  useLayoutEffect(() => {
    if (active?.focus) suggestedRef.current?.focus();
  }, [active]);

  function preview(line: PickLine | null, option = line?.target) {
    // Opening the strip under the pointer also enters its suggested button.
    // Don't render the same layer preview twice.
    const next = line && option ? `${line.key}:${option.edge}` : null;
    if (previewing.current === next) return;
    previewing.current = next;
    picker.onPreview(option ?? null);
  }

  function open(line: PickLine, event?: Pick<PointerEvent<HTMLElement>, "clientX" | "clientY">, focus = false) {
    preview(line);
    setShowAll(false);
    const vertical = line.target.axis === "x";
    const x = event ? event.clientX - geometry.paneLeft : vertical ? line.screen : geometry.width / 2;
    const y = event ? event.clientY - geometry.paneTop : vertical ? geometry.height / 2 : line.screen;
    setActive({ key: line.key, x, y, focus });
  }

  function leave(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === "touch" || event.currentTarget.contains(document.activeElement)) return;
    const next = event.relatedTarget;
    if (next instanceof Element && next.closest("[data-picker-hit], [data-slot=guide-edge-picker]")) return;
    preview(null);
  }

  return (
    <div ref={overlayRef} data-slot="guide-picker" data-guide-control tabIndex={-1}
      role="dialog" aria-label={t("Anchor to guide")}
      className="pointer-events-auto absolute inset-0 z-30 overflow-hidden outline-none"
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onPointerMove={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onWheel={(event) => event.stopPropagation()}
      onBlur={(event) => {
        if (!event.relatedTarget?.closest("[data-picker-hit], [data-slot=guide-edge-picker]")) preview(null);
      }}
      onKeyDown={(event) => {
        // Escape belongs to useGuideAnchors.ts, which also restores the focus,
        // and the ⌘/Ctrl/Alt shortcuts (Undo, Save, the panels) to the editor.
        // Only bare keys, which would act on the canvas underneath, stop here.
        if (event.key === "Escape" || event.metaKey || event.ctrlKey || event.altKey) return;
        event.stopPropagation();
        if (event.key !== "Tab") return;
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const next = event.shiftKey ? buttons.at(-1) : buttons[0];
        const end = event.shiftKey ? buttons[0] : buttons.at(-1);
        if (document.activeElement === end || document.activeElement === event.currentTarget) {
          event.preventDefault();
          next?.focus();
        }
      }}>
      <svg width={geometry.width} height={geometry.height} className="pointer-events-none absolute inset-0" aria-hidden="true">
        {lines.map((line) => {
          const vertical = line.target.axis === "x";
          return <line key={line.key} data-picker-line={line.key}
            x1={vertical ? line.screen : 0} x2={vertical ? line.screen : geometry.width}
            y1={vertical ? 0 : line.screen} y2={vertical ? geometry.height : line.screen}
            className={cn("stroke-primary", active?.key === line.key ? "[stroke-width:3]" : "[stroke-width:1.5] [stroke-dasharray:5_3]")} />;
        })}
      </svg>
      {lines.map((line) => {
        const vertical = line.target.axis === "x";
        const extent = vertical ? geometry.width : geometry.height;
        if (line.screen < 0 || line.screen > extent) return null; // Still in All guides.
        const start = clamp(line.screen - 12, 24, extent, 0);
        const labelWidth = Math.min(136, geometry.width / 3 - 8);
        return <button key={line.key} type="button" data-guide-control data-picker-hit={line.key}
          aria-label={line.label} aria-expanded={active?.key === line.key}
          className={cn("group absolute cursor-pointer outline-none hover:bg-primary/10 focus-visible:bg-primary/15 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring touch:touch-manipulation",
            vertical ? "top-0 bottom-0 w-[24px]" : "left-0 right-0 h-[24px]")}
          style={vertical ? { left: start } : { top: start }}
          onPointerEnter={(event) => { if (event.pointerType !== "touch") open(line, event); }}
          onPointerLeave={leave}
          onFocus={() => open(line)}
          onClick={(event) => open(line, event.detail ? event : undefined, !event.detail)}>
          {/* Custom guides can coincide with a margin or centre line. Give
              their coordinates a separate row or the opposite end of the line. */}
          <span className={cn("pointer-events-none absolute flex justify-center",
            vertical ? "top-2" : "left-2 top-1/2 -translate-y-1/2",
            vertical && geometry.width < 560 && "top-[52px]",
            vertical && line.position && "mt-8",
            !vertical && line.position && "right-2 left-auto",
            !vertical && geometry.pageLeft < 110 && line.screen > 28 && "top-2 -translate-y-full")}
            style={vertical ? { width: labelWidth, left: clamp(line.screen - labelWidth / 2, labelWidth, geometry.width) - start } : undefined}>
            <span className="pointer-events-auto max-w-36 truncate rounded border border-primary bg-background px-1.5 py-1 text-xs text-foreground shadow-sm">
              {line.position ?? line.label}
            </span>
          </span>
        </button>;
      })}

      <div className="absolute bottom-2 left-2 flex max-h-[calc(100%_-_64px)] max-w-[calc(100%_-_16px)] flex-col-reverse items-start gap-1">
        <Button variant="secondary" size="sm" className="shadow-md" aria-expanded={showAll} onClick={() => {
          preview(null); setActive(null); setShowAll(!showAll);
        }}>
          <List data-icon="inline-start" aria-hidden="true" />{t("All guides")}
        </Button>
        {showAll && <div role="group" aria-label={t("All guides")} className="flex min-h-0 max-w-full flex-col gap-1 overflow-y-auto rounded-lg border bg-popover p-1 shadow-md">
          {lines.map((line) => <Button key={line.key} variant="ghost" size="sm"
            className="shrink-0 justify-start" onClick={() => open(line, undefined, true)}>{line.label}</Button>)}
        </div>}
      </div>

      {active && chosenLine && <div data-slot="guide-edge-picker" data-guide-control
        role="group" aria-label={chosenLine.label}
        className={cn("absolute top-0 left-0 flex w-max", !verticalGuide && "flex-col")}
        style={{ transform: `translate(
          ${buttonOffset(active.x, geometry.width, verticalGuide ? suggested : undefined)},
          ${buttonOffset(active.y, geometry.height, verticalGuide ? undefined : suggested)}
        )` }}
        onPointerLeave={leave}>
        {options.map(({ label, icon: Icon, target }) => (
          <Button key={target.edge} ref={target.edge === chosenLine.target.edge ? suggestedRef : undefined}
            variant="secondary" size="icon-lg" aria-label={label} title={label}
            className="m-0.5 shadow-md ring-1 ring-border hover:ring-2 hover:ring-primary"
            onPointerEnter={() => preview(chosenLine, target)}
            onFocus={() => preview(chosenLine, target)}
            onClick={() => picker.onChoose(target)}>
            <Icon aria-hidden="true" />
          </Button>
        ))}
      </div>}
      <Button variant="secondary" size="icon-lg" className="absolute top-2 right-2 shadow-md"
        aria-label={t("Cancel")} title={t("Cancel")} onClick={picker.onCancel}>
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
