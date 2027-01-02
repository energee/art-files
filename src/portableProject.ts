import { strFromU8, strToU8, zipSync } from "fflate";
import { mimeFor } from "@/collab";
import { bytesPart } from "@/filePickers";
import { t } from "@/i18n";
import { extractAssets, unpackArchive, type LabelAsset, type LabelAssets } from "@/labelfile";
import { svgAspect } from "@/logo";
import { newMasterId } from "@/masters";
import { heldAssetIds, masterFontIds } from "@/model/edit";
import { packLabel, packMaster, parseLabel, parseMasterJson, type MasterAssets } from "@/model/files";
import type { LabelFile, Master } from "@/model/layers";
import { masterAssetsForSave, masterSaveProblem, validateMasterSave } from "@/model/masterPromotion";
import { resolveLayers } from "@/model/resolveLayers";
import { PORTABLE_PROJECT_CAP, readPortableZip } from "@/portableZip";

export const isPortableProjectName = (name: string) => /\.zip$/i.test(name);

/** A ZIP import is an isolated copy, never authority to read a hint, replace
 * a library master, or reuse the package's own save target. Validate every
 * member before returning anything the editor can install. */
export async function readPortableProject(bytes: Uint8Array): Promise<PortableProjectInput & { name: string; masterBytes: Uint8Array }> {
  const files = readPortableZip(bytes, "project");
  const names = Object.keys(files);
  const masterName = names.find(name => /\.master$/i.test(name));
  const labelName = names.find(name => /\.label$/i.test(name));
  if (!masterName || !labelName)
    throw new Error(t("The portable project ZIP must contain one .label and one .master file."));
  const budget = { used: 0 };
  const template = readPortableZip(files[masterName], "master", budget);
  const local = readPortableZip(files[labelName], "label", budget);
  if (!template["master.json"] || !local["label.json"])
    throw new Error(t("The portable project ZIP must contain one .label and one .master file."));
  const masterAssets = extractAssets(template);
  const labelAssets = extractAssets(local);
  const master = parseMasterJson(JSON.parse(strFromU8(template["master.json"])), new Set(Object.keys(masterAssets.fonts ?? {})));
  const parsed = parseLabel(JSON.parse(strFromU8(local["label.json"])));
  if (!("masterId" in parsed) || parsed.masterId !== master.id
    || (parsed.masterHint !== undefined && parsed.masterHint !== `./${masterName}`))
    throw new Error(t("The portable project's label does not match its included master."));
  await validateMasterSave(master, masterAssets);
  await validateMasterSave({ ...master, fontFamily: undefined, layers: [], variants: [] }, labelAssets);
  validatePair(master, parsed, masterAssets, labelAssets);
  const checked: ImageChecks = { bitmaps: new Set(), svgs: new Set() };
  await validateImages(masterAssets, checked);
  await validateImages(labelAssets, checked);
  const isolated = { ...master, id: newMasterId() };
  const label = { ...parsed, masterId: isolated.id, masterHint: undefined };
  return { name: labelName, master: isolated, label, masterAssets, labelAssets, masterBytes: packMaster(isolated, masterAssets) };
}

export interface PortableProjectInput {
  master: Master;
  label: LabelFile;
  /** Saved template-owned bytes, never the editor's merged artwork wells. */
  masterAssets: MasterAssets;
  /** Label-local artwork and the registered fonts the document references. */
  labelAssets: LabelAssets;
}

function portableStem(name: string): string {
  const stem = (name.split(/[/\\]/).pop() ?? "").replace(/\.zip$/i, "")
    .replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return !stem || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem) ? "project" : stem;
}

/** New metadata only: the potentially large source buffers remain shared. */
function portableAssets(assets: MasterAssets): MasterAssets {
  const names = new Map<LabelAsset, LabelAsset>();
  const file = (asset: LabelAsset): LabelAsset => {
    let named = names.get(asset);
    if (!named) {
      named = { name: asset.name.split(/[/\\]/).pop() ?? "", bytes: asset.bytes };
      names.set(asset, named);
    }
    return named;
  };
  return {
    texture: assets.texture && file(assets.texture),
    mask: assets.mask && file(assets.mask),
    customImages: assets.customImages && Object.fromEntries(Object.entries(assets.customImages).map(([id, asset]) => [id, file(asset)])),
    fonts: assets.fonts && Object.fromEntries(Object.entries(assets.fonts).map(([id, font]) => [id, {
      family: font.family,
      faces: { regular: file(font.faces.regular), semibold: file(font.faces.semibold), bold: file(font.faces.bold) },
    }])),
  };
}

type ImageChecks = { bitmaps: Set<Uint8Array>; svgs: Set<Uint8Array> };

/** Mirror Open: page wells decode as bitmaps, while custom SVGs use the logo
 * parser. Decode sequentially without rendering a page or retaining pixels. */
async function validateImages(assets: MasterAssets, checked: ImageChecks): Promise<void> {
  async function image(asset: LabelAsset | undefined, page: boolean) {
    if (!asset) return;
    const paths = !page && mimeFor(asset.name) === "image/svg+xml";
    const seen = paths ? checked.svgs : checked.bitmaps;
    if (seen.has(asset.bytes)) return;
    seen.add(asset.bytes);
    try {
      if (paths) svgAspect(strFromU8(asset.bytes));
      else {
        const bitmap = await createImageBitmap(new Blob([bytesPart(asset.bytes)], { type: mimeFor(asset.name) }));
        try {
          if (!(bitmap.width > 0 && bitmap.height > 0)) throw new Error();
        } finally { bitmap.close(); }
      }
    } catch {
      throw new Error(t("File {{name}} cannot be reopened. Replace it before exporting the project.", { name: asset.name }));
    }
  }
  await image(assets.texture, true);
  await image(assets.mask, true);
  for (const asset of Object.values(assets.customImages ?? {})) await image(asset, false);
}

function validatePair(master: Master, label: LabelFile, masterAssets: MasterAssets, local: MasterAssets): void {
  const combined: MasterAssets = {
    texture: local.texture ?? masterAssets.texture,
    mask: local.mask ?? masterAssets.mask,
    customImages: { ...masterAssets.customImages, ...local.customImages },
    fonts: { ...masterAssets.fonts, ...local.fonts },
  };
  // Include off variants and disabled layers: an archived project must not lose
  // an asset merely because the current canvas doesn't draw it.
  for (const variants of [label.enabledVariants, [], ...master.variants.map(({ id }) => [id])]) {
    const { layers } = resolveLayers(master, variants, label.values, label.overrides, { keepDisabled: true });
    const problem = masterSaveProblem({ ...master, layers, variants: [] }, combined);
    if (problem) throw new Error(problem);
  }
}

/** A portable ZIP has exactly two ordinary, independently readable v3 files.
 * No library registration, save binding, source path, or document edit occurs.
 * The caller snapshots these inputs before its first await. */
export async function buildPortableProject(input: PortableProjectInput, name: string): Promise<Uint8Array> {
  const stem = portableStem(name);
  const id = newMasterId();
  const master = { ...input.master, id };
  const label: LabelFile = { ...input.label, masterId: id, masterHint: `./${stem}.master` };
  const template = masterAssetsForSave(master, input.masterAssets, []).assets;
  // An unsaved font-family edit can reference a newly imported font. Only
  // families explicitly named by the master may enter its template file.
  for (const family of masterFontIds(master)) {
    const font = template.fonts?.[family] ?? input.labelAssets.fonts?.[family];
    if (font) (template.fonts ??= {})[family] = font;
  }
  const masterAssets = portableAssets(template);
  const held = heldAssetIds(master, label);
  const local = portableAssets({
    texture: input.labelAssets.texture,
    mask: input.labelAssets.mask,
    customImages: Object.fromEntries(Object.entries(input.labelAssets.customImages ?? {})
      .filter(([asset]) => held.has(asset))),
    fonts: input.labelAssets.fonts,
  });
  // ArtworkOrigins already excluded inherited art. Even a byte-identical
  // remaining image is an explicit local override, not a template dependency.
  for (const family of Object.keys(local.fonts ?? {}) as (keyof NonNullable<MasterAssets["fonts"]>)[])
    if (masterAssets.fonts?.[family]) delete local.fonts![family];

  // The importer shares one budget across the two nested containers. Count
  // the exact entries (including repeated face files) without copying images.
  let projectSize = strToU8(JSON.stringify(master, null, 2)).length + strToU8(JSON.stringify(label, null, 2)).length;
  for (const assets of [masterAssets, local]) {
    projectSize += (assets.texture?.bytes.length ?? 0) + (assets.mask?.bytes.length ?? 0);
    for (const asset of Object.values(assets.customImages ?? {})) projectSize += asset.bytes.length;
    for (const font of Object.values(assets.fonts ?? {})) {
      projectSize += strToU8(font.family).length;
      for (const face of ["regular", "semibold", "bold"] as const) projectSize += font.faces[face].bytes.length;
    }
  }
  if (projectSize > PORTABLE_PROJECT_CAP)
    throw new Error(t("The portable project ZIP exceeds the 256 MiB project limit."));

  await validateMasterSave(master, masterAssets);
  // Validate the local container and all its font bytes without requiring it
  // to carry dependencies deliberately supplied by its paired master.
  await validateMasterSave({ ...master, fontFamily: undefined, layers: [], variants: [] }, local);
  validatePair(master, label, masterAssets, local);
  const checked: ImageChecks = { bitmaps: new Set(), svgs: new Set() };
  await validateImages(masterAssets, checked);
  await validateImages(local, checked);

  const masterBytes = packMaster(master, masterAssets);
  const labelBytes = packLabel(label, local);
  // Reopen the exact written JSON through the existing parsers. Asset path,
  // size, font and decode checks above share the ordinary Open/Save contracts;
  // inflating just the JSON avoids a second copy of every embedded image.
  const reopenedMaster = parseMasterJson(JSON.parse(strFromU8(unpackArchive(masterBytes, path => path === "master.json")["master.json"])),
    new Set(Object.keys(masterAssets.fonts ?? {})));
  const reopenedLabel = parseLabel(JSON.parse(strFromU8(unpackArchive(labelBytes, path => path === "label.json")["label.json"])));
  if (!("masterId" in reopenedLabel) || reopenedLabel.masterId !== reopenedMaster.id || reopenedLabel.masterHint !== `./${stem}.master`)
    throw new Error(t("The portable project could not be reopened."));
  validatePair(reopenedMaster, reopenedLabel, masterAssets, local);
  // The nested files already store compressed images unchanged. Do not
  // recompress them or make duplicate asset trees in the outer archive.
  const bytes = zipSync({ [`${stem}.label`]: labelBytes, [`${stem}.master`]: masterBytes }, { level: 0 });
  if (bytes.length > PORTABLE_PROJECT_CAP)
    throw new Error(t("The portable project ZIP exceeds the 256 MiB project limit."));
  return bytes;
}
