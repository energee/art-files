import { checkLabelBindings, type Doc } from "./edit";
import type { MasterAssets } from "./files";
import { validateLayer, type ImageLayer, type Master } from "./layers";
import { changedAssetKeys } from "./masterImpact";
import { mergeMasterAssets } from "./mergeMasterAssets";
import { rebindLabel } from "./rebindLayers";
import { layerRows, rowDraws } from "./rows";

function imageAsset(layer: ImageLayer, assets: MasterAssets) {
  if (layer.role === "background") return assets.texture;
  if (layer.role === "mask") return assets.mask;
  return assets.customImages?.[layer.asset];
}

/** Preview the same rebind we commit. Only report newly hidden content:
 * an unrelated value already on the bench isn't lost a second time. */
export function planMasterSwitch(current: Doc, target: Master, assets: MasterAssets,
  before: MasterAssets, local: MasterAssets) {
  const { label, dropped } = rebindLabel(current.label, current.master, target);
  const next = checkLabelBindings({ master: target, label });
  const rows = layerRows(current.master, current.label).rows;
  const afterRows = new Map(layerRows(target, label).rows.map((r) => [r.layer.id, r]));
  const fontIds = new Set([...Object.keys(assets.fonts ?? {}), ...Object.keys(before.fonts ?? {})]);
  for (const { layer, variant } of afterRows.values()) {
    if (!variant || variant.enabled) validateLayer(structuredClone(layer), "label", fontIds);
  }
  const names = new Map(rows.map(({ layer }) => [layer.id, layer.name]));
  const fields = new Set(dropped.values.filter((id) => Object.hasOwn(current.label.values, id)));
  const variants = current.master.variants.filter((v) => current.label.enabledVariants.includes(v.id)
    && dropped.variants.includes(v.id)).map((v) => v.name);
  const after = mergeMasterAssets(assets, local);
  const artwork = new Set<string>();
  const hidden = new Set<string>();
  for (const row of rows) {
    const { layer } = row;
    const following = afterRows.get(layer.id);
    const lost = !following || following.layer.kind !== layer.kind || (rowDraws(row) && !rowDraws(following));
    if (lost) {
      if (Object.hasOwn(current.label.values, layer.id)) fields.add(layer.id);
      else if (rowDraws(row) || row.overridden) hidden.add(layer.name);
    }
    if (layer.kind !== "image") continue;
    const image = imageAsset(layer, before);
    if (!image) continue;
    const file = following?.layer.kind === "image" ? imageAsset(following.layer, after) : undefined;
    if (lost || !file || changedAssetKeys({ texture: image }, { texture: file }).size) artwork.add(image.name);
  }
  // Template slots may be present even on a master without a page-art row.
  for (const slot of ["texture", "mask"] as const) {
    const file = before[slot];
    if (file && changedAssetKeys({ [slot]: file }, { [slot]: after[slot] }).size) artwork.add(file.name);
  }
  const displaced = {
    fields: [...fields].map((id) => names.get(id) ?? id),
    variants, artwork: [...artwork], layers: [...hidden],
  };
  return { next, dropped, before, after, displaced, needsReview: Object.values(displaced).some((items) => items.length > 0) };
}
