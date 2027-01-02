import type { MasterAssets } from "@/model/files";
import type { LabelAsset } from "@/labelfile";
import type { LabelFile, Master } from "@/model/layers";
import type { Box } from "@/model/place";
import type { MeasureFace, PlanAssets } from "@/plan";
import { mimeFor } from "@/collab";
import * as drawing from "@/canvas/draw";
import * as fonts from "@/fonts";
import * as catalog from "@/fontCatalog";
import * as layout from "@/layout";
import * as model from "@/model/resolveLayers";
import { withPageArt } from "@/model/rows";
import * as planner from "@/planLayers";
import * as guides from "@/model/convert";
import * as logos from "@/logo";

export interface MasterSnapshot { master: Master; label?: LabelFile; assets?: MasterAssets }
export type MasterPreviewMode = "label" | "mask" | "rendered";

const identities = new WeakMap<object, number>();
let nextIdentity = 0;
const identity = (value: object | undefined) => {
  if (!value) return 0;
  let id = identities.get(value);
  if (id === undefined) identities.set(value, id = ++nextIdentity);
  return id;
};

/** Asset wrappers are often rebuilt by callers. Bytes, not wrappers or ids,
 * determine whether an immutable snapshot can reuse its finished raster. */
function masterPreviewKey({ master, label, assets }: MasterSnapshot, edge: number, mode: MasterPreviewMode): string {
  return JSON.stringify([
    identity(master), identity(label), edge, mode,
    ...[assets?.texture, assets?.mask].map((a) => a ? [a.name, identity(a.bytes)] : null),
    Object.entries(assets?.customImages ?? {}).sort(([a], [b]) => a.localeCompare(b))
      .map(([id, a]) => [id, a.name, identity(a.bytes)]),
    Object.entries(assets?.fonts ?? {}).sort(([a], [b]) => a.localeCompare(b))
      .map(([id, font]) => [id, ...(["regular", "semibold", "bold"] as const).map((f) => identity(font.faces[f].bytes))]),
  ]);
}

const cache = new Map<string, HTMLCanvasElement>();
interface PendingPreview {
  promise: Promise<HTMLCanvasElement>;
  signals: Map<AbortSignal, number>;
  controller: AbortController;
  /** Oversized results belong to their consumers, never the bounded cache. */
  uncached?: HTMLCanvasElement;
}
const pending = new Map<string, PendingPreview>();
const MAX_PIXELS = 12_000_000;
const MAX_ENTRIES = 16;
let pixels = 0;
let queue: Promise<unknown> = Promise.resolve();
let clients = 0;
let idleTimer: number | undefined;

function clearCache() {
  for (const canvas of cache.values()) canvas.width = canvas.height = 0;
  cache.clear();
  pixels = 0;
}

function remember(key: string, canvas: HTMLCanvasElement): boolean {
  if (canvas.width * canvas.height > MAX_PIXELS) return false;
  cache.set(key, canvas);
  pixels += canvas.width * canvas.height;
  while (cache.size > MAX_ENTRIES || pixels > MAX_PIXELS) {
    const [oldKey, old] = cache.entries().next().value!;
    cache.delete(oldKey);
    pixels -= old.width * old.height;
    old.width = old.height = 0;
  }
  return true;
}

/** Serial assembly bounds transient decoded art and isolated font documents.
 * Cancelled queued requests never decode. Finished raster storage is bounded
 * separately and is released after the last consumer has been gone for 30s. */
export function requestMasterPreview(snapshot: MasterSnapshot, edge: number, signal: AbortSignal, mode: MasterPreviewMode = "label") {
  clients++;
  clearTimeout(idleTimer);
  const key = masterPreviewKey(snapshot, edge, mode);
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
  }
  let entry = pending.get(key);
  if (entry?.controller.signal.aborted) entry = undefined;
  if (!cached && !entry) {
    const signals = new Map<AbortSignal, number>();
    const controller = new AbortController();
    const promise = queue.then(async () => {
      controller.signal.throwIfAborted();
      const canvas = await renderMasterSnapshot(snapshot, edge, mode, controller.signal);
      if (controller.signal.aborted) {
        canvas.width = canvas.height = 0;
        controller.signal.throwIfAborted();
      }
      if (!remember(key, canvas)) created.uncached = canvas;
      return canvas;
    });
    const created: PendingPreview = { promise, signals, controller };
    entry = created;
    pending.set(key, created);
    const settled = () => { if (pending.get(key) === created) pending.delete(key); };
    queue = promise.then(settled, settled);
  }
  const active = entry;
  if (active) active.signals.set(signal, (active.signals.get(signal) ?? 0) + 1);
  const cancelUnused = () => {
    if (!active) return;
    for (const consumer of active.signals.keys()) if (!consumer.aborted) return;
    active.controller.abort();
  };
  signal.addEventListener("abort", cancelUnused, { once: true });
  cancelUnused();
  const promise = cached ? Promise.resolve(cached) : active!.promise;
  let released = false;
  return {
    promise: promise.then((canvas) => {
      if (signal.aborted) throw new DOMException("Preview cancelled", "AbortError");
      return canvas;
    }),
    release() {
      if (released) return;
      released = true;
      signal.removeEventListener("abort", cancelUnused);
      if (active) {
        const remaining = active.signals.get(signal)! - 1;
        if (remaining) active.signals.set(signal, remaining);
        else active.signals.delete(signal);
        if (!active.signals.size && active.uncached) {
          active.uncached.width = active.uncached.height = 0;
          active.uncached = undefined;
        }
      }
      cancelUnused();
      clients--;
      if (!clients) idleTimer = window.setTimeout(clearCache, 30_000);
    },
  };
}

async function raster(asset: LabelAsset, edge: number): Promise<ImageBitmap> {
  const url = URL.createObjectURL(new Blob([asset.bytes as Uint8Array<ArrayBuffer>], { type: mimeFor(asset.name) }));
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
    return await createImageBitmap(image, {
      resizeWidth: Math.max(1, Math.round(image.naturalWidth * scale)),
      resizeHeight: Math.max(1, Math.round(image.naturalHeight * scale)),
      resizeQuality: "high",
    });
  } finally {
    image.src = "";
    URL.revokeObjectURL(url);
  }
}

export interface MasterLayout {
  boxes: ReadonlyMap<string, Box>;
  width: number;
  height: number;
  shift: number;
}

/** Fonts belong to an isolated, short-lived browsing context. In particular,
 * previewing a library entry never registers imported faces in the editor's
 * registry or adds/removes any face from the editor's document.fonts. */
export async function renderMasterSnapshot({ master, label, assets }: MasterSnapshot, edge: number, mode: MasterPreviewMode,
  signal: AbortSignal, onLayout?: (layout: MasterLayout) => void): Promise<HTMLCanvasElement> {
  const checkActive = () => signal.throwIfAborted();
  const resolved = model.resolveLayers(master, label?.enabledVariants ?? [], label?.values ?? {}, label?.overrides);
  if (Object.keys(resolved.errors).length) throw new Error(Object.values(resolved.errors).join("\n"));
  const layers = withPageArt(resolved.layers, !!assets?.texture, !!assets?.mask);
  const family = master.fontFamily ?? "poppins";
  const sources: Record<string, LabelAsset | undefined> = {
    ...assets?.customImages, texture: assets?.texture, mask: assets?.mask,
  };
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.setAttribute("aria-hidden", "true");
  frame.title = "";
  document.body.append(frame);
  const isolated = frame.contentDocument;
  const bitmaps: Record<string, ImageBitmap> = {};
  const decoded = new Map<Uint8Array, ImageBitmap>();
  const custom: NonNullable<PlanAssets["custom"]> = {};
  let plate: HTMLCanvasElement | undefined;
  let mask: HTMLCanvasElement | undefined;
  let measureCanvas: HTMLCanvasElement | undefined;
  try {
    if (!isolated?.fonts) throw new Error("Could not create an isolated font document");
    for (const id of catalog.usedFontFamilies(family, layers)) {
      const imported = catalog.isImportedFontId(id) ? assets?.fonts?.[id] : undefined;
      if (catalog.isImportedFontId(id) && !imported) throw new Error(`Missing preview font: ${id}`);
      const bytes = imported ? {
        regular: imported.faces.regular.bytes, semibold: imported.faces.semibold.bytes, bold: imported.faces.bold.bytes,
      } : await fonts.loadFonts(id);
      checkActive();
      // Sequential loads leave no untracked faces running if one fails.
      for (const face of ["regular", "semibold", "bold"] as const) {
        const loaded = await new FontFace(catalog.labelFontCss(id), bytes[face] as Uint8Array<ArrayBuffer>, {
          weight: String(catalog.FACE_WEIGHT[face]),
        }).load();
        checkActive();
        isolated.fonts.add(loaded);
      }
    }
    const referenced = new Map(layers.flatMap((layer) =>
      layer.kind === "image" && layer.asset ? [[layer.asset, layer] as const] : []));
    for (const [id, layer] of referenced) {
      const asset = sources[id];
      if (!asset) throw new Error(`Missing preview artwork: ${id}`);
      if (/\.svg$/i.test(asset.name) && layer.role !== "background" && layer.role !== "mask" && layer.role !== "printMask") {
        const svg = new TextDecoder().decode(asset.bytes);
        custom[id] = { aspect: logos.svgAspect(svg), art: { kind: "svg", svg } };
      } else {
        let bitmap = decoded.get(asset.bytes);
        if (!bitmap) {
          bitmap = await raster(asset, edge);
          decoded.set(asset.bytes, bitmap);
        }
        bitmaps[id] = bitmap;
        checkActive();
        custom[id] = { aspect: bitmap.width / bitmap.height };
      }
    }
    checkActive();
    measureCanvas = isolated.createElement("canvas");
    const ctx = measureCanvas.getContext("2d");
    if (!ctx) throw new Error("Could not create the preview measurement canvas");
    ctx.fontKerning = "none";
    ctx.textRendering = "geometricPrecision";
    const measure: MeasureFace = (text, size, face, id = family) => {
      ctx.font = `${catalog.FACE_WEIGHT[face]} ${size}px ${catalog.labelFontCss(id)}`;
      return ctx.measureText(text).width;
    };
    const geometry = { bleedIn: master.physical.bleedIn, dpi: layout.liveGeometry().dpi };
    const textures = layout.withGeometry(geometry, () => {
      const planAssets = { guides: guides.guideLines(master), custom };
      const items = planner.planLayers(layers, measure, planAssets);
      onLayout?.({ boxes: planner.layerBoxes(layers, measure, planAssets),
        width: layout.PAGE.w, height: layout.PAGE.h, shift: layout.BLEED_SHIFT });
      const scale = edge / Math.max(layout.PAGE.w, layout.PAGE.h);
      plate = isolated.createElement("canvas");
      plate.width = Math.max(1, Math.round(layout.PAGE.w * scale));
      plate.height = Math.max(1, Math.round(layout.PAGE.h * scale));
      const context = plate.getContext("2d");
      if (!context) throw new Error("Could not create the preview canvas");
      const drawAssets = { images: bitmaps };
      const fontCss = catalog.labelFontCss(family);
      drawing.drawPlate(context, items, drawAssets, mode === "mask" ? "mask" : "art", fontCss);
      if (mode === "rendered") {
        mask = isolated.createElement("canvas");
        mask.width = plate.width;
        mask.height = plate.height;
        const maskContext = mask.getContext("2d");
        if (!maskContext) throw new Error("Could not create the preview mask");
        drawing.drawPlate(maskContext, items, drawAssets, "mask", fontCss);
      }
      return {
        art: plate,
        mask: mask ? { canvas: mask, plan: items, assets: drawAssets, fontCss, bleedShift: layout.BLEED_SHIFT } : null,
      };
    });
    if (mode === "rendered") {
      // The WebGL-only scene must stay out of Label/Mask and library loads.
      const { renderMasterScene } = await import("./masterPreviewScene");
      checkActive();
      return await renderMasterScene(textures, geometry, signal);
    }
    // The cache must not retain the iframe, its FontFaceSet or its document.
    const result = document.createElement("canvas");
    result.width = textures.art.width;
    result.height = textures.art.height;
    try {
      const output = result.getContext("2d");
      if (!output) throw new Error("Could not copy the preview canvas");
      output.drawImage(textures.art, 0, 0);
      return result;
    } catch (error) {
      result.width = result.height = 0;
      throw error;
    }
  } finally {
    drawing.releasePreviewLayers({ images: bitmaps });
    for (const bitmap of decoded.values()) bitmap.close();
    if (plate) plate.width = plate.height = 0;
    if (mask) mask.width = mask.height = 0;
    if (measureCanvas) measureCanvas.width = measureCanvas.height = 0;
    isolated?.fonts?.clear();
    frame.remove();
  }
}
