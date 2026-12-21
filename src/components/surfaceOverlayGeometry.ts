import type { Point, Projection } from "@/surface";
import type { Box } from "@/model/place";

/** Sample in page space, not between projected corners: a straight label
 * edge can curve, disappear behind a can, then emerge on the same copy. */
export function surfaceLine(
  projection: Projection, copy: number, from: Point, to: Point, origin: Point,
): string {
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 8));
  let path = "", drawing = false;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = projection.project(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, copy);
    if (!p) { drawing = false; continue; }
    path += `${drawing ? "L" : "M"}${p.x - origin.x},${p.y - origin.y}`;
    drawing = true;
  }
  return path;
}

export function surfaceFrame(projection: Projection, copy: number, box: Box, origin: Point): string {
  const { x, y, w, h } = box;
  return surfaceLine(projection, copy, { x, y }, { x: x + w, y }, origin)
    + surfaceLine(projection, copy, { x: x + w, y }, { x: x + w, y: y + h }, origin)
    + surfaceLine(projection, copy, { x: x + w, y: y + h }, { x, y: y + h }, origin)
    + surfaceLine(projection, copy, { x, y: y + h }, { x, y }, origin);
}
