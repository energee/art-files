// useRenderSource.ts — the render source for BOTH preview views: fonts plus
// decoded bitmaps for drawPlate, assembled off the asset inputs alone
// (debounced 150ms for edits, at once on mount or a tab coming to the front;
// not at all for a kept tab coming back with its last assembled inputs).
//
// Layer edits, a raster's tint included, deliberately DON'T re-run the
// assembly: the layers flow into the views as a prop and repaint with these
// same bitmaps (drawPlate tints, #414). The one layer edit that does is a font
// pick that adds a family to `fontOverrides`, so its faces load (#411).
// Bitmaps come from a per-editor cache keyed by source bytes, so a
// re-assembly decodes only new or changed assets (#413).
import { useEffect, useMemo, useRef, useState } from "react";
import type { CustomFile, LoadedRaster } from "@/assets/io";
import { createBitmapCache } from "@/canvas/bitmapCache";
import { releasePreviewLayers, type CanvasAssets, type CanvasRenderSource } from "@/canvas/draw";
import { previewIdentities } from "@/canvas/previewIdentity";
import type { FontFamilyId } from "@/fontCatalog";
import { loadLabelFaces, labelFontCss } from "@/fonts";
import { errMsg } from "@/lib/utils";
import { PAGE_ART_ID } from "@/model/layers";
import type { MeasureFace, PlanAssets } from "@/plan";
import { useStableCallback } from "@/useStableCallback";

const BACKGROUND_GRACE_MS = 30_000;
// After quick switches, keep at most 8 MiB of decoded RGBA in a parked tab.
const PARKED_PIXELS = 8 * 1024 * 1024 / 4;

export function useRenderSource(p: {
  /** Only the front tab assembles; a background tab drops its decoded
   *  source (the ImageBitmaps are the heavy, cheaply rebuilt part) unless
   *  keepSource says otherwise. */
  active: boolean;
  /** This hidden tab is among the last shown (TabsState.recent): it keeps
   *  its source, so switching back decodes nothing and shows no spinner. The
   *  cost is each kept tab's bitmaps and their page layers; the shell bounds
   *  how many tabs that is (KEPT_SOURCES in tabs.ts). */
  keepSource?: boolean;
  family: FontFamilyId; fontOverrides: FontFamilyId[];
  /** The image assets the document references. */
  liveImages: Record<string, CustomFile>;
  /** The page-art slots and their layers' switches: dependencies only, the
   *  bytes come through `pageArt`. */
  texture: LoadedRaster | null; mask: LoadedRaster | null; bgOn: boolean; maskOn: boolean;
  /** Guide moves re-place layers without decoding again. */
  guides: PlanAssets["guides"];
  /** The layer the in-place editor floats over, which the preview omits. */
  editSession: string | null;
  pageArt: (preview: boolean) => { texture?: { bytes: Uint8Array }; maskPng?: Uint8Array };
  planAssets: () => PlanAssets;
  /** The assembly's own error toast (useOwnedToast): its next success
   *  clears only that error, so an image or master error survives a plate
   *  toggle (#511). */
  assetError: { set: (text: string) => void; clear: () => void };
}) {
  const { active, keepSource, assetError } = p;
  const [bitmaps] = useState(createBitmapCache);
  const [decodedAssets, setDecodedAssets] = useState<{
    m: MeasureFace; planAssets: PlanAssets; drawAssets: CanvasAssets; fontCss: string;
    /** The bytes this generation draws from. */
    sources: Uint8Array[];
    pixels: number;
  } | null>(null);
  // Hides only the "rendering label…" spinner while assembly is failing.
  const [assetsFailed, setAssetsFailed] = useState(false);
  const canvasAssets = useMemo(() => decodedAssets ? {
    ...decodedAssets, planAssets: { ...decodedAssets.planAssets, guides: p.guides },
  } : null, [decodedAssets, p.guides]);
  const wasActive = useRef(active);
  // The asset inputs the held generation was assembled from; null while
  // none is held. A tab coming back with the same ones has nothing to redo.
  const assembledFrom = useRef<unknown[] | null>(null);
  const [generation, setGeneration] = useState(0);
  const lostWhileHidden = useRef(false);
  const recover = useStableCallback(() => {
    if (document.hidden) {
      lostWhileHidden.current = true;
      return;
    }
    lostWhileHidden.current = false;
    bitmaps.invalidate();
    assembledFrom.current = null;
    setGeneration((n) => n + 1);
  });
  const release = useStableCallback(() => {
    if (decodedAssets) releasePreviewLayers(decodedAssets.drawAssets);
  });
  const settle = useStableCallback(() => bitmaps.prune(decodedAssets?.sources ?? []));

  // WebKit can restart its GPU process without notifying every canvas.
  // Keep brief app switches cheap, but rebuild from bytes after a long
  // absence even when the OS suspended timers along with the web view.
  useEffect(() => {
    if (!active && !keepSource) return;
    let awaySince: number | undefined;
    let timer: number | undefined;
    const away = () => {
      if (awaySince !== undefined) return;
      awaySince = Date.now();
      timer = window.setTimeout(release, BACKGROUND_GRACE_MS);
    };
    const resume = () => {
      if (document.hidden) return;
      window.clearTimeout(timer);
      if (lostWhileHidden.current || (awaySince !== undefined && Date.now() - awaySince >= BACKGROUND_GRACE_MS)) recover();
      awaySince = undefined;
    };
    const visibility = () => document.hidden ? away() : resume();
    visibility();
    window.addEventListener("blur", away);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("contextrestored", recover, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", away);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("contextrestored", recover, true);
    };
  }, [active, keepSource, recover, release]);

  const inputs = [p.texture, p.mask, p.liveImages, p.family, p.fontOverrides, p.bgOn, p.maskOn, generation];
  useEffect(() => {
    const cameForward = active && !wasActive.current;
    wasActive.current = active;
    // Not gated on `blocked`: this only decodes fonts and art, and a rejected
    // value already falls back to the master's, so the preview keeps drawing (#127).
    if (!active) return;
    const held = assembledFrom.current;
    if (cameForward && held && inputs.every((v, i) => Object.is(v, held[i]))) return;
    let cancelled = false;
    const assemble = () => {
      (async () => {
        const m = await loadLabelFaces(p.family, p.fontOverrides);
        if (cancelled) return;
        // The cache owns every bitmap: a throw or a cancelled run leaves its
        // decodes there for the next committed generation (or unmount) to
        // keep or close. A cancelled run asks for nothing more, so it can't
        // add bitmaps after that settling already ran (#413).
        const sources: Uint8Array[] = [];
        const imageBytes = new Map<CanvasImageSource, Uint8Array>();
        let pixels = 0;
        const bitmap = async (bytes: Uint8Array | undefined) => {
          if (!bytes || cancelled) return null;
          sources.push(bytes);
          const image = await bitmaps.get(bytes);
          if (!imageBytes.has(image)) pixels += image.width * image.height;
          imageBytes.set(image, bytes);
          return image;
        };
        const art = p.pageArt(true);
        // Raster bytes become a bitmap for the canvas to draw; an SVG
        // source stays undecoded (it plans as paths) and is absent here.
        // Bound native decoder scratch space across a label's images. A
        // superseded assembly stops before starting another expensive decode.
        const customBitmaps: Record<string, ImageBitmap | null> = {};
        for (const [id, { image: img }] of Object.entries(p.liveImages)) {
          customBitmaps[id] = img.kind === "svg" ? null : await bitmap(img.bytes);
          if (cancelled) return;
        }
        const textureBmp = await bitmap(art.texture?.bytes);
        const maskBmp = await bitmap(art.maskPng);
        // The page art rides under its PAGE_ART_ID keys too, so a backend
        // that draws the `page` items by asset id finds the same bitmaps.
        if (textureBmp) customBitmaps[PAGE_ART_ID.background] = textureBmp;
        if (maskBmp) customBitmaps[PAGE_ART_ID.mask] = maskBmp;
        // Superseded: a newer run, a background tab or unmount settles the cache.
        if (cancelled) return;
        const drawAssets: CanvasAssets = { images: customBitmaps, onPageLost: recover };
        previewIdentities.set(drawAssets, { family: p.family, images: imageBytes });
        setDecodedAssets({
          m, planAssets: p.planAssets(), drawAssets, fontCss: labelFontCss(p.family), sources, pixels,
        });
        assembledFrom.current = inputs;
        assetError.clear();
        setAssetsFailed(false);
      })().catch((err) => {
        if (cancelled) return;
        settle();
        assetError.set(errMsg(err));
        setAssetsFailed(true);
      });
    };
    // Only edits need debouncing. Mount and tab activation each need their
    // first source immediately, without an artificial wait (#724).
    const immediate = cameForward || !held;
    const timer = immediate ? undefined : setTimeout(assemble, 150);
    if (immediate) assemble();
    return () => { cancelled = true; clearTimeout(timer); settle(); };
    // Asset inputs only — the layers reach this effect through the two
    // page-art switches (see the file header); fontOverrides is the set of
    // layer font families, so picking a new one reloads its faces.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...inputs, active]);
  // Once a generation is live, close the cached bitmaps it no longer draws
  // (bitmaps aren't GC'd on their own); unchanged assets keep theirs. No
  // generation (a background tab past keepSource) or unmount closes them all.
  useEffect(() => { bitmaps.retain(decodedAssets?.sources ?? []); }, [bitmaps, decodedAssets]);
  useEffect(() => () => bitmaps.retain([]), [bitmaps]);

  // What the preview omits: the in-place edit session's layer — hidden
  // while its live editor floats over it. Preview-only: meaningless for a
  // print file. Disabled layers are already gone from the drawn layers.
  const skip = useMemo<{ has(id: string): boolean }>(
    () => ({ has: (id: string) => id === p.editSession }), [p.editSession]);
  const canvasSource = useMemo<CanvasRenderSource | null>(
    () => (canvasAssets ? { ...canvasAssets, skip } : null),
    [canvasAssets, skip],
  );

  useEffect(() => {
    if (active) return;
    const evict = () => {
      assembledFrom.current = null;
      setDecodedAssets(null);
    };
    if (!keepSource) return evict();
    if (!decodedAssets) return;
    const timer = window.setTimeout(() => {
      release();
      if (decodedAssets.pixels > PARKED_PIXELS) evict();
    }, BACKGROUND_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [active, keepSource, decodedAssets, release]);

  return { canvasAssets, canvasSource, previewReady: !!canvasAssets, assetsFailed };
}
