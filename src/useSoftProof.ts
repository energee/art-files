// useSoftProof.ts — the preview toolbar's Proof colors and Gamut warning: a
// per-tab view of the render source with converted colours and rasters.
import { useEffect, useMemo, useState } from "react";
import type { CanvasAssets, CanvasRenderSource } from "@/canvas/draw";
import { t } from "@/i18n";
import { PAGE_ART_ID } from "@/model/layers";
import { notify } from "@/notify";
import { readPrinterProfile, type ProfileSelection } from "@/printerProfiles";
import { gamutFor } from "@/profileGamut";
import type { RenderSettings } from "@/settings";
import type { SoftProof } from "@/softProof";

// The render source holds decoded ImageBitmaps. Never repaint those in place:
// the white-ink plate needs the originals, as does switching the proof off.
/** A bitmap's display pixels and, for a gamut warning (`flag`), an alpha
 *  mask of its out-of-gamut pixels; no mask when none are. */
async function proofBitmap(bitmap: ImageBitmap, proof: SoftProof, signal: AbortSignal, flag: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  let flags: HTMLCanvasElement | undefined;
  let any = false;
  if (flag) {
    flags = document.createElement("canvas");
    flags.width = bitmap.width;
    flags.height = bitmap.height;
  }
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
    const marks = flags && new ImageData(band.width, band.height);
    proof.rgba(band.data, marks?.data);
    ctx.putImageData(band, 0, y);
    if (marks?.data.some((value, i) => i % 4 === 3 && value)) {
      any = true;
      flags!.getContext("2d")!.putImageData(marks, 0, y);
    }
  }
  return { canvas, flags: any ? flags : undefined };
}

type Mode = "proof" | "warning" | "both";

/** The gamut map failed while the proof itself may still work. */
class GamutUnavailable extends Error {}

// Retain only the last preview mode's converted pixels for each bitmap.
function proofCache(id: string, name: string) {
  const images = new WeakMap<CanvasImageSource, { mode: Mode; canvas: HTMLCanvasElement; flags?: HTMLCanvasElement }>();
  let transform: Promise<SoftProof> | undefined;
  function softProof() {
    return transform ??= Promise.all([import("@/softProof"), readPrinterProfile({ id, name })])
      .then(([{ createSoftProof }, profile]) => createSoftProof(profile))
      .catch((error) => { transform = undefined; throw error; });
  }
  return async (assets: CanvasAssets, signal: AbortSignal, profile: ProfileSelection, mode: Mode): Promise<CanvasAssets> => {
    const base = mode === "warning" ? undefined : await softProof();
    signal.throwIfAborted();
    const gamut = mode === "proof" ? undefined : await gamutFor(profile).catch((error: unknown) => {
      throw new GamutUnavailable("Gamut map unavailable", { cause: error });
    });
    const proof = gamut ? gamut.highlight(base) : base!;
    const proofImages: NonNullable<CanvasAssets["images"]> = {};
    const gamutFlags: NonNullable<CanvasAssets["gamutFlags"]> = {};
    for (const [key, bitmap] of Object.entries(assets.images ?? {})) {
      if (!bitmap || key === PAGE_ART_ID.mask) continue;
      signal.throwIfAborted();
      let cached = images.get(bitmap);
      if (cached?.mode !== mode) {
        cached = { mode, ...await proofBitmap(bitmap as ImageBitmap, proof, signal, mode !== "proof") };
        signal.throwIfAborted();
        images.set(bitmap, cached);
      }
      proofImages[key] = cached.canvas;
      if (cached.flags) gamutFlags[key] = cached.flags;
    }
    return { ...assets, proof, proofImages, gamutFlags };
  };
}

export interface ProofPreview {
  canvasSource: CanvasRenderSource | null;
  enabled: boolean;
  pending: boolean;
  /** The toggle whose last press is still converting, for its spinner. */
  busy: "proof" | "warning" | null;
  toggle(): void;
  warning: boolean;
  toggleWarning(): void;
}

/** Per-tab view preference, never a document edit or an export input. Swap
 *  vector and raster colours together, only for the current asset generation. */
export function useSoftProof(source: CanvasRenderSource | null, active: boolean, profile: RenderSettings["printerProfile"]): ProofPreview {
  const [enabled, setEnabled] = useState(false);
  const [warning, setWarning] = useState(false);
  const [pressed, setPressed] = useState<"proof" | "warning">("proof");
  const showing = enabled || warning;
  const mode: Mode = !warning ? "proof" : enabled ? "both" : "warning";
  // The cache outlives a tab switch; an inactive tab just converts nothing.
  const id = profile?.id;
  const name = profile?.name;
  const prepare = useMemo(() => id && name ? proofCache(id, name) : null, [id, name]);
  const assets = source?.drawAssets;
  const [ready, setReady] = useState<{
    prepare: NonNullable<typeof prepare>; mode: Mode; original: CanvasAssets; converted: CanvasAssets;
  } | null>(null);
  // The last result for these assets and profile. While a mode change
  // converts, keep showing it rather than flashing the originals.
  const current = ready && ready.prepare === prepare && ready.original === assets ? ready : null;
  const converted = current?.mode === mode ? current.converted : null;
  useEffect(() => {
    if (!profile) {
      setEnabled(false);
      setWarning(false);
    }
  }, [profile]);
  useEffect(() => {
    if (converted) return;
    if (!active || !showing || !prepare || !assets || !profile) return;
    const controller = new AbortController();
    const { signal } = controller;
    prepare(assets, signal, profile, mode).then((result) => {
      if (!signal.aborted) setReady({ prepare, mode, original: assets, converted: result });
    }).catch((error: unknown) => {
      if (signal.aborted) return;
      if (error instanceof GamutUnavailable) {
        // Only the warning needs the map: Proof colors, if on, carry on.
        setWarning(false);
        notify.error(t("Could not check colors against this printer profile. Gamut warning is off."));
        return;
      }
      setEnabled(false);
      setWarning(false);
      notify.error(t("Could not preview this printer profile. Showing original colors."));
    });
    return () => controller.abort();
  }, [active, showing, mode, prepare, assets, converted, profile]);
  const shown = current?.converted;
  const canvasSource = useMemo(() => showing && shown && source
    ? { ...source, drawAssets: shown } : source, [showing, shown, source]);
  // Nothing converts without a render source (its assets failed) or profile.
  const pending = active && showing && !converted && !!prepare && !!assets;
  return {
    canvasSource, enabled, warning, pending, busy: pending ? pressed : null,
    toggle: () => { setPressed("proof"); setEnabled((on) => !on); },
    toggleWarning: () => { setPressed("warning"); setWarning((on) => !on); },
  };
}
