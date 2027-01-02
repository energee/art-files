// useSoftProof.ts — the preview toolbar's Proof colors: a per-tab view of
// the render source with converted colours and rasters.
import { useEffect, useMemo, useRef, useState } from "react";
import { releasePreviewLayers, type CanvasAssets, type CanvasRenderSource } from "@/canvas/draw";
import { t } from "@/i18n";
import { PAGE_ART_ID } from "@/model/layers";
import { notify } from "@/notify";
import { readPrinterProfile } from "@/printerProfiles";
import type { RenderSettings } from "@/settings";
import type { SoftProof } from "@/softProof";

// The render source holds decoded ImageBitmaps. Never repaint those in place:
// the white-ink plate needs the originals, as does switching the proof off.
async function proofBitmap(bitmap: ImageBitmap, proof: SoftProof, signal: AbortSignal) {
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  try {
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
  } catch (error) {
    canvas.width = canvas.height = 0;
    throw error;
  }
}

function releaseProofCanvas(canvas: HTMLCanvasElement) {
  releasePreviewLayers({ proofImages: { image: canvas } });
  canvas.width = canvas.height = 0;
}

function releaseProofCanvases(canvases: Iterable<HTMLCanvasElement>) {
  for (const canvas of canvases) releaseProofCanvas(canvas);
}

type ProofAssets = CanvasAssets & { proofImages: Record<string, HTMLCanvasElement> };

// Retain the converted pixels for each bitmap.
function proofCache(id: string, name: string) {
  let images = new WeakMap<CanvasImageSource, HTMLCanvasElement>();
  const owned = new Set<HTMLCanvasElement>();
  let transform: Promise<SoftProof> | undefined;
  function discard(created: ReadonlyMap<CanvasImageSource, HTMLCanvasElement>) {
    for (const canvas of created.values()) {
      owned.delete(canvas);
      releaseProofCanvas(canvas);
    }
  }
  function softProof() {
    return transform ??= Promise.all([import("@/softProof"), readPrinterProfile({ id, name })])
      .then(([{ createSoftProof }, profile]) => createSoftProof(profile))
      .catch((error) => { transform = undefined; throw error; });
  }
  return {
    async convert(assets: CanvasAssets, signal: AbortSignal) {
      const proof = await softProof();
      signal.throwIfAborted();
      const proofImages: ProofAssets["proofImages"] = {};
      const created = new Map<CanvasImageSource, HTMLCanvasElement>();
      try {
        for (const [key, bitmap] of Object.entries(assets.images ?? {})) {
          if (!bitmap || key === PAGE_ART_ID.mask) continue;
          signal.throwIfAborted();
          let canvas = images.get(bitmap) ?? created.get(bitmap);
          if (!canvas) {
            canvas = await proofBitmap(bitmap as ImageBitmap, proof, signal);
            created.set(bitmap, canvas);
            owned.add(canvas);
            signal.throwIfAborted();
          }
          proofImages[key] = canvas;
        }
        return { assets: { ...assets, proof, proofImages }, created };
      } catch (error) {
        discard(created);
        throw error;
      }
    },
    discard,
    dispose() {
      releaseProofCanvases(owned);
      owned.clear();
      images = new WeakMap();
    },
    remember(created: ReadonlyMap<CanvasImageSource, HTMLCanvasElement>) {
      for (const [bitmap, canvas] of created) images.set(bitmap, canvas);
    },
    release(assets: ProofAssets, keep?: ProofAssets) {
      const kept = keep && new Set(Object.values(keep.proofImages));
      for (const [id, canvas] of Object.entries(assets.proofImages)) {
        if (kept?.has(canvas) || !owned.delete(canvas)) continue;
        const bitmap = assets.images?.[id];
        if (bitmap && images.get(bitmap) === canvas) images.delete(bitmap);
        releaseProofCanvas(canvas);
      }
    },
  };
}

export interface ProofPreview {
  canvasSource: CanvasRenderSource | null;
  enabled: boolean;
  /** Proof colors is on and still converting, for its spinner. */
  pending: boolean;
  toggle(): void;
}

/** Per-tab view preference, never a document edit or an export input. Swap
 *  vector and raster colours together, only for the current asset generation. */
export function useSoftProof(source: CanvasRenderSource | null, active: boolean, profile: RenderSettings["printerProfile"]): ProofPreview {
  const [enabled, setEnabled] = useState(false);
  // The cache outlives a tab switch; an inactive tab just converts nothing.
  const id = profile?.id;
  const name = profile?.name;
  const prepare = useMemo(() => id && name ? proofCache(id, name) : null, [id, name]);
  // Also own results whose state update never commits before unmount.
  useEffect(() => () => prepare?.dispose(), [prepare]);
  const assets = source?.drawAssets;
  const [ready, setReady] = useState<{
    prepare: NonNullable<typeof prepare>; original: CanvasAssets; converted: ProofAssets;
  } | null>(null);
  // The last result, if it is for these assets and profile.
  const converted = ready && ready.prepare === prepare && ready.original === assets ? ready.converted : null;
  useEffect(() => {
    if (!profile) setEnabled(false);
  }, [profile]);
  useEffect(() => {
    if (converted) return;
    if (!active || !enabled || !prepare || !assets) return;
    const controller = new AbortController();
    const { signal } = controller;
    prepare.convert(assets, signal).then((result) => {
      if (signal.aborted) {
        prepare.discard(result.created);
        return;
      }
      prepare.remember(result.created);
      setReady({ prepare, original: assets, converted: result.assets });
    }).catch(() => {
      if (signal.aborted) return;
      setEnabled(false);
      notify.error(t("Could not preview this printer profile. Showing original colors."));
    });
    return () => controller.abort();
  }, [active, enabled, prepare, assets, converted]);
  const canvasSource = useMemo(() => enabled && converted && source
    ? { ...source, drawAssets: converted } : source, [enabled, converted, source]);
  // Nothing converts without a render source (its assets failed) or profile.
  const pending = active && enabled && !converted && !!prepare && !!assets;
  // Retire only after React has committed the replacement source. A conversion
  // can reuse unchanged bitmaps, so don't clear canvases the new frame shares.
  const held = useRef(ready);
  useEffect(() => {
    const previous = held.current;
    held.current = ready;
    if (previous && previous !== ready) previous.prepare.release(previous.converted, ready?.converted);
  }, [ready]);
  useEffect(() => () => {
    const previous = held.current;
    if (previous) previous.prepare.release(previous.converted);
    held.current = null;
  }, []);
  useEffect(() => {
    if (!ready) return;
    if (ready.prepare !== prepare || !assets || (!pending && ready.original !== assets)) {
      setReady(null);
      return;
    }
    if (active) return;
    // Match the render source's grace period: brief switches reuse the proof,
    // idle tabs do not keep a second set of large image backing stores.
    const timer = window.setTimeout(() => setReady(null), 30_000);
    return () => window.clearTimeout(timer);
  }, [ready, prepare, assets, pending, active]);
  return { canvasSource, enabled, pending, toggle: () => setEnabled((on) => !on) };
}
