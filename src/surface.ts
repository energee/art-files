import type { Box } from "./model/place";

// Editor coordinates are page points (including bleed); viewport coordinates
// are CSS client pixels. A copy identifies one physical label in a four-pack.
export type Point = { x: number; y: number };
export type SurfaceHit = Point & { copy: number };
export interface Projection {
  /** Nearest printed face. With copy supplied, stay on that copy during a drag. */
  pick(clientX: number, clientY: number, copy?: number): SurfaceHit | null;
  /** Null for hidden or occluded points. */
  project(x: number, y: number, copy: number): Point | null;
  /** Start a drag on this label. Return cumulative page delta, continuing beyond trim. */
  drag(clientX: number, clientY: number, copy: number): (clientX: number, clientY: number) => Point;
  copies: number;
}

/** A stable bridge across lazy scene creation and eviction. Keep camera frames
 * out of App's render loop; only visible overlays subscribe. */
export class EditSurface {
  projection: Projection | null = null;
  copy = 0;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  refresh = () => { for (const listener of this.listeners) listener(); };

  /** Project the selection for the floating tools. A wide box may wrap out
   * of sight on both sides while its middle is still visible. */
  bounds(box: Box, copy = this.copy): Box | undefined {
    const projection = this.projection;
    if (!projection) return;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let i = 0; i <= 8; i++) {
      for (let j = 0; j <= 2; j++) {
        const p = projection.project(box.x + box.w * i / 8, box.y + box.h * j / 2, copy);
        if (!p) continue;
        left = Math.min(left, p.x);
        right = Math.max(right, p.x);
        top = Math.min(top, p.y);
        bottom = Math.max(bottom, p.y);
      }
    }
    if (left <= right) return { x: left, y: top, w: right - left, h: bottom - top };
  }

  /** Keyboard edits need a visible target. Prefer the last picked can,
   * then another copy; otherwise let the inspector offer its own field. */
  focus(box: Box, pane: DOMRect): boolean {
    const projection = this.projection;
    if (!projection) return false;
    for (let i = 0; i < projection.copies; i++) {
      const copy = (this.copy + i) % projection.copies;
      const visible = (x: number, y: number) => {
        const p = projection.project(x, y, copy);
        return p && p.x >= pane.left && p.x <= pane.right && p.y >= pane.top && p.y <= pane.bottom;
      };
      if (visible(box.x, box.y) && visible(box.x + box.w, box.y)
        && visible(box.x, box.y + box.h) && visible(box.x + box.w, box.y + box.h)
        && visible(box.x + box.w / 2, box.y + box.h / 2)) {
        this.copy = copy;
        return true;
      }
    }
    return false;
  }
}
