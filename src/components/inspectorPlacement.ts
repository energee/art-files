// Shared screen-space geometry for the selection bar and in-place text tools.
import { PAGE } from "@/layout";
import type { Box } from "@/model/place";
import type { EditSurface } from "@/surface";
import { RULER_SIZE } from "@/rulers";

type Bounds = { left: number; top: number; right: number; bottom: number };
export type Position = { left: number; top: number; placement: "above" | "below" | "left" | "right" | "free" };
const EDGE_GAP = 12;
const SELECTION_GAP = 20;

export function paneBounds(pane?: HTMLElement | null): Bounds {
  const rect = pane?.getBoundingClientRect();
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const screen = {
    left: left + EDGE_GAP,
    top: top + EDGE_GAP,
    right: left + (viewport?.width ?? window.innerWidth) - EDGE_GAP,
    bottom: top + (viewport?.height ?? window.innerHeight) - EDGE_GAP,
  };
  if (!rect) return screen;
  const inset = EDGE_GAP + (pane?.hasAttribute("data-rulers") ? RULER_SIZE : 0);
  const bounds = {
    left: Math.max(rect.left + inset, screen.left),
    top: Math.max(rect.top + inset, screen.top),
    right: Math.min(rect.right - EDGE_GAP, screen.right),
    bottom: Math.min(rect.bottom - EDGE_GAP, screen.bottom),
  };
  return bounds.right <= bounds.left || bounds.bottom <= bounds.top ? screen : bounds;
}

export function constrain(position: Position, bounds: Bounds, width: number, height: number): Position {
  return {
    ...position,
    left: Math.max(bounds.left, Math.min(position.left, bounds.right - width)),
    top: Math.max(bounds.top, Math.min(position.top, bounds.bottom - height)),
  };
}

export function toolbarPosition(
  page: DOMRect | undefined, box: Box | undefined, bounds: Bounds, width: number, height: number,
  surface?: EditSurface,
): Position {
  const fallback: Position = { left: bounds.right - width, top: bounds.top, placement: "free" };
  if (!box || !page?.width || !page.height) return fallback;
  const projected = surface?.bounds(box);
  if (surface && !projected) return fallback;
  const sx = page.width / PAGE.w;
  const sy = page.height / PAGE.h;
  const left = projected?.x ?? page.left + box.x * sx;
  const right = left + (projected?.w ?? box.w * sx);
  const top = projected?.y ?? page.top + box.y * sy;
  const bottom = top + (projected?.h ?? box.h * sy);
  if (right <= bounds.left || left >= bounds.right || bottom <= bounds.top || top >= bounds.bottom) return fallback;

  // Prefer above, then below. When no side fits, cover as little of the selection as possible.
  const centerX = (left + right - width) / 2;
  const centerY = (top + bottom - height) / 2;
  const candidates: Position[] = [
    { left: centerX, top: top - SELECTION_GAP - height, placement: "above" },
    { left: centerX, top: bottom + SELECTION_GAP, placement: "below" },
    { left: left - SELECTION_GAP - width, top: centerY, placement: "left" },
    { left: right + SELECTION_GAP, top: centerY, placement: "right" },
  ];
  let best = fallback;
  let leastOverlap = Infinity;
  for (const candidate of candidates) {
    const position = constrain(candidate, bounds, width, height);
    const overlap = Math.max(0, Math.min(position.left + width, right + SELECTION_GAP)
      - Math.max(position.left, left - SELECTION_GAP))
      * Math.max(0, Math.min(position.top + height, bottom + SELECTION_GAP)
        - Math.max(position.top, top - SELECTION_GAP));
    if (overlap < leastOverlap) {
      best = position;
      leastOverlap = overlap;
    }
    if (overlap === 0) break;
  }
  return best;
}
