import { useCallback, useLayoutEffect, useRef } from "react";
import type { CanvasRenderSource } from "@/canvas/draw";
import type { Layer } from "@/model/layers";
import type { PlacedLayer } from "@/planLayers";

export interface PaintedFrame {
  source: CanvasRenderSource;
  layers: Layer[];
  bleedIn: number;
  plan: readonly PlacedLayer[];
  art: HTMLCanvasElement;
  mask: HTMLCanvasElement | null;
}

/** PreviewCompare unmounts its canvases on leaving 2D. Keep the last successful
 * paint visible until the first textured frame, not just until the JS loads.
 * A settled QR, guide hover or proof switch can make the two plans differ. */
export function useOpeningFrame(visible: boolean, source: CanvasRenderSource | null, layers: Layer[], bleedIn: number) {
  const frame = useRef<PaintedFrame | null>(null);
  const cover = useRef<HTMLDivElement>(null);
  const dismiss = useCallback(() => {
    cover.current?.replaceChildren();
    frame.current = null;
  }, []);
  useLayoutEffect(() => {
    const paint = frame.current;
    if (!visible || !paint || paint.source !== source || paint.layers !== layers || paint.bleedIn !== bleedIn) {
      dismiss();
      return;
    }
    paint.art.className = "max-h-full w-full max-w-[900px] object-contain";
    cover.current?.replaceChildren(paint.art);
  }, [visible, source, layers, bleedIn, dismiss]);
  return { frame, cover, dismiss };
}
