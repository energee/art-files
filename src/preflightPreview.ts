import { drawPlate, releasePreviewLayers } from "./canvas/draw";
import { FACE_WEIGHT, labelFontCss, type FontFamilyId } from "./fontCatalog";
import { PAGE, withGeometry, type Geometry } from "./layout";
import type { Layer } from "./model/layers";
import type { CollabImage } from "./pdf/build";
import type { Face, PlanAssets } from "./plan";
import { planLayers, type PlacedLayer } from "./planLayers";

export interface PreflightPreviewInput {
  family: FontFamilyId;
  packs: Record<FontFamilyId, Record<Face, Uint8Array>>;
  assets: PlanAssets;
  geometry: Geometry;
  items: readonly PlacedLayer[];
  images: () => Promise<Record<string, CollabImage>>;
}
export interface PreflightPreviewPages { before: HTMLCanvasElement; after: HTMLCanvasElement }

/** Actual output runs on the same physical page scale, not CSS text or
 * placeholder artwork. Fonts stay in a disposable document; previewing cannot
 * change the editor's font registry, label, export destinations or approval. */
export async function renderPreflightPreview(
  input: PreflightPreviewInput, after: readonly Layer[], signal: AbortSignal,
): Promise<PreflightPreviewPages> {
  // The PDF/fontkit measurement boundary is intentionally lazy: loading a
  // preflight dialog must not load the PDF writer or bundled font parser.
  const { pdfMeasureFace } = await import("./pdf/build");
  const measure = await pdfMeasureFace(input.packs, input.family);
  signal.throwIfAborted();
  const images = await input.images();
  signal.throwIfAborted();
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.setAttribute("aria-hidden", "true");
  frame.title = "";
  document.body.append(frame);
  const isolated = frame.contentDocument;
  const bitmaps: Record<string, ImageBitmap> = {};
  const canvases: HTMLCanvasElement[] = [];
  const pages: HTMLCanvasElement[] = [];
  try {
    if (!isolated?.fonts) throw new Error("Could not create an isolated font document");
    for (const [id, pack] of Object.entries(input.packs) as [FontFamilyId, Record<Face, Uint8Array>][]) {
      for (const face of ["regular", "semibold", "bold"] as const) {
        const loaded = await new FontFace(labelFontCss(id), pack[face] as Uint8Array<ArrayBuffer>, {
          weight: String(FACE_WEIGHT[face]),
        }).load();
        signal.throwIfAborted();
        isolated.fonts.add(loaded);
      }
    }
    for (const [id, image] of Object.entries(images)) {
      if (image.kind === "svg") continue; // Vector artwork is in the plan.
      const source = input.assets.custom?.[id]?.art;
      const ratio = source?.kind === "raster" ? Math.min(1, 1200 / Math.max(source.w, source.h)) : 1;
      bitmaps[id] = await createImageBitmap(new Blob([image.bytes as BlobPart]), source?.kind === "raster" && ratio < 1 ? {
        resizeWidth: Math.max(1, Math.round(source.w * ratio)),
        resizeHeight: Math.max(1, Math.round(source.h * ratio)),
        resizeQuality: "high",
      } : {});
      signal.throwIfAborted();
    }
    const assets = { images: bitmaps };
    const plans = [input.items, withGeometry(input.geometry, () => planLayers([...after], measure, input.assets, { output: true }))];
    for (const items of plans) {
      signal.throwIfAborted();
      const page = withGeometry(input.geometry, () => {
        const canvas = isolated.createElement("canvas");
        canvases.push(canvas);
        const scale = 1200 / Math.max(PAGE.w, PAGE.h);
        canvas.width = Math.round(PAGE.w * scale);
        canvas.height = Math.round(PAGE.h * scale);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Could not create the preview canvas");
        drawPlate(context, items, assets, "art", labelFontCss(input.family));
        return canvas;
      });
      const copy = document.createElement("canvas");
      pages.push(copy);
      copy.width = page.width;
      copy.height = page.height;
      const context = copy.getContext("2d");
      if (!context) throw new Error("Could not copy the preview canvas");
      context.drawImage(page, 0, 0);
    }
    return { before: pages[0], after: pages[1] };
  } catch (error) {
    for (const canvas of pages) canvas.width = canvas.height = 0;
    throw error;
  } finally {
    releasePreviewLayers({ images: bitmaps });
    for (const bitmap of Object.values(bitmaps)) bitmap.close();
    for (const canvas of canvases) canvas.width = canvas.height = 0;
    isolated?.fonts?.clear();
    frame.remove();
  }
}
