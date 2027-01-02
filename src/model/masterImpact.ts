import type { LabelFile, Layer, Master, TextLayer } from "./layers";
import type { MasterAssets } from "./files";
import { deepEqual } from "./merge";
import { foldLabelScale, resolveLayers } from "./resolveLayers";
import { rebindLabel } from "./rebindLayers";
import { assetBytes, sameBytes, type AssetManifest } from "./masterAssetManifest";
import { parseRuns, printableText } from "../description";

/** A known document, never discovered by walking folders. Contents stay local. */
export type KnownLabel = {
  key: string;
  title: string;
  filePath: string | null;
  /** Browser saves can have a filename without a native path. */
  saved?: boolean;
  label: LabelFile;
  source: "open" | "recent";
  /** Label-owned assets only. These override, rather than include, template art. */
  assets?: MasterAssets;
  /** Lazy label-owned art for previews and live impact checks. */
  getAssets?: () => MasterAssets;
  /** Recent archives expose ownership without inflating their artwork. */
  assetManifest?: AssetManifest;
};

export function canPreviewLabel(entry: KnownLabel): boolean {
  return entry.source === "open" ? !!(entry.assets || entry.getAssets) : !!(entry.filePath && entry.assetManifest);
}

/** Use the same binding as Open for both the estimate and the visual review.
 * Legacy image scales and benched fields depend on the specific revision. */
export function labelForImpact(label: LabelFile, master: Master): LabelFile {
  return rebindLabel(foldLabelScale(label, master), undefined, master).label;
}

/** Raw content changes, independent of layer usage. Filenames and the imported
 * font's display name are not render content. Byte pairs are scanned once. */
export function changedAssetKeys(before: MasterAssets, after: MasterAssets): Set<string> {
  const previous = assetBytes(before);
  const next = assetBytes(after);
  const changed = new Set<string>();
  const compared = new WeakMap<Uint8Array, WeakMap<Uint8Array, boolean>>();
  for (const key of new Set([...previous.keys(), ...next.keys()])) {
    const a = previous.get(key);
    const b = next.get(key);
    if (a === b) continue;
    if (!a || !b || a.length !== b.length) { changed.add(key); continue; }
    let pairs = compared.get(a);
    if (!pairs) { pairs = new WeakMap(); compared.set(a, pairs); }
    let equal = pairs.get(b);
    if (equal === undefined) {
      equal = sameBytes(a, b);
      pairs.set(b, equal);
    }
    if (!equal) changed.add(key);
  }
  return changed;
}

function textFaces(layer: TextLayer): Set<string> {
  const faces = layer.faces ?? { base: "regular", bold: "semibold" };
  let lines = layer.lines;
  if (layer.placeholder && lines.every((line) => !printableText(line.text).trim()))
    lines = [{ ...(lines[0] ?? layer.style), text: layer.placeholder }];
  if (layer.suffix)
    lines = lines.length
      ? [{ ...lines[0], text: lines[0].text + layer.suffix }, ...lines.slice(1)]
      : [{ ...layer.style, text: layer.suffix }];
  const used = new Set<string>();
  for (const line of lines)
    for (const run of parseRuns({ ...line, bold: !!line.bold || !!line.header }))
      if (printableText(run.text)) used.add(run.bold ? faces.bold : faces.base);
  return used;
}

function usesChangedAsset(layers: readonly Layer[], master: Master, changed: ReadonlySet<string>, owned: ReadonlySet<string>): boolean {
  for (const layer of layers) {
    if (layer.kind === "image") {
      // The app binds page roles to loaded slots even when their stored asset
      // is empty. A custom image with a reserved id is not itself a page slot.
      let key = `image:${layer.asset}`;
      if (layer.role === "background") key = "page:texture";
      else if (layer.role === "mask") key = "page:mask";
      if (changed.has(key) && !owned.has(key)) return true;
    } else if (layer.kind === "text") {
      const family = layer.fontFamily ?? master.fontFamily ?? "poppins";
      if (!changed.has(`font:${family}/regular`) && !changed.has(`font:${family}/semibold`)
        && !changed.has(`font:${family}/bold`)) continue;
      for (const face of textFaces(layer)) {
        const key = `font:${family}/${face}`;
        if (changed.has(key) && !owned.has(key)) return true;
      }
    } else if (layer.kind === "barcode" && layer.showDigits !== false) {
      const key = `font:${master.fontFamily ?? "poppins"}/regular`;
      if (changed.has(key) && !owned.has(key)) return true;
    }
  }
  return false;
}

/** Compare the resolved document, not just master IDs or edited paths. Label
 * values/overrides, embedded assets and disabled variants can shield it from
 * a master edit. The estimate lists identities; only an explicit comparison
 * displays the linked label's content. */
export function affectedLabels(
  before: Master, after: Master, known: readonly KnownLabel[],
  beforeAssets: MasterAssets = {}, afterAssets: MasterAssets = {},
): KnownLabel[] {
  const changed = changedAssetKeys(beforeAssets, afterAssets);
  return known.filter((entry) => {
    if (entry.label.masterId !== before.id) return false;
    const resolve = (master: Master) => {
      const label = labelForImpact(entry.label, master);
      return {
        physical: master.physical,
        guides: master.guides,
        fontFamily: master.fontFamily,
        ...resolveLayers(master, label.enabledVariants, label.values, label.overrides),
      };
    };
    const previous = resolve(before);
    const next = resolve(after);
    if (!deepEqual(previous, next)) return true;
    if (!changed.size) return false;
    const assets = entry.assets ?? entry.getAssets?.();
    const owned = new Set(entry.assetManifest?.keys());
    if (assets) for (const key of assetBytes(assets).keys()) owned.add(key);
    return usesChangedAsset(previous.layers, before, changed, owned) || usesChangedAsset(next.layers, after, changed, owned);
  });
}
