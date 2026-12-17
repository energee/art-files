import { useEffect, useMemo, useState } from "react";
import type { CanvasAssets, CanvasRenderSource } from "@/canvas/draw";
import { t } from "@/i18n";
import { PAGE_ART_ID } from "@/model/layers";
import { notify } from "@/notify";
import { loadPrinterProfile } from "@/printerProfiles";
import type { RenderSettings } from "@/settings";
import type { SoftProof } from "@/softProof";

// The render source holds decoded ImageBitmaps. Never repaint those in place:
// the white-ink plate needs the originals, as does switching the proof off.
async function proofBitmap(bitmap: ImageBitmap, proof: SoftProof, signal: AbortSignal) {
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  // Bound temporary pixel buffers and yield between expensive chunks so a
  // replacement or a second click can cancel a large texture mid-conversion.
  const rows = Math.max(1, Math.floor(65536 / canvas.width));
  let start = performance.now();
  for (let y = 0; y < canvas.height; y += rows) {
    if (performance.now() - start > 8) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal.throwIfAborted();
      start = performance.now();
    }
    const band = ctx.getImageData(0, y, canvas.width, Math.min(rows, canvas.height - y));
    proof.rgba(band.data);
    ctx.putImageData(band, 0, y);
  }
  return canvas;
}

// One lazy transform per active profile. Reuse converted pixels across font
// changes and repeated comparisons, not across profiles or replaced uploads.
function proofCache(id: string, name: string) {
  const images = new WeakMap<CanvasImageSource, HTMLCanvasElement>();
  let transform: Promise<SoftProof> | undefined;
  return async (assets: CanvasAssets, signal: AbortSignal): Promise<CanvasAssets> => {
    transform ??= Promise.all([import("@/softProof"), loadPrinterProfile({ id, name })])
      .then(([{ createSoftProof }, profile]) => createSoftProof(profile))
      .catch((error) => { transform = undefined; throw error; });
    const proof = await transform;
    const proofImages: NonNullable<CanvasAssets["images"]> = {};
    for (const [key, bitmap] of Object.entries(assets.images ?? {})) {
      if (!bitmap || key === PAGE_ART_ID.mask) continue;
      signal.throwIfAborted();
      let canvas = images.get(bitmap);
      if (!canvas) {
        canvas = await proofBitmap(bitmap as ImageBitmap, proof, signal);
        images.set(bitmap, canvas);
      }
      proofImages[key] = canvas;
    }
    return { ...assets, proof, proofImages };
  };
}

export interface ProofPreview {
  canvasSource: CanvasRenderSource | null;
  enabled: boolean;
  pending: boolean;
  toggle(): void;
}

/** Per-tab view preference, never a document edit or an export input. Swap
 *  vector and raster colours together, only for the current asset generation. */
export function useSoftProof(source: CanvasRenderSource | null, active: boolean, profile: RenderSettings["printerProfile"]): ProofPreview {
  const [enabled, setEnabled] = useState(false);
  const id = active && profile?.id;
  const name = profile?.name;
  const prepare = useMemo(() => id && name ? proofCache(id, name) : null, [id, name]);
  const assets = source?.drawAssets;
  const [ready, setReady] = useState<{
    prepare: NonNullable<typeof prepare>; original: CanvasAssets; converted: CanvasAssets;
  } | null>(null);
  const converted = ready && ready.prepare === prepare && ready.original === assets ? ready.converted : null;
  useEffect(() => {
    if (!profile) setEnabled(false);
  }, [profile]);
  useEffect(() => {
    if (converted) return;
    setReady(null);
    if (!enabled || !prepare || !assets) return;
    const controller = new AbortController();
    const { signal } = controller;
    prepare(assets, signal).then((result) => {
      if (!signal.aborted) setReady({ prepare, original: assets, converted: result });
    }).catch(() => {
      if (signal.aborted) return;
      setEnabled(false);
      notify.error(t("Could not preview this printer profile. Showing original colors."));
    });
    return () => controller.abort();
  }, [enabled, prepare, assets, converted]);
  const canvasSource = useMemo(() => enabled && converted && source
    ? { ...source, drawAssets: converted } : source, [enabled, converted, source]);
  return { canvasSource, enabled, pending: enabled && !converted, toggle: () => setEnabled((on) => !on) };
}
