import { strToU8, type Zippable } from "fflate";
import { t } from "@/i18n";
import { FONT_FAMILIES, type ImportedFontId } from "../fontCatalog";
import { importedFontId, readImportedFont } from "../fontImport";
import { extractAssets, packAssets, type ImportedFont, type LabelAsset } from "../labelfile";
import { masterAssetIds, masterFontIds } from "./editLayers";
import { parseMasterJson, type MasterAssets } from "./files";
import type { Master } from "./layers";
import { changedAssetKeys } from "./masterImpact";

/** Carry the bytes the operator saw, not just a slot name: the next save turn
 * may run after a different file has landed in that slot. */
export type MasterAssetChange = { key: string; required: boolean } & (
  | { kind: "texture" | "mask"; before?: LabelAsset; file?: LabelAsset }
  | { kind: "image"; id: string; before?: LabelAsset; file: LabelAsset }
  | { kind: "font"; id: ImportedFontId; before?: ImportedFont; file: ImportedFont }
);

/** Available images and fonts are scoped to the proposed master, including its
 * variants. A failed decode is not a request to delete a saved layer image. */
export function assetChoices(before: Master, saved: MasterAssets, available: MasterAssets,
  proposed: Master): MasterAssetChange[] {
  const changed = changedAssetKeys(saved, available);
  const choices: MasterAssetChange[] = [];
  const missing = newMissingImages(proposed, saved, { master: before, assets: saved });
  for (const kind of ["texture", "mask"] as const) {
    const key = `page:${kind}`;
    if (changed.has(key)) choices.push({
      key, kind, before: saved[kind], file: available[kind],
      required: missing.some((reference) => reference.fixed && reference.slot === kind),
    });
  }
  const requiredImages = new Set(missing.filter((reference) => reference.slot === "custom").map((reference) => reference.id));
  for (const [id, file] of Object.entries(available.customImages ?? {})) {
    const key = `custom:${id}`;
    if (!changed.has(key)) continue;
    const previous = saved.customImages?.[id];
    // A new reference needs consent for its bytes. An already missing image
    // can be repaired independently of unrelated changes to the master.
    const required = !previous && requiredImages.has(id);
    choices.push({ key, kind: "image", id, before: previous, file, required });
  }
  for (const id of Object.keys(available.fonts ?? {}) as ImportedFontId[]) {
    const key = `font:${id}`;
    if (!changed.has(`${key}/regular`) && !changed.has(`${key}/semibold`) && !changed.has(`${key}/bold`)) continue;
    const previous = saved.fonts?.[id];
    choices.push({ key, kind: "font", id, before: previous, file: available.fonts![id], required: !previous });
  }
  return choices;
}

/** Both the comparison and the writer start with the saved template. Never
 * fill unselected slots from the live label, even on Save Master As. */
export function masterAssetsForSave(master: Master, saved: MasterAssets, selected: readonly MasterAssetChange[]) {
  const assets: MasterAssets = { texture: saved.texture, mask: saved.mask };
  const pending = new Map(selected.map((change) => [change.key, change]));
  for (const change of selected) {
    if (change.kind === "texture" || change.kind === "mask") assets[change.kind] = change.file;
  }
  for (const id of masterAssetIds(master)) {
    const change = pending.get(`custom:${id}`);
    const file = change?.kind === "image" ? change.file : saved.customImages?.[id];
    if (file) (assets.customImages ??= {})[id] = file;
  }
  for (const id of masterFontIds(master)) {
    const change = pending.get(`font:${id}`);
    const font = change?.kind === "font" ? change.file : saved.fonts?.[id];
    if (font) (assets.fonts ??= {})[id] = font;
  }
  const missing = new Set<string>();
  for (const reference of imageReferences(master).values())
    if (!imageFile(reference, assets)) missing.add(reference.id);
  return { assets, missing: missing.size };
}

type MasterSaveBaseline = { master: Master; assets: MasterAssets };
type ImageReference = { id: string; layer: string; slot: "custom" | "texture" | "mask"; fixed: boolean };

/** Page-role layers use their page well regardless of the stored asset id.
 * Reserved ids can also use a custom file when no page well is populated. */
function imageFile(reference: ImageReference, assets: MasterAssets): LabelAsset | undefined {
  if (reference.slot === "custom") return assets.customImages?.[reference.id];
  return assets[reference.slot] ?? (reference.fixed ? undefined : assets.customImages?.[reference.id]);
}

/** Compare reference slots, not global ids: reusing an already missing image on
 * another layer or variant is still a new broken change. Include inherited
 * variant references so removing a working override cannot expose a missing file. */
function imageReferences(master: Master): Map<string, ImageReference> {
  const references = new Map<string, ImageReference>();
  const baseIds = new Set(master.layers.map((layer) => layer.id));
  const add = (scope: string, layerId: string, name: string, asset: unknown, role?: unknown) => {
    if (typeof asset !== "string" || !asset) return;
    let slot: ImageReference["slot"] = "custom";
    if (role === "background") slot = "texture";
    else if (role === "mask") slot = "mask";
    else if (asset === "texture" || asset === "mask") slot = asset;
    references.set(JSON.stringify([scope, layerId]), {
      id: asset, layer: name, slot, fixed: role === "background" || role === "mask",
    });
  };
  for (const layer of master.layers)
    if (layer.kind === "image") add("", layer.id, layer.name, layer.asset, layer.role);
  for (const variant of master.variants) {
    for (const layer of master.layers) {
      if (layer.kind !== "image") continue;
      const patch = variant.layers[layer.id] as { asset?: unknown; name?: string; role?: unknown } | undefined;
      add(variant.id, layer.id, `${variant.name} / ${patch?.name ?? layer.name}`,
        patch && Object.hasOwn(patch, "asset") ? patch.asset : layer.asset,
        patch && Object.hasOwn(patch, "role") ? patch.role : layer.role);
    }
    for (const [id, patch] of Object.entries(variant.layers)) {
      if (baseIds.has(id)) continue;
      const image = patch as { kind?: string; name?: string; asset?: unknown; role?: unknown };
      if (image.kind === "image") add(variant.id, id, `${variant.name} / ${image.name ?? id}`, image.asset, image.role);
    }
  }
  return references;
}

function newMissingImages(master: Master, assets: MasterAssets, baseline?: MasterSaveBaseline): ImageReference[] {
  const previous = baseline ? imageReferences(baseline.master) : undefined;
  const missing: ImageReference[] = [];
  for (const [slot, reference] of imageReferences(master)) {
    if (imageFile(reference, assets)) continue;
    const before = previous?.get(slot);
    if (baseline && before?.id === reference.id && before.slot === reference.slot && before.fixed === reference.fixed
      && !imageFile(before, baseline.assets)) continue;
    missing.push(reference);
  }
  return missing;
}

/** The synchronous review guard. The parser sees the JSON and font inventory
 * that will actually reopen, even when there are no selected promotions. */
export function masterSaveProblem(master: Master, assets: MasterAssets, baseline?: MasterSaveBaseline): string | null {
  try {
    for (const id of masterFontIds(master)) {
      if (!assets.fonts?.[id])
        throw new Error(t("Font {{id}} has no files. Select its files or choose another font.", { id }));
    }
    const json = JSON.stringify(master);
    parseMasterJson(JSON.parse(json), new Set(Object.keys(assets.fonts ?? {})));
    for (const field of ["labelWidthIn", "labelHeightIn", "bleedIn", "canDiameterIn"] as const) {
      const value = master.physical[field];
      if (!Number.isFinite(value) || (field === "bleedIn" ? value < 0 : value <= 0))
        throw new Error(t("Invalid master data: {{field}}.", { field: `physical.${field}` }));
    }
    if (master.fontFamily !== undefined && !Object.hasOwn(FONT_FAMILIES, master.fontFamily) && !assets.fonts?.[master.fontFamily as ImportedFontId])
      throw new Error(t("Invalid master data: {{field}}.", { field: "fontFamily" }));
    const missing = newMissingImages(master, assets, baseline)[0];
    if (missing)
      throw new Error(t("Image {{id}} used by {{layer}} has no file. Select its file or undo this change.", missing));

    // Reuse the container's path rules and size limits without compressing or
    // copying asset bytes. A nested/junk filename must not silently lose a file.
    for (const [id, font] of Object.entries(assets.fonts ?? {})) {
      if (!/^imported:[0-9a-f]{32}$/.test(id) || typeof font.family !== "string" || !font.family.trim() || !(["regular", "semibold", "bold"] as const).every((face) =>
        font.faces?.[face]?.name && font.faces[face].bytes instanceof Uint8Array && font.faces[face].bytes.length))
        throw new Error(t("Font {{id}} is invalid. Import it again or choose another font.", { id }));
    }
    const zip: Zippable = { "master.json": strToU8(json) };
    packAssets(zip, assets);
    const entries: Record<string, Uint8Array> = {};
    for (const [name, entry] of Object.entries(zip))
      entries[name] = (Array.isArray(entry) ? entry[0] : entry) as Uint8Array;
    const reopened = extractAssets(entries);
    const checkFile = (file: LabelAsset | undefined, restored: LabelAsset | undefined) => {
      if (file && (!file.bytes.length || !restored || restored.bytes !== file.bytes || restored.name !== file.name))
        throw new Error(t("File {{name}} cannot be reopened. Replace it before saving the master.", { name: file.name }));
    };
    checkFile(assets.texture, reopened.texture);
    checkFile(assets.mask, reopened.mask);
    for (const [id, file] of Object.entries(assets.customImages ?? {}))
      checkFile(file, reopened.customImages?.[id]);
    for (const [id, font] of Object.entries(assets.fonts ?? {})) {
      const restored = reopened.fonts?.[id as ImportedFontId];
      if (!restored)
        throw new Error(t("Font {{id}} is invalid. Import it again or choose another font.", { id }));
      for (const face of ["regular", "semibold", "bold"] as const) checkFile(font.faces[face], restored.faces[face]);
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** All master writers must await this before choosing/writing a destination.
 * No baseline means a new master must have every image. A baseline permits only
 * unchanged legacy missing reference slots, never a newly broken reference.
 * Font validation is local and does not register or leak fonts into other tabs. */
export async function validateMasterSave(master: Master, assets: MasterAssets, baseline?: MasterSaveBaseline): Promise<void> {
  const problem = masterSaveProblem(master, assets, baseline);
  if (problem) throw new Error(problem);
  for (const [id, font] of Object.entries(assets.fonts ?? {})) {
    try {
      const files = [...new Set((["regular", "semibold", "bold"] as const).map((face) => font.faces[face]))];
      const read = await readImportedFont(files);
      if (read.font.family !== font.family || await importedFontId(font) !== id)
        throw new Error(t("This file's font {{family}} is damaged.", { family: font.family }));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(t("Font {{id}} is invalid: {{error}}. Import it again or choose another font.", { id, error: detail }));
    }
  }
}
