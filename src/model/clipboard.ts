import type { FontFamilyId, ImportedFontId } from "../fontCatalog";
import { isImportedFontId } from "../fontCatalog";
import type { ImportedFont, LabelAsset } from "../labelfile";
import { parseRuns } from "../description";
import { mintLayerId } from "./editLayers";
import { unbindPatch } from "./editGestures";
import type { Doc } from "./editRecords";
import { expandFormat, fieldRefs, segments } from "./format";
import { detachPatch } from "./guideAnchor";
import { bindingOf, guideOf, parseMaster, uppercaseOf, type Layer, type Master } from "./layers";
import { isPlain, unsafePath } from "./merge";
import type { Box } from "./place";

export interface LayerClipboard {
  format: "label-lab/layers@1";
  layers: Layer[];
  /** Measured boxes in model coordinates, with the preview bleed shift removed. */
  boxes: Record<string, Box>;
  images: Record<string, { name: string; base64: string }>;
  fonts?: Record<ImportedFontId, ImportedFont>;
}

type CopiedLayers = Omit<LayerClipboard, "images" | "fonts">;
export type ClipboardErrorCode = "page-art" | "missing-box" | "missing-image" | "missing-font" | "invalid" | "too-large";
export class ClipboardError extends Error {
  constructor(public readonly code: ClipboardErrorCode) {
    super(`Layer clipboard: ${code}`);
    this.name = "ClipboardError";
  }
}

const MAX_JSON = 64 * 1024 * 1024;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_LAYERS = 1000;
const FACES = ["regular", "semibold", "bold"] as const;

function fail(code: ClipboardErrorCode = "invalid"): never { throw new ClipboardError(code); }

/** `layers` must be the full resolved draw list, not just the selection: code
 *  references outside the selection need their filled source text. Boxes are
 *  required only when a guide or an external binding must be detached. */
export function copyLayers(
  layers: Layer[], ids: readonly string[], boxes: ReadonlyMap<string, Box> | Readonly<Record<string, Box>>,
  options: { bleed?: number; fontFamily?: FontFamilyId } = {},
): CopiedLayers {
  const selected = new Set(ids);
  const chosen = layers.filter((layer) => selected.has(layer.id));
  if (!chosen.length) fail();
  if (chosen.length > MAX_LAYERS) fail("too-large");
  const externalRefs = new Set<string>();
  for (const layer of chosen) {
    if (layer.kind !== "barcode" && layer.kind !== "qr") continue;
    for (const id of fieldRefs(layer.format ?? layer.value)) if (!selected.has(id)) externalRefs.add(id);
  }
  const textValues: Record<string, string> = Object.create(null);
  for (const layer of layers) {
    if (layer.kind !== "text" || !externalRefs.has(layer.id)) continue;
    const value = layer.lines.map((line) => parseRuns(line).map((run) => run.text).join("")).join(" ").trim() || layer.placeholder || "";
    textValues[layer.id] = uppercaseOf(layer) ? value.toUpperCase() : value;
  }
  const copiedBoxes: Record<string, Box> = {};
  const copies = chosen.map((original) => {
    if (original.kind === "image" && (original.role === "background" || original.role === "mask")) fail("page-art");
    let layer = structuredClone(original);
    const binding = bindingOf(layer);
    const external = binding && !selected.has(binding.to);
    const guideX = guideOf(layer.guideX);
    const guideY = guideOf(layer.guideY);
    const measured = boxes instanceof Map ? boxes.get(layer.id) : (boxes as Readonly<Record<string, Box>>)[layer.id];
    if (external || guideX || guideY) {
      if (!measured) fail("missing-box");
      const box = { ...measured, x: measured.x - (options.bleed ?? 0), y: measured.y - (options.bleed ?? 0) };
      copiedBoxes[layer.id] = box;
      if (external) layer = { ...layer, ...unbindPatch(layer, box) } as Layer;
      if (guideX) layer = { ...layer, ...detachPatch(layer, "x", box) } as Layer;
      if (guideY) layer = { ...layer, ...detachPatch(layer, "y", box) } as Layer;
    }
    if (layer.kind === "text") layer.fontFamily ??= options.fontFamily ?? "poppins";
    if (layer.kind === "barcode" || layer.kind === "qr") {
      layer.value = segments(layer.format ?? layer.value).map((segment) => {
        if ("lit" in segment) return segment.lit;
        const ref = `{${segment.id}${segment.tr ? `|${segment.tr}` : ""}}`;
        if (selected.has(segment.id)) return ref;
        const expanded = expandFormat(ref, textValues);
        if (expanded.missing.length) fail();
        return expanded.text;
      }).join("");
      delete layer.format;
    }
    return layer;
  });
  return { format: "label-lab/layers@1", layers: copies, boxes: copiedBoxes };
}

export function clipboardFontIds(clip: Pick<LayerClipboard, "layers">): Set<ImportedFontId> {
  const ids = new Set<ImportedFontId>();
  for (const layer of clip.layers) {
    if (layer.kind === "text" && layer.fontFamily && isImportedFontId(layer.fontFamily)) ids.add(layer.fontFamily);
  }
  return ids;
}

function encodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function base64Size(base64: unknown): number {
  if (typeof base64 !== "string" || base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(base64)) fail();
  if (base64.length > Math.ceil(MAX_BYTES / 3) * 4) fail("too-large");
  const padding = base64.endsWith("==") ? 2 : Number(base64.endsWith("="));
  if (base64.indexOf("=") !== (padding ? base64.length - padding : -1)) fail();
  return base64.length / 4 * 3 - padding;
}

function decodeBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** The caller supplies packed source bytes, not preview/downsampled images. */
export function clipboardAssets(
  clip: CopiedLayers, images: Readonly<Record<string, LabelAsset>>,
  fonts?: Record<ImportedFontId, ImportedFont>,
): LayerClipboard {
  const carried: LayerClipboard["images"] = {};
  let totalBytes = 0;
  for (const id of clipboardFontIds(clip)) {
    if (!fonts || !Object.hasOwn(fonts, id)) fail("missing-font");
    for (const face of FACES) totalBytes += fonts[id].faces[face].bytes.byteLength;
  }
  if (totalBytes > MAX_BYTES) fail("too-large");
  for (const layer of clip.layers) {
    if (layer.kind !== "image" || !layer.asset || Object.hasOwn(carried, layer.asset)) continue;
    const asset = Object.hasOwn(images, layer.asset) ? images[layer.asset] : undefined;
    if (!asset) fail("missing-image");
    totalBytes += asset.bytes.byteLength;
    if (totalBytes > MAX_BYTES) fail("too-large");
    carried[layer.asset] = { name: asset.name, base64: encodeBytes(asset.bytes) };
  }
  const carriedFonts: Record<ImportedFontId, ImportedFont> = {};
  for (const id of clipboardFontIds(clip)) {
    if (!fonts || !Object.hasOwn(fonts, id)) fail("missing-font");
    carriedFonts[id] = fonts[id];
  }
  const result = { ...clip, images: carried, ...(Object.keys(carriedFonts).length ? { fonts: carriedFonts } : {}) };
  validateClipboard(result);
  return result;
}

/** Share the same id format with ordinary image imports. */
export function mintCustomAssetId(taken?: ReadonlySet<string>): string {
  for (;;) {
    const id = `custom-asset-${crypto.randomUUID().slice(0, 8)}`;
    if (!taken?.has(id)) return id;
  }
}

/** Run once before asynchronous image registration, outside a React updater.
 *  Accepts a clip already checked by readClipboard or clipboardAssets. */
export function rekeyClipboardImages(
  clip: LayerClipboard, taken: Iterable<string> = [],
): { clip: LayerClipboard; images: Record<string, LabelAsset> } {
  const reserved = new Set([...taken, ...Object.keys(clip.images)]);
  const remap = new Map<string, string>();
  const images: Record<string, LabelAsset> = {};
  const encoded: LayerClipboard["images"] = {};
  for (const [old, asset] of Object.entries(clip.images)) {
    const id = mintCustomAssetId(reserved);
    reserved.add(id);
    remap.set(old, id);
    images[id] = { name: asset.name, bytes: decodeBytes(asset.base64) };
    encoded[id] = asset;
  }
  const layers = clip.layers.map((layer) => layer.kind === "image" && layer.asset
    ? { ...layer, asset: remap.get(layer.asset)! } : layer);
  return { clip: { ...clip, layers, images: encoded }, images };
}

/** Optional prepared ids let an updater replay without minting a second set.
 *  All document namespaces are reserved, including disabled variants and
 *  values benched by a master switch. The master is never modified.
 *  Accepts a clip already checked by readClipboard or clipboardAssets. */
export function pasteLayers(doc: Doc, clip: LayerClipboard, preparedIds?: readonly string[]): { doc: Doc; ids: string[] } {
  const taken = new Set(doc.master.layers.map((layer) => layer.id));
  for (const variant of doc.master.variants) for (const id of Object.keys(variant.layers)) taken.add(id);
  for (const record of [doc.label.overrides, doc.label.values, doc.label.dormant?.values]) {
    for (const id of Object.keys(record ?? {})) taken.add(id);
  }
  if (preparedIds && preparedIds.length !== clip.layers.length) fail();
  const ids = clip.layers.map((layer, i) => {
    const kind = layer.kind === "image" && layer.role === "printMask" ? "mask" : layer.kind;
    const id = preparedIds?.[i] ?? mintLayerId(kind, taken);
    if (!id || unsafePath(id) || taken.has(id)) fail();
    taken.add(id);
    return id;
  });
  const remap = new Map(clip.layers.map((layer, i) => [layer.id, ids[i]]));
  const overrides = { ...doc.label.overrides };
  clip.layers.forEach((original, i) => {
    const layer = structuredClone(original);
    layer.id = ids[i];
    if (layer.binding) layer.binding.to = remap.get(layer.binding.to)!;
    if (typeof layer.y === "object") layer.y.below = remap.get(layer.y.below)!;
    if (layer.kind === "barcode" || layer.kind === "qr") {
      layer.value = segments(layer.value).map((segment) => "lit" in segment ? segment.lit
        : `{${remap.get(segment.id)!}${segment.tr ? `|${segment.tr}` : ""}}`).join("");
      delete layer.format;
    }
    overrides[layer.id] = layer;
  });
  return { doc: { ...doc, label: { ...doc.label, overrides } }, ids };
}

/** Bound work before parsing or walking untrusted clipboard objects. */
function validateTree(value: unknown, depth = 0, budget = { nodes: 100000 }): void {
  if (--budget.nodes < 0 || depth > 32) fail("too-large");
  if (typeof value === "number" && (!Number.isFinite(value) || Math.abs(value) > 1e6)) fail();
  if (typeof value === "string" && value.length > MAX_JSON) fail("too-large");
  if (value instanceof Uint8Array) return;
  if (Array.isArray(value)) {
    for (const item of value) validateTree(item, depth + 1, budget);
  } else if (isPlain(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (unsafePath(key)) fail();
      if (key !== "base64" && typeof item === "string" && item.length > 1024 * 1024) fail("too-large");
      validateTree(item, depth + 1, budget);
    }
  }
}

function validateAssetName(name: unknown): void {
  if (typeof name !== "string" || !name || name.length > 255 || /[/\\:]/.test(name)
    || name === "." || name === ".." || name === ".DS_Store" || name.startsWith("._")
    || /^(?:thumbs\.db|desktop\.ini)$/i.test(name)
    || [...name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) fail();
}

function validateClipboard(clip: LayerClipboard, treeChecked = false): void {
  if (!treeChecked) validateTree(clip);
  if (!isPlain(clip) || clip.format !== "label-lab/layers@1" || !Array.isArray(clip.layers)
    || !isPlain(clip.boxes) || !isPlain(clip.images) || (clip.fonts !== undefined && !isPlain(clip.fonts))) fail();
  if (!clip.layers.length) fail();
  if (clip.layers.length > MAX_LAYERS) fail("too-large");
  const imageIds = new Set(clip.layers.filter((layer) => layer?.kind === "image" && layer.asset).map((layer) => (layer as Extract<Layer, { kind: "image" }>).asset));
  const fontIds = clipboardFontIds(clip);
  let bytes = 0;
  for (const [id, asset] of Object.entries(clip.images)) {
    if (!imageIds.has(id) || !isPlain(asset)) fail();
    validateAssetName(id);
    validateAssetName(asset.name);
    const size = base64Size(asset.base64);
    if (!size) fail();
    bytes += size;
    if (bytes > MAX_BYTES) fail("too-large");
  }
  for (const [id, font] of Object.entries(clip.fonts ?? {})) {
    if (!isImportedFontId(id) || !fontIds.has(id) || !/^imported:[0-9a-f]{32}$/.test(id) || !isPlain(font) || typeof font.family !== "string" || !font.family || !isPlain(font.faces)
      || Object.keys(font.faces).length !== FACES.length) fail();
    for (const face of FACES) {
      const asset = font.faces[face];
      if (!isPlain(asset) || !(asset.bytes instanceof Uint8Array) || !asset.bytes.byteLength) fail();
      validateAssetName(asset.name);
      bytes += asset.bytes.byteLength;
      if (bytes > MAX_BYTES) fail("too-large");
    }
  }
  for (const box of Object.values(clip.boxes)) {
    if (!isPlain(box) || ![box.x, box.y, box.w, box.h].every(Number.isFinite) || box.w < 0 || box.h < 0) fail();
  }
  const textIds = new Set(clip.layers.filter((layer) => layer?.kind === "text").map((layer) => layer.id));
  for (const layer of clip.layers) {
    if (!isPlain(layer) || typeof layer.id !== "string" || unsafePath(layer.id)) fail();
    if (layer.kind === "image" && (layer.role === "background" || layer.role === "mask")) fail("page-art");
    // Copies have already flattened guide attachments to source coordinates.
    if (guideOf(layer.guideX) || guideOf(layer.guideY)) fail();
    if (layer.kind === "text" && layer.fontFamily === undefined) fail("missing-font");
    if (layer.kind === "image" && layer.asset && !Object.hasOwn(clip.images, layer.asset)) fail("missing-image");
    if (layer.kind === "barcode" || layer.kind === "qr") {
      if (typeof layer.value !== "string" || layer.format !== undefined || fieldRefs(layer.value).some((id) => !textIds.has(id))) fail();
    }
    for (const key of ["w", "h", "size", "width", "leading", "moduleW"]) {
      const value = (layer as unknown as Record<string, unknown>)[key];
      if (value !== undefined && (typeof value !== "number" || value <= 0)) fail();
    }
  }
  for (const id of fontIds) if (!clip.fonts || !Object.hasOwn(clip.fonts, id)) fail("missing-font");
  const master: Master = { formatVersion: 3, id: "clipboard", name: "Clipboard", layers: clip.layers, variants: [],
    physical: { labelWidthIn: 6, labelHeightIn: 4, bleedIn: 0, canDiameterIn: 2.6 },
    guides: { left: null, center: null, right: null, top: null, bottom: null } };
  parseMaster(master, new Set(Object.keys(clip.fonts ?? {})));
}

/** Serialize an already checked clip. ImportedFont uses typed bytes in memory;
 *  the wire format uses base64. readClipboard is the external trust boundary. */
export function writeClipboard(clip: LayerClipboard): string {
  const text = JSON.stringify(clip, (_key, value: unknown) => value instanceof Uint8Array ? { base64: encodeBytes(value) } : value);
  if (text.length > MAX_JSON) fail("too-large");
  return text;
}

export function readClipboard(text: string): LayerClipboard | null {
  if (typeof text !== "string" || text.length > MAX_JSON) return null;
  try {
    const clip: LayerClipboard = JSON.parse(text);
    validateTree(clip);
    if (!isPlain(clip) || clip.format !== "label-lab/layers@1" || !Array.isArray(clip.layers) || !clip.layers.length || clip.layers.length > MAX_LAYERS) return null;
    if (clip.fonts !== undefined) {
      if (!isPlain(clip.fonts)) return null;
      let bytes = 0;
      const fontIds = clipboardFontIds(clip);
      for (const [id, font] of Object.entries(clip.fonts)) {
        if (!fontIds.has(id as ImportedFontId) || !/^imported:[0-9a-f]{32}$/.test(id) || !isPlain(font) || !isPlain(font.faces)) return null;
        for (const face of FACES) {
          const asset = font.faces[face];
          if (!isPlain(asset) || !isPlain(asset.bytes)) return null;
          if (typeof asset.bytes.base64 !== "string") return null;
          bytes += base64Size(asset.bytes.base64);
          if (bytes > MAX_BYTES) return null;
          asset.bytes = decodeBytes(asset.bytes.base64);
        }
      }
    }
    validateClipboard(clip, true);
    return clip;
  } catch {
    return null;
  }
}
