/** Coalesce visible edits, but never leave the only paint behind a suspended
 * animation frame. Returning to a visible document also rebuilds evicted pixels. */
export function watchPreviewPaint(paint: (recovering: boolean) => void, canvases: readonly HTMLCanvasElement[]): () => void {
  let frame: number | undefined;
  function paintNow() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    paint(true);
  }
  function visibilityChanged() {
    if (!document.hidden || frame !== undefined) paintNow();
  }
  document.addEventListener("visibilitychange", visibilityChanged);
  window.addEventListener("pageshow", paintNow);
  for (const canvas of canvases) canvas.addEventListener("contextrestored", paintNow);
  if (document.hidden) paintNow();
  else frame = requestAnimationFrame(() => {
    frame = undefined;
    paint(false);
  });
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    document.removeEventListener("visibilitychange", visibilityChanged);
    window.removeEventListener("pageshow", paintNow);
    for (const canvas of canvases) canvas.removeEventListener("contextrestored", paintNow);
  };
}
