import { useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
import { useTranslation } from "@/i18n";
import { ART } from "@/layout";
import { selectionBounds, type LayerBox } from "@/hittestLayers";
import type { Layer } from "@/model/layers";
import type { ResizeHandle } from "@/model/edit";
import { Button } from "./ui/button";
import type { GestureSnap, SnapLines } from "./previewOverlay";

const NUDGE_STEPS = [1, 0.1, 10];

type Props = {
  container?: Element | null;
  boxes: readonly LayerBox[];
  layers: readonly Layer[];
  onDrag: (id: string, dx: number, dy: number, first: boolean, snapping?: GestureSnap) => SnapLines;
  onResize: (id: string, handle: ResizeHandle, dx: number, dy: number, uniform: boolean, first: boolean, snapping?: GestureSnap) => SnapLines;
  snapEnabled: boolean;
  onSnapEnabled: (enabled: boolean) => void;
  snap: SnapLines;
};

/** Explicit alternatives to pointer modifiers. All transforms use the same
 * gesture patches and undo routing as a drag; locked members are not directly transformed. */
export function CanvasPositionControls({ container, boxes, layers, onDrag, onResize, snapEnabled, onSnapEnabled, snap }: Props) {
  const { t } = useTranslation();
  const [stepIndex, setStepIndex] = useState(0);
  const step = NUDGE_STEPS[stepIndex];
  const movable = boxes.filter(box => !box.locked);
  const bounds = selectionBounds(movable);
  const id = movable[0]?.id;
  const only = boxes.length === 1 && id ? layers.find(layer => layer.id === id) : undefined;
  const width = only && (only.kind !== "text" || only.rotation !== 90);
  const height = only && (only.kind !== "text" || only.rotation === 90);
  function move(dx: number, dy: number) {
    if (id) onDrag(id, dx, dy, true, { snap: false });
  }
  const directions = [
    { label: t("Move selection left"), icon: ArrowLeft, dx: -step, dy: 0 },
    { label: t("Move selection up"), icon: ArrowUp, dx: 0, dy: -step },
    { label: t("Move selection down"), icon: ArrowDown, dx: 0, dy: step },
    { label: t("Move selection right"), icon: ArrowRight, dx: step, dy: 0 },
  ];
  const content = (
    <div data-canvas-controls className="absolute bottom-2 left-8 max-h-[45dvh] max-w-[calc(100%_-_2.5rem)] overflow-y-auto overscroll-contain rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}>
      <details>
        <summary className="cursor-pointer rounded-sm px-1 py-1 text-xs touch:min-h-tap touch:py-3 focus-visible:outline focus-visible:outline-ring">
          {t("Position controls")} · {t("{{count}} layer", { count: boxes.length })}
        </summary>
        <div className="flex max-w-72 flex-col gap-2 p-1" role="group" aria-label={t("Position controls")}>
          <div className="flex flex-wrap items-center gap-1">
            <Button size="xs" variant="outline" aria-pressed={snapEnabled} onClick={() => onSnapEnabled(!snapEnabled)}>{t("Snapping")}</Button>
            <Button size="xs" variant="outline" title={t("Cycle nudge distance: 1, 0.1, 10 pt")}
              onClick={() => setStepIndex((stepIndex + 1) % NUDGE_STEPS.length)}>{t("Nudge: {{value}} pt", { value: step })}</Button>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {directions.map(({ label, icon: Icon, dx, dy }) => <Button key={label} size="icon-xs" variant="outline"
              disabled={!id} title={label} aria-label={label} onClick={() => move(dx, dy)}><Icon /></Button>)}
            <Button size="xs" variant="outline" disabled={!id} onClick={() => bounds && move(ART.x + ART.w / 2 - bounds.x - bounds.w / 2, 0)}>{t("Center horizontally")}</Button>
            <Button size="xs" variant="outline" disabled={!id} onClick={() => bounds && move(0, ART.y + ART.h / 2 - bounds.y - bounds.h / 2)}>{t("Center vertically")}</Button>
          </div>
          {only && <div className="flex flex-wrap gap-1">
            {(["width", "height"] as const).map(axis => (axis === "width" ? width : height) && [-1, 1].map(sign => {
              const dimension = axis === "width" ? t("Width") : t("Height");
              return <Button key={`${axis}${sign}`} size="xs" variant="outline"
                title={t("Change {{dimension}} by {{amount}} pt", { dimension, amount: sign * step })}
                aria-label={t("Change {{dimension}} by {{amount}} pt", { dimension, amount: sign * step })}
                onClick={() => onResize(only.id, axis === "width" ? { hx: 1, hy: 0 } : { hx: 0, hy: 1 },
                  axis === "width" ? sign * step : 0, axis === "height" ? sign * step : 0, false, true, { snap: false })}>
                {dimension} {sign < 0 ? "−" : "+"}
              </Button>;
            }))}
          </div>}
          <p className="text-xs text-muted-foreground">{t("Arrows: 1 pt. Shift: 10 pt. Alt: 0.1 pt. Drag with Shift to lock an axis; resize with Shift to keep proportions. Alt bypasses snapping.")}</p>
          <p className="text-xs text-muted-foreground">{t("Moves unlocked layers together; bindings keep following their targets. Shift-click selects a range; Ctrl/Command-click toggles a layer.")}</p>
        </div>
      </details>
      {(snap.x || snap.y) && <div role="status" className="px-1 text-xs" data-snap-feedback>
        {(["x", "y"] as const).filter(axis => snap[axis]).map(axis => <span key={axis} className="mr-2">
          {axis.toUpperCase()}: {snap[axis]!.guide ? t("Guide alignment") : t("Layer alignment")}
        </span>)}
      </div>}
    </div>
  );
  // The pane is outside the CSS zoom layer, so the controls stay reachable
  // when the selected artwork is enlarged or panned beyond the viewport.
  return container ? createPortal(content, container) : content;
}
