import { PAGE } from "@/layout";
import type { EditSurface, Point } from "@/surface";

/** Capture the projection and physical copy once; camera frames and a later
 * hit test must not change the coordinate system halfway through a gesture. */
export function pageDrag(surface: EditSurface | undefined, page: HTMLElement, clientX: number, clientY: number): ((x: number, y: number) => Point) | null {
  if (surface) return surface.projection?.drag(clientX, clientY, surface.copy) ?? null;
  const rect = page.getBoundingClientRect();
  const sx = PAGE.w / rect.width, sy = PAGE.h / rect.height;
  return (x, y) => ({ x: (x - clientX) * sx, y: (y - clientY) * sy });
}

export function surfaceControl(target: EventTarget | null, page: HTMLElement | null, session: HTMLElement | null, toolbar: HTMLElement | null): boolean {
  return target instanceof Node && (!!session?.contains(target) || !!toolbar?.contains(target) || !!page && !page.contains(target))
    || target instanceof Element && !!target.closest('[data-surface-session], [data-slot="inline-font-list"], [data-canvas-controls]');
}
