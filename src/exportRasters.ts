import type { Fill } from "./types";
import type { PlacedLayer } from "./planLayers";

export interface RasterTint { source: string; target: string; fill: Fill }

/** Export backends embed pre-tinted pixels. Give each source/fill pair its
 *  own asset key so sharing an upload never changes another layer's colour.
 *  Untinted images and page art keep their original keys and pixels. */
export function prepareRasterTints(items: PlacedLayer[]): {
  plan: PlacedLayer[];
  tints: RasterTint[];
} {
  const used = new Set(items.flatMap((item) =>
    (item.kind === "image" || item.kind === "page") && item.asset ? [item.asset] : []));
  const targets = new Map<string, Map<Fill, string>>();
  const tints: RasterTint[] = [];
  let plan = items;
  for (const [index, item] of items.entries()) {
    if (item.kind !== "image" || !item.asset || !item.tint) continue;
    let fills = targets.get(item.asset);
    if (!fills) targets.set(item.asset, (fills = new Map()));
    let target = fills.get(item.tint);
    if (!target) {
      target = `${item.asset}:tint`;
      while (used.has(target)) target += ":tint";
      used.add(target);
      fills.set(item.tint, target);
      tints.push({ source: item.asset, target, fill: item.tint });
    }
    if (plan === items) plan = items.slice();
    plan[index] = { ...item, asset: target };
  }
  return { plan, tints };
}
