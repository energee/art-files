import { approvalDifference, printSignature, type ApprovalSettings } from "@/artworkApproval";
import { assetToFile, rasterPixelsNatural, readCustomImage, readRaster, tintedPng, type CustomFile, type LoadedRaster } from "@/assets/io";
import { EMBEDDABLE_RASTER, rasterKind } from "@/collab";
import type { BatchExportJob } from "@/batchExport";
import { describePrintPreflightIssue } from "@/components/PrintPreflight";
import { prepareRasterTints } from "@/exportRasters";
import { isImportedFontId, type FontFamilyId } from "@/fontCatalog";
import { importedFontId, readImportedFont } from "@/fontImport";
import { loadFonts } from "@/fonts";
import { t } from "@/i18n";
import type { LabelAssets, LabelAsset } from "@/labelfile";
import { convertLabelV2, guideLines } from "@/model/convert";
import type { MasterAssets } from "@/model/files";
import { PAGE_ART_ID, validateLayer, type LabelFile, type Master } from "@/model/layers";
import { rebindLabel } from "@/model/rebindLayers";
import { exportBase, foldLabelScale, titleOf } from "@/model/resolveLayers";
import { layerRows, rowDraws, withPageArt } from "@/model/rows";
import { buildPdfOffThread, type PdfJob } from "@/pdf/offThread";
import type { PlanAssets } from "@/plan";
import { printPreflight } from "@/printPreflight";
import { planOutput } from "@/printPlan";
import { readPrinterProfile } from "@/printerProfiles";
import type { LabelFileV2 } from "@/model/types";

type SavedBatchFile = { label?: LabelFile; v2?: LabelFileV2; legacy?: string; assets: LabelAssets };

async function readBatchRaster(source: LabelAsset): Promise<LoadedRaster> {
  // Saved PNG/JPEG artwork needs only dimensions, not an encoded preview.
  // Older non-embeddable page art uses the same conversion as ordinary Open.
  if (!EMBEDDABLE_RASTER.test(source.name))
    return { ...await readRaster(assetToFile(source)), previewUrl: "" };
  const bitmap = await createImageBitmap(assetToFile(source));
  const pixels = { w: bitmap.width, h: bitmap.height };
  bitmap.close();
  return {
    name: source.name, bytes: source.bytes, srcBytes: source.bytes, previewBytes: source.bytes,
    previewUrl: "", kind: rasterKind(source.name), aspect: pixels.w / pixels.h, pixels,
  };
}

/** A file-only export context. It never registers imported fonts, creates a
 * preview, changes global geometry, or mounts an editor. Original archive
 * assets are released after each check/build rather than across the batch. */
export async function prepareBatchFile(
  unpacked: SavedBatchFile, template: { master: Master; assets: MasterAssets },
  settings: ApprovalSettings, pair: boolean, signal: AbortSignal,
): Promise<{ name: string; warnings: string[]; approved: boolean; build: BatchExportJob["build"] }> {
  signal.throwIfAborted();
  if (!unpacked.label && !unpacked.v2)
    throw new Error(t("Open and save this legacy label before batch export."));
  const { master, assets: masterAssets } = template;
  const converted = unpacked.label ? { label: foldLabelScale(unpacked.label, master), warnings: [] }
    : convertLabelV2(unpacked.v2!, master);
  const local = unpacked.assets;
  const images = { ...masterAssets.customImages, ...local.customImages };
  let original = converted.label;
  // The old collab slots have the same value binding as ordinary Open, but
  // remain local to this job and never mint or store a global asset id.
  for (const role of ["collabLeft", "collabCenter"] as const) if (local[role]) {
    let id = `batch-${role}`;
    while (Object.hasOwn(images, id)) id += "-";
    images[id] = local[role];
    original = { ...original, values: { ...original.values, [role]: id } };
  }
  const rebound = rebindLabel(original, undefined, master);
  const resolved = layerRows(master, rebound.label);
  const errors = Object.entries(resolved.errors);
  if (errors.length) throw new Error(errors.map(([id, error]) => `${id}: ${error}`).join(" · "));
  const imported = { ...masterAssets.fonts, ...local.fonts };
  const fontIds = new Set(Object.keys(imported));
  for (const { layer, variant } of resolved.rows) {
    if (!variant || variant.enabled) validateLayer(structuredClone(layer), "label", fontIds);
  }
  const textureFile = local.texture ?? masterAssets.texture;
  const maskFile = local.mask ?? masterAssets.mask;
  const drawLayers = withPageArt(resolved.rows.filter(rowDraws).map(row => row.layer), !!textureFile, !!maskFile);
  const family: FontFamilyId = master.fontFamily ?? "poppins";
  const sources: Record<string, LabelAsset | undefined> = {
    ...images, [PAGE_ART_ID.background]: textureFile, [PAGE_ART_ID.mask]: maskFile,
  };
  const liveImages: Record<string, CustomFile> = {};
  const custom: NonNullable<PlanAssets["custom"]> = {};
  let texture: LoadedRaster | null = null;
  let mask: LoadedRaster | null = null;
  const referenced = new Set(drawLayers.flatMap(layer => layer.kind === "image" && layer.asset ? [layer.asset] : []));
  for (const id of referenced) {
    signal.throwIfAborted();
    const source = sources[id];
    if (!source) throw new Error(t("Missing artwork. Attach the image or turn this layer off."));
    if (id === PAGE_ART_ID.background || id === PAGE_ART_ID.mask) {
      const raster = await readBatchRaster(source);
      if (id === PAGE_ART_ID.background) texture = raster;
      else mask = raster;
      custom[id] = { aspect: raster.aspect, art: raster.pixels ? { kind: "raster", ...raster.pixels } : undefined };
    } else {
      if (/\.svg$/i.test(source.name)) {
        const decoded = await readCustomImage(assetToFile(source));
        liveImages[id] = { ...decoded, previewUrl: "" };
        custom[id] = { aspect: decoded.aspect, art: decoded.image.kind === "svg" ? decoded.image : undefined };
      } else {
        const raster = await readBatchRaster(source);
        liveImages[id] = {
          name: raster.name, aspect: raster.aspect, pixels: raster.pixels, previewUrl: "",
          image: { kind: raster.kind, bytes: raster.bytes },
        };
        custom[id] = { aspect: raster.aspect, art: raster.pixels ? { kind: "raster", ...raster.pixels } : undefined };
      }
    }
  }
  const fonts = async (id: FontFamilyId) => {
    if (!isImportedFontId(id)) return loadFonts(id);
    const font = imported[id];
    if (!font) throw new Error(t("Font {{id}} is invalid. Import it again or choose another font.", { id }));
    const files = [...new Set(Object.values(font.faces))];
    const checked = await readImportedFont(files);
    if (checked.font.family !== font.family || await importedFontId(font) !== id)
      throw new Error(t("This file's font {{family}} is damaged.", { family: font.family }));
    return { regular: font.faces.regular.bytes, semibold: font.faces.semibold.bytes, bold: font.faces.bold.bytes };
  };
  const assets: PlanAssets = { guides: guideLines(master), custom };
  const output = await planOutput(settings, assets, family, drawLayers, fonts);
  signal.throwIfAborted();
  const names = new Map(drawLayers.map(layer => [layer.id, layer.name]));
  // The parser is needed only after this file's fonts and output are ready.
  const { typographyPreflight } = await import("@/typographyPreflight");
  const issues = [...printPreflight({
    layers: drawLayers, items: output.items, assets, bleedIn: settings.bleedIn,
  }), ...typographyPreflight(drawLayers, family, new Map(Object.entries(output.packs) as [FontFamilyId, typeof output.packs[FontFamilyId]][]))];
  const blockers = issues.filter(issue => issue.severity === "error");
  if (blockers.length) throw new Error(blockers.map(describePrintPreflightIssue).join(" · "));
  const warnings = [...converted.warnings, ...resolved.warnings, ...issues.map(issue => {
    const name = names.get(issue.layerIds[0]);
    return `${name ? `${name}: ` : ""}${describePrintPreflightIssue(issue)}`;
  })];
  const dropped = [...rebound.dropped.values.filter(id => Object.hasOwn(original.values, id)),
    ...rebound.dropped.variants.filter(id => original.enabledVariants.includes(id))];
  if (dropped.length) warnings.push(t("This master no longer contains these saved fields or variants: {{ids}}", { ids: dropped.join(", ") }));
  let approved = false;
  if (original.approval) {
    const current = await printSignature({ drawLayers, family, liveImages, texture, mask, planAssets: () => assets, output }, settings, pair);
    const warning = approvalDifference(original.approval, current);
    approved = !warning;
    if (warning) warnings.push(warning);
  }
  const name = exportBase(drawLayers);
  return {
    name, warnings, approved,
    async *build(operation, completed) {
      operation.throwIfAborted();
      const { plan, tints } = prepareRasterTints(output.items);
      const embedded = Object.fromEntries(Object.entries(liveImages).map(([id, image]) => [id, image.image]));
      for (const { source, target, fill } of tints) {
        const image = liveImages[source]?.image;
        if (image && image.kind !== "svg") embedded[target] = { kind: "png", bytes: await tintedPng(image.bytes, fill) };
        operation.throwIfAborted();
      }
      if (texture) embedded[PAGE_ART_ID.background] = { kind: texture.kind, bytes: texture.bytes };
      if (mask) embedded[PAGE_ART_ID.mask] = { kind: mask.kind, bytes: mask.bytes };
      const pdfAssets: PdfJob["assets"] = {
        fonts: output.packs[family], fontFamilies: output.packs, images: embedded,
        title: titleOf(drawLayers) || t("Untitled"), geometry: settings, cmyk: settings.cmykPdf,
      };
      if (!pair && mask) {
        const pixels = await rasterPixelsNatural(mask.bytes);
        pdfAssets.maskPixels = { data: new Uint8ClampedArray(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength), width: pixels.width, height: pixels.height };
      }
      const printerProfile = settings.printerProfile && await readPrinterProfile(settings.printerProfile);
      for (const plate of pair ? ["art", "mask"] as const : ["print"] as const) {
        operation.throwIfAborted();
        if (completed?.has(plate === "mask" ? "-mask.pdf" : ".pdf")) continue;
        const transfer: ArrayBuffer[] = [];
        if (pdfAssets.maskPixels) transfer.push(pdfAssets.maskPixels.data.buffer as ArrayBuffer);
        const profiled = printerProfile && plate !== "mask" ? { ...pdfAssets, printerProfile } : pdfAssets;
        if (printerProfile && plate !== "mask") transfer.push(printerProfile.bytes.buffer as ArrayBuffer);
        const bytes = await buildPdfOffThread({ plate, items: plan, assets: profiled }, undefined, transfer);
        operation.throwIfAborted();
        yield { suffix: plate === "mask" ? "-mask.pdf" : ".pdf", bytes };
      }
    },
  };
}
