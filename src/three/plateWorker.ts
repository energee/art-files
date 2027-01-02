import type { CanvasAssets } from "../canvas/draw";
import { FACE_WEIGHT, FONT_FAMILIES, labelFontCss, type FontFamilyId } from "../fontCatalog";
import { importedFamilies, loadFonts } from "../fonts";
import { liveGeometry } from "../layout";
import type { Face } from "../plan";
import type { PlacedLayer } from "../planLayers";

export interface PlateWorkerRequest {
  plan: readonly PlacedLayer[];
  images: Record<string, ImageBitmap>;
  fonts: { css: string; weight: string; bytes: Uint8Array }[];
  fontCss: string;
  bleedIn: number;
  kerning: boolean;
  width: number;
  height: number;
  mask: boolean;
}

export type PlateWorkerResponse = { art: ImageBitmap; mask: ImageBitmap | null } | null;
type Plates = { art: HTMLCanvasElement; mask: HTMLCanvasElement | null };

async function workerFonts(plan: readonly PlacedLayer[], fontCss: string): Promise<PlateWorkerRequest["fonts"]> {
  const known = [...Object.keys(FONT_FAMILIES) as FontFamilyId[], ...importedFamilies().keys()];
  const needed = new Map<FontFamilyId, Set<Face>>();
  for (const layer of plan) {
    if (layer.kind !== "text" && layer.kind !== "barcode") continue;
    const family = layer.kind === "text" && layer.fontFamily
      ? layer.fontFamily : known.find((id) => labelFontCss(id) === fontCss);
    if (!family) throw new Error("The preview font is not registered.");
    let faces = needed.get(family);
    if (!faces) needed.set(family, (faces = new Set()));
    faces.add(layer.kind === "text" ? layer.face : "regular");
  }
  const fonts: PlateWorkerRequest["fonts"] = [];
  for (const [family, faces] of needed) {
    const bytes = await loadFonts(family);
    for (const face of faces) fonts.push({ css: labelFontCss(family), weight: String(FACE_WEIGHT[face]), bytes: bytes[face] });
  }
  return fonts;
}

/** Optional full-size refinement only. Keep the opening frame on any failure;
 *  neither the source bitmaps nor the font bytes are ever transferred away. */
export async function paintInWorker(
  plan: readonly PlacedLayer[], assets: CanvasAssets, fontCss: string,
  width: number, height: number, mask: boolean, signal: AbortSignal,
): Promise<Plates | null> {
  if (signal.aborted || assets.proof || assets.proofImages
    || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined"
    || typeof createImageBitmap === "undefined" || typeof document === "undefined") return null;

  const bleedIn = liveGeometry().bleedIn;
  return new Promise((resolve) => {
    let worker: Worker | undefined;
    let done = false;
    const copies = new Set<ImageBitmap>();
    const finish = (plates: Plates | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      worker?.terminate();
      for (const bitmap of copies) bitmap.close();
      copies.clear();
      resolve(plates);
    };
    const abort = () => finish(null);
    // Covers worker startup, bitmap cloning and font loading as well as paint.
    const timer = setTimeout(abort, 10_000);
    signal.addEventListener("abort", abort, { once: true });

    const start = async () => {
      const fonts = await workerFonts(plan, fontCss);
      if (done) return;
      const images: Record<string, ImageBitmap> = Object.create(null);
      const cloned = new Map<CanvasImageSource, ImageBitmap>();
      for (const layer of plan) {
        if (layer.kind !== "image" && layer.kind !== "page") continue;
        if (!mask && layer.kind === "page" && layer.role === "mask") continue;
        if (!mask && layer.kind === "image" && layer.printMask) continue;
        const id = layer.asset;
        const original = id && assets.images?.[id];
        if (!id || !original || images[id]) continue;
        let copy = cloned.get(original);
        if (!copy) {
          copy = await createImageBitmap(original);
          if (done) { copy.close(); return; }
          copies.add(copy);
          cloned.set(original, copy);
        }
        images[id] = copy;
      }
      worker = new Worker(new URL("./platePaint.worker.ts", import.meta.url), { type: "module" });
      worker.onerror = () => finish(null);
      worker.onmessageerror = () => finish(null);
      worker.onmessage = ({ data }: MessageEvent<PlateWorkerResponse>) => {
        if (!data) { finish(null); return; }
        const canvases: HTMLCanvasElement[] = [];
        try {
          if (done) return;
          const canvas = (bitmap: ImageBitmap): HTMLCanvasElement => {
            const target = document.createElement("canvas");
            canvases.push(target);
            target.width = width;
            target.height = height;
            const ctx = target.getContext("2d");
            if (!ctx) throw new Error("Could not create the preview canvas.");
            ctx.drawImage(bitmap, 0, 0);
            return target;
          };
          finish({ art: canvas(data.art), mask: data.mask ? canvas(data.mask) : null });
        } catch {
          for (const canvas of canvases) canvas.width = canvas.height = 0;
          finish(null);
        } finally {
          data.art.close();
          data.mask?.close();
        }
      };
      const kerning = typeof CanvasRenderingContext2D !== "undefined" && "fontKerning" in CanvasRenderingContext2D.prototype;
      const request: PlateWorkerRequest = { plan, images, fonts, fontCss, bleedIn, width, height, mask, kerning };
      worker.postMessage(request, [...copies]);
      copies.clear(); // Only the clones now belong to the worker.
    };
    void start().catch(() => finish(null));
  });
}
