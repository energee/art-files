// src/model/rows.ts — what the ONE Layers list shows (spec 2026-09-04: UI).
// The rows are the RESOLVED layers (every enabled variant's diff and the
// label's values merged in, disabled layers kept so they can be switched
// back on), in draw order, plus the layers a switched-OFF variant would add
// — shown raw from that variant's diff (plus any value this label already
// holds for them), badged and dimmed — so a filler can
// see what turning the variant on brings. Pure; App memoizes it per
// master/label change and hands it to LayerList and the inspector.
import { PAGE_ART_ID, type LabelFile, type Layer, type Master } from "./layers";
import { isLabelOnly } from "./editLayers";
import { resolveLayers, withStoredValue } from "./resolveLayers";

/** A page role draws the loaded slot even if its stored asset ID is empty.
 * Both the live editor and the master comparison must bind the same way. */
export function withPageArt(layers: Layer[], hasTexture: boolean, hasMask: boolean): Layer[] {
  return layers.map((layer) => {
    if (layer.kind !== "image" || (layer.role !== "background" && layer.role !== "mask")) return layer;
    const has = layer.role === "background" ? hasTexture : hasMask;
    return { ...layer, asset: has ? PAGE_ART_ID[layer.role] : "" };
  });
}

/** A variant as the list's chips and badges see it. */
export interface VariantChip { id: string; name: string; enabled: boolean }

export interface LayerRow {
  /** The resolved layer (or the raw diff entry of an off variant's added
   *  layer, with this label's stored value put on it unvalidated). */
  layer: Layer;
  /** The variant that ADDS this layer (an id the master lacks) or, on a master
   *  layer, the last enabled variant that overrides it (then `variantOverridden`
   *  is set too, and the chip reads "Changed by" rather than "Added by"). */
  variant?: VariantChip;
  /** An enabled VARIANT changes part of this master layer — the variant that
   *  does, so the row can name it. A variant is a whole alternative version of
   *  the template, not a bag of extra layers: it may move, recolour or retype
   *  anything the master set (the Collab variant moves the logo). Kept apart
   *  from `overridden` because the two have different blast radii — resetting
   *  this one edits the MASTER FILE. */
  variantOverridden?: VariantChip;
  /** THIS label overrides part of the layer's design (position, type, colour,
   *  name, power or lock): what the row menu's Reset to Master clears. A fill
   *  value is not one, since a reset keeps content; nor is a label-only
   *  layer, whose override is its only definition (isLabelOnly). */
  overridden?: boolean;
  /** Label-only layers reorder within the label's own stack. */
  labelOnly?: boolean;
}

export function variantChips(master: Master, label: LabelFile): VariantChip[] {
  return master.variants.map((v) => ({
    id: v.id, name: v.name, enabled: label.enabledVariants.includes(v.id),
  }));
}

/** The row's layer draws: its own power is on, and so is the variant that
 *  adds it, if any. What the list dims, and what the preview and exports skip. */
export function rowDraws(row: LayerRow): boolean {
  return row.layer.enabled && (!row.variant || row.variant.enabled);
}

/** The list's rows in draw order (back to front). Also the resolver's
 *  warnings/errors, so App resolves once per change. */
export function layerRows(master: Master, label: LabelFile): {
  rows: LayerRow[]; warnings: string[]; errors: Record<string, string>;
} {
  const resolved = resolveLayers(
    master, label.enabledVariants, label.values, label.overrides, { keepDisabled: true });
  const masterIds = new Set(master.layers.map((l) => l.id));
  const chips = new Map(variantChips(master, label).map((c) => [c.id, c]));
  const adder = (id: string) => master.variants.find((v) => id in v.layers && !masterIds.has(id));
  const byId = new Map(master.variants.map((v) => [v.id, v]));
  // Last enabled variant wins, so walk them back to front.
  const enabled = [...label.enabledVariants].reverse().map((id) => byId.get(id));
  const rows: LayerRow[] = resolved.layers.map((layer) => {
    // The last enabled variant that touches this layer — the one whose value
    // actually wins, so it is the one worth naming.
    const touching = enabled.find((v) => v && layer.id in v.layers);
    const v = touching ?? adder(layer.id);
    const variantOverridden = touching && masterIds.has(layer.id)
      ? chips.get(touching.id) : undefined;
    const override = label.overrides?.[layer.id];
    return {
      layer, ...(v ? { variant: chips.get(v.id) } : {}),
      ...(variantOverridden ? { variantOverridden } : {}),
      ...(override && (isLabelOnly(master, label, layer.id) ? { labelOnly: true } : { overridden: true })),
    };
  });
  // Layers only an OFF variant would add, raw from its diff — but carrying
  // this label's stored value, unvalidated, so the inspector shows what was
  // filled in (a dropped image, typed text) before the variant is on (#222).
  const shown = new Set(rows.map((r) => r.layer.id));
  for (const v of master.variants) {
    if (label.enabledVariants.includes(v.id)) continue;
    for (const [id, entry] of Object.entries(v.layers)) {
      if (masterIds.has(id) || shown.has(id)) continue;
      const stored = label.values[id];
      const layer = entry as Layer;
      rows.push({
        layer: stored === undefined ? layer : withStoredValue(layer, stored),
        variant: chips.get(v.id),
      });
      shown.add(id);
    }
  }
  return { rows, warnings: resolved.warnings, errors: resolved.errors };
}
