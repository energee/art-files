import type { CanvasRenderSource } from "@/canvas/draw";
import type { LabelTextures } from "./labelTextures";
import { paintInWorker } from "./plateWorker";
import { previewKey, readPreview, savePreview } from "./previewCache";

/** Called after first draw, never on the opening critical path. Cache, worker
 * and synchronous results all pass through the same mask metadata builder. */
export async function refinePreview(detail: NonNullable<LabelTextures["detail"]>, source: CanvasRenderSource,
  foil: boolean, signal: AbortSignal, apply: (full: LabelTextures) => void) {
  const { plan, width, height } = detail;
  const key = await previewKey(plan, source, width, height);
  if (signal.aborted) return;
  const cached = key ? await readPreview(key, width, height, foil) : null;
  if (signal.aborted) return;
  const plates = cached ?? await paintInWorker(plan, source.drawAssets, source.fontCss, width, height, foil, signal);
  if (signal.aborted) return;
  const full = detail.finish(plates ?? undefined);
  apply(full);
  if (key && !cached) await savePreview(key, full.art, full.mask?.canvas ?? null);
}
