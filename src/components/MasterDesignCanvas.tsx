import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";
import { moveBy } from "@/model/edit";
import type { Layer } from "@/model/layers";
import type { Patch } from "./LayerInspectorControls";
import { renderMasterSnapshot, type MasterLayout, type MasterSnapshot } from "./masterPreviewRender";

type Scene = { snapshot: MasterSnapshot; mode: "label" | "mask"; layout?: MasterLayout };

/** The preview owns its isolated fonts and artwork. Only hit boxes from the
 * exact frame on screen can position, bind or detach a master layer. */
export function useMasterDesignScene(snapshot: MasterSnapshot, mode: Scene["mode"]) {
  // The dialog portal mounts after its parent; wait for the actual host.
  const [target, host] = useState<HTMLDivElement | null>(null);
  const [scene, setScene] = useState<Scene>();
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    let frame: HTMLCanvasElement | undefined;
    // Don't assemble a font document for every intermediate key or scrub.
    const timer = window.setTimeout(() => {
      let layout: MasterLayout | undefined;
      void renderMasterSnapshot(snapshot, 1600, mode, controller.signal, (result) => { layout = result; })
        .then((canvas) => {
          if (controller.signal.aborted) { canvas.width = canvas.height = 0; return; }
          frame = canvas;
          target.replaceChildren(canvas);
          setScene({ snapshot, mode, layout });
        }, () => {
          if (!controller.signal.aborted) setScene({ snapshot, mode });
        });
    }, 80);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (frame) { frame.remove(); frame.width = frame.height = 0; }
    };
  }, [target, snapshot, mode]);
  const current = scene?.snapshot === snapshot && scene.mode === mode ? scene : undefined;
  return { host, layout: current?.layout, failed: !!current && !current.layout };
}

interface Drag { pointer: number; id: string; x: number; y: number; layout: MasterLayout }

export function MasterDesignCanvas({ scene: { host, layout, failed }, layers, selected, onSelect, onMove }: {
  scene: ReturnType<typeof useMasterDesignScene>;
  layers: Layer[];
  selected?: string;
  onSelect: (id: string) => void;
  onMove: (id: string, patch: Patch) => void;
}) {
  const { t } = useTranslation();
  const drag = useRef<Drag | null>(null);
  const cancel = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    event.currentTarget.style.transform = "";
    drag.current = null;
  };
  const ratio = layout ? layout.width / layout.height : 1;
  return (
    <div className="relative grid min-h-0 place-items-center overflow-hidden rounded-md bg-muted p-2 [container-type:size]">
      {!layout && <p role="status" className="absolute text-xs text-muted-foreground">
        {failed ? t("Preview unavailable") : t("Loading preview…")}
      </p>}
      <div className="relative w-full overflow-hidden rounded-sm shadow-sm" hidden={!layout}
        style={{ width: `min(100cqw, ${ratio * 100}cqh)`, aspectRatio: ratio }}>
        <div role="img" aria-label={t("Master preview")} ref={host} className="absolute inset-0 bg-white [&_canvas]:size-full" />
        {layout && layers.map(layer => {
          const box = layout.boxes.get(layer.id);
          if (!box || !box.w || !box.h || !layer.enabled
            || layer.kind === "image" && (layer.role === "background" || layer.role === "mask")) return null;
          return <button key={layer.id} type="button" tabIndex={-1} title={layer.name}
            aria-label={layer.name} aria-pressed={layer.id === selected}
            className={cn("absolute touch-none hover:ring-1 hover:ring-primary aria-pressed:ring-2 aria-pressed:ring-primary",
              !layer.locked && "cursor-move")}
            style={{ left: `${(box.x + layout.shift) / layout.width * 100}%`, top: `${(box.y + layout.shift) / layout.height * 100}%`,
              width: `${box.w / layout.width * 100}%`, height: `${box.h / layout.height * 100}%` }}
            onClick={() => onSelect(layer.id)} onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0 || layer.locked) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { pointer: event.pointerId, id: layer.id, x: event.clientX, y: event.clientY, layout };
              onSelect(layer.id);
            }} onPointerMove={(event) => {
              const start = drag.current;
              if (start?.pointer === event.pointerId && start.id === layer.id && start.layout === layout)
                event.currentTarget.style.transform = `translate(${event.clientX - start.x}px, ${event.clientY - start.y}px)`;
            }} onPointerUp={(event) => {
              const start = drag.current;
              cancel(event);
              if (start?.pointer !== event.pointerId || start.id !== layer.id || start.layout !== layout) return;
              const dx = event.clientX - start.x, dy = event.clientY - start.y;
              if (Math.hypot(dx, dy) < 3) return;
              const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
              onMove(layer.id, moveBy(layer, dx * layout.width / bounds.width, dy * layout.height / bounds.height));
            }} onPointerCancel={cancel} onLostPointerCapture={cancel} />;
        })}
      </div>
    </div>
  );
}
