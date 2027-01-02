import { strFromU8, strToU8, Unzip, type Zippable } from "fflate";
import { assetToFile, readCustomImage, readPrintMask, readRaster } from "@/assets/io";
import { FONT_FAMILIES, type ImportedFontId } from "@/fontCatalog";
import { importedFontId } from "@/fontImport";
import { openFont } from "@/fontkit";
import { t } from "@/i18n";
import { extractAssets, legacyJsonText, packAssets, unpackArchive, type ImportedFont, type LabelAsset } from "@/labelfile";
import { inspectMasterHealth, type MasterHealthReport } from "@/masterHealth";
import { isRecord, masterJsonEntry, packMaster, parseMasterJson, unpackMaster, type MasterAssets } from "@/model/files";
import { deepMerge } from "@/model/merge";
import type { Master } from "@/model/layers";

type RecordData = Record<string, unknown>;
export interface RepairLayer { id: string; variant?: string; label: string; value: RecordData }
export interface MasterRepair {
  json: RecordData;
  assets: MasterAssets;
  location: string;
  changes: string[];
  imageRepairs: { id: string; kind: "page" | "printMask" | "image" }[];
  damagedFonts: string[];
  preservationErrors: string[];
  report: MasterHealthReport;
  fontProblems: string[];
}

/** Include inherited base layers in every variant; a base repair must be safe in all of them. */
export function repairLayers(json: RecordData): RepairLayer[] {
  const base = Array.isArray(json.layers) ? json.layers.filter(isRecord) : [];
  const result: RepairLayer[] = base.filter((layer) => typeof layer.id === "string").map((value) => ({ id: value.id as string, value, label: t("Base master") }));
  for (const variant of Array.isArray(json.variants) ? json.variants : []) {
    if (!isRecord(variant) || typeof variant.id !== "string" || !isRecord(variant.layers)) continue;
    const ids = new Set([...base.map((layer) => layer.id), ...Object.keys(variant.layers)]);
    for (const id of ids) {
      if (typeof id !== "string") continue;
      const original = base.find((layer) => layer.id === id);
      const patch = Object.hasOwn(variant.layers, id) ? variant.layers[id] : undefined;
      let value = original;
      if (isRecord(patch)) value = original ? deepMerge(original, patch) : { ...patch, id };
      if (value) result.push({ id, variant: variant.id, value, label: t("Variant {{variant}}", { variant: variant.name || variant.id }) });
    }
  }
  return result;
}

function binding(value: RecordData): { to: string; side: string; gap: number } | undefined {
  if (isRecord(value.binding) && typeof value.binding.to === "string") return { to: value.binding.to, side: String(value.binding.side), gap: Number(value.binding.gap) };
  if (isRecord(value.y) && typeof value.y.below === "string") return { to: value.y.below, side: "bottom", gap: Number(value.y.gap) };
}

export function brokenRepairBindings(json: RecordData): RepairLayer[] {
  const layers = repairLayers(json);
  return layers.filter((source) => {
    const seen = new Set([source.id]);
    let at = source;
    let nextBinding = binding(at.value);
    while (nextBinding) {
      const next = layers.find((layer) => layer.variant === source.variant && layer.id === nextBinding!.to);
      if (!next || (source.value.enabled && !next.value.enabled) || seen.has(next.id)) return true;
      seen.add(next.id);
      at = next;
      nextBinding = binding(at.value);
    }
    return false;
  });
}

export function missingRepairImages(repair: MasterRepair): RepairLayer[] {
  return repairLayers(repair.json).filter(({ value }) => {
    if (value.kind !== "image" || typeof value.asset !== "string" || !value.asset) return false;
    const slot = value.role === "background" ? "texture" : value.role === "mask" ? "mask" : value.asset;
    const asset = slot === "texture" || slot === "mask" ? repair.assets[slot] : repair.assets.customImages?.[slot];
    return !asset?.bytes.length;
  });
}

function checkRepairSize(json: RecordData, assets: MasterAssets): void {
  packAssets({ "master.json": strToU8(JSON.stringify(json)) }, assets);
}

async function checkRepairFont(id: string, font: ImportedFont): Promise<void> {
  for (const face of Object.values(font.faces)) {
    if (!face.name || /[\u0000-\u001f\u007f/\\:*?"<>|]/.test(face.name) || face.name.startsWith("._"))
      throw new Error(t("Choose a valid bundled or imported font."));
    openFont(face.bytes);
  }
  if (await importedFontId(font) !== id) throw new Error(t("Choose a valid bundled or imported font."));
}

async function refreshRepair(repair: MasterRepair): Promise<MasterRepair> {
  const report = await inspectMasterHealth(repair.json, repair.assets, repair.location);
  const families = new Set<string>([...repair.damagedFonts]);
  if (typeof repair.json.fontFamily === "string") families.add(repair.json.fontFamily);
  for (const { value } of repairLayers(repair.json)) if (typeof value.fontFamily === "string") families.add(value.fontFamily);
  for (const id of Object.keys(repair.assets.fonts ?? {})) families.add(id);
  const fontProblems: string[] = [];
  for (const id of families) {
    if (Object.hasOwn(FONT_FAMILIES, id)) continue;
    const font = repair.assets.fonts?.[id as ImportedFontId];
    try {
      if (!font) throw new Error();
      await checkRepairFont(id, font);
    } catch { fontProblems.push(id); }
  }
  return { ...repair, report, fontProblems };
}

export async function beginMasterRepair(json: unknown, assets: MasterAssets, location: string): Promise<MasterRepair> {
  if (!isRecord(json) || json.formatVersion !== 3 || !Array.isArray(json.layers) || !Array.isArray(json.variants))
    throw new Error(t("This file cannot be repaired safely. A version 3 master with readable layers is required."));
  return refreshRepair({ json: structuredClone(json), assets: { ...assets }, location, changes: [], imageRepairs: [], damagedFonts: [], preservationErrors: [], report: { location, checked: [], findings: [] }, fontProblems: [] });
}

/** Recover independent asset groups, including healthy fonts beside a damaged one. */
export async function beginMasterRepairBytes(bytes: Uint8Array, location: string): Promise<MasterRepair> {
  const legacy = legacyJsonText(bytes);
  if (legacy !== undefined) return beginMasterRepair(JSON.parse(legacy), {}, location);
  const entries = unpackArchive(bytes);
  const metadata = masterJsonEntry(entries);
  const groups = new Map<string, Record<string, Uint8Array>>();
  for (const [path, value] of Object.entries(entries)) {
    if (path === "master.json" || path.endsWith("/")) continue;
    const key = path.startsWith("fonts/") ? path.split("/").slice(0, 2).join("/") : "images";
    const group = groups.get(key) ?? {};
    group[path] = value;
    groups.set(key, group);
  }
  let assets: MasterAssets = {};
  const damagedFonts: string[] = [];
  const preservationErrors: string[] = [];
  const names = new Set<string>();
  const listing = new Unzip((file) => {
    const path = file.name;
    if (path.endsWith("/") || path.split("/").some((part) => part === "__MACOSX" || part === ".DS_Store" || part.startsWith("._") || /^(thumbs\\.db|desktop\\.ini)$/i.test(part))) return;
    if (names.has(path) || !Object.hasOwn(entries, path)) preservationErrors.push(path);
    names.add(path);
  });
  for (let at = 0; at < bytes.length; at += 65536) listing.push(bytes.subarray(at, at + 65536), at + 65536 >= bytes.length);
  for (const [group, files] of groups) {
    try {
      const extracted = extractAssets(files);
      assets = { ...assets, ...extracted, fonts: { ...assets.fonts, ...extracted.fonts } };
      // Reject data the existing writer cannot represent rather than silently dropping it.
      const packedAssets: Zippable = {};
      packAssets(packedAssets, extracted);
      for (const [path, original] of Object.entries(files)) {
        const entry = packedAssets[path];
        const packed = Array.isArray(entry) ? entry[0] : entry;
        if (!(packed instanceof Uint8Array) || packed.length !== original.length || !packed.every((value, index) => value === original[index])) preservationErrors.push(path);
      }
    } catch (error) {
      if (/^fonts\/[^/]+$/.test(group)) damagedFonts.push(`imported:${group.slice(6)}`);
      else throw error;
    }
  }
  const repair = await beginMasterRepair(JSON.parse(strFromU8(metadata)), assets, location);
  return refreshRepair({ ...repair, damagedFonts, preservationErrors });
}

function patchLayer(json: RecordData, target: RepairLayer, patch: RecordData): void {
  const original = repairLayers(json).find((layer) => layer.id === target.id && layer.variant === target.variant);
  if (!original) throw new Error(t("The repair target is no longer available. Check the master again."));
  if (target.variant) {
    const variant = (json.variants as RecordData[]).find((value) => value.id === target.variant)!;
    const layers = variant.layers as Record<string, RecordData>;
    const previous = Object.hasOwn(layers, target.id) ? layers[target.id] : {};
    variant.layers = { ...layers, [target.id]: { ...previous, ...patch } };
  } else {
    Object.assign((json.layers as RecordData[]).find((value) => value.id === target.id)!, patch);
  }
}

async function decodeRepairImage(asset: LabelAsset, kind: "page" | "printMask" | "image"): Promise<LabelAsset> {
  const extension = asset.name.split(".").pop()?.toLowerCase();
  if (!asset.name || /[\u0000-\u001f\u007f/\\:*?"<>|]/.test(asset.name) || asset.name.startsWith("._") || !asset.bytes.length ||
    !["png", "jpg", "jpeg", "webp", ...(kind === "page" ? [] : ["svg"])].includes(extension ?? ""))
    throw new Error(t("Choose a readable replacement image."));
  const bytes = asset.bytes;
  const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const webp = bytes.length >= 12 && strFromU8(bytes.subarray(0, 4)) === "RIFF" && strFromU8(bytes.subarray(8, 12)) === "WEBP";
  if ((extension === "png" && !png) || ((extension === "jpg" || extension === "jpeg") && !jpeg) || (extension === "webp" && !webp))
    throw new Error(t("Choose a readable replacement image."));
  const file = assetToFile(asset);
  if (kind === "page") await readRaster(file);
  else if (kind === "printMask") {
    const decoded = await readPrintMask(file);
    if (decoded.image.kind !== "png") throw new Error(t("Choose a readable replacement image."));
    return { name: decoded.name, bytes: decoded.image.bytes };
  } else await readCustomImage(file);
  return asset;
}

export async function repairMasterImage(repair: MasterRepair, target: RepairLayer, asset: LabelAsset): Promise<MasterRepair> {
  const actual = missingRepairImages(repair).find((layer) => layer.id === target.id && layer.variant === target.variant);
  if (!actual) throw new Error(t("The repair target is no longer available. Check the master again."));
  target = actual;
  const json = structuredClone(repair.json);
  const assets = { ...repair.assets };
  const slot = target.value.role === "background" ? "texture" : target.value.role === "mask" ? "mask" : target.value.asset;
  const kind = slot === "texture" || slot === "mask" ? "page" : target.value.role === "printMask" ? "printMask" : "image";
  // Bound the picked bytes before allocating decoder or conversion resources.
  packAssets({}, { customImages: { replacement: asset } });
  asset = await decodeRepairImage(asset, kind);
  let assetId: string;
  if (slot === "texture" || slot === "mask") {
    assetId = slot;
    assets[slot] = asset;
  } else {
    assetId = `repair-${crypto.randomUUID()}`;
    assets.customImages = { ...assets.customImages, [assetId]: asset };
    patchLayer(json, target, { asset: assetId });
  }
  checkRepairSize(json, assets);
  return refreshRepair({ ...repair, json, assets, imageRepairs: [...repair.imageRepairs, { id: assetId, kind }], changes: [...repair.changes, t("Relinked {{layer}} to {{file}}", { layer: `${target.label}: ${target.value.name || target.id}`, file: asset.name })] });
}

export async function repairMasterFont(repair: MasterRepair, previous: string, replacement: string, font?: ImportedFont): Promise<MasterRepair> {
  if (!repair.fontProblems.includes(previous)) throw new Error(t("The repair target is no longer available. Check the master again."));
  if (font) await checkRepairFont(replacement, font);
  else if (!Object.hasOwn(FONT_FAMILIES, replacement)) throw new Error(t("Choose a valid bundled or imported font."));
  const json = structuredClone(repair.json);
  if (json.fontFamily === previous) json.fontFamily = replacement;
  for (const layer of json.layers as RecordData[]) if (layer.fontFamily === previous) layer.fontFamily = replacement;
  for (const variant of json.variants as RecordData[]) if (isRecord(variant.layers))
    for (const patch of Object.values(variant.layers)) if (isRecord(patch) && patch.fontFamily === previous) patch.fontFamily = replacement;
  const fonts = { ...repair.assets.fonts };
  delete fonts[previous as ImportedFontId];
  if (font) fonts[replacement as ImportedFontId] = font;
  const assets = { ...repair.assets, fonts };
  checkRepairSize(json, assets);
  return refreshRepair({ ...repair, json, assets, damagedFonts: repair.damagedFonts.filter((id) => id !== previous), changes: [...repair.changes, t("Replaced font {{old}} with {{font}}", { old: previous, font: font?.family || FONT_FAMILIES[replacement as keyof typeof FONT_FAMILIES].label })] });
}

export async function repairMasterBinding(repair: MasterRepair, target: RepairLayer, to: string | null): Promise<MasterRepair> {
  const before = brokenRepairBindings(repair.json);
  const actual = before.find((layer) => layer.id === target.id && layer.variant === target.variant);
  if (!actual) throw new Error(t("The repair target is no longer available. Check the master again."));
  target = actual;
  const json = structuredClone(repair.json);
  const old = binding(target.value);
  patchLayer(json, target, { y: typeof target.value.y === "number" ? target.value.y : 0, binding: to === null ? null : { to, side: old?.side ?? "bottom", gap: old?.gap ?? 0 } });
  const after = brokenRepairBindings(json);
  if (after.some((layer) => (layer.id === target.id && (!target.variant || layer.variant === target.variant)) || !before.some((previous) => previous.id === layer.id && previous.variant === layer.variant)))
    throw new Error(t("This target would leave a missing, disabled or cyclic layer reference. Choose another target or detach."));
  return refreshRepair({ ...repair, json, changes: [...repair.changes, to === null ? t("Detached {{layer}}", { layer: `${target.label}: ${target.value.name || target.id}` }) : t("Retargeted {{layer}} to {{target}}", { layer: `${target.label}: ${target.value.name || target.id}`, target: to })] });
}

/** No write is permitted until the exact staged archive reopens and passes health checks. */
export async function validateMasterRepair(repair: MasterRepair): Promise<{ master: Master; assets: MasterAssets }> {
  const current = await refreshRepair(repair);
  if (!repair.changes.length || repair.preservationErrors.length || repair.damagedFonts.length || current.fontProblems.length)
    throw new Error(t("Resolve all findings before saving. Unsupported archive data cannot be discarded."));
  const report = current.report;
  if (report.findings.length) throw new Error(report.findings.map((finding) => finding.detail).join("\n"));
  const master = parseMasterJson(structuredClone(repair.json), new Set(Object.keys(repair.assets.fonts ?? {})));
  const reopened = unpackMaster(packMaster(master, repair.assets));
  for (const { id, kind } of repair.imageRepairs) {
    const asset = id === "texture" || id === "mask" ? reopened.assets[id] : reopened.assets.customImages?.[id];
    if (!asset) throw new Error(t("Choose a readable replacement image."));
    await decodeRepairImage(asset, kind);
  }
  const checked = await inspectMasterHealth(reopened.master, reopened.assets, repair.location);
  if (checked.findings.length) throw new Error(checked.findings.map((finding) => finding.detail).join("\n"));
  return reopened;
}
