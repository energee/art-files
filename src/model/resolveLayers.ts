// src/model/resolveLayers.ts — the v3 resolver (spec 2026-09-04: Resolution).
// master.layers → deep-merge each enabled variant's diff in enable order
// (an id the master lacks appends a whole layer) → the label's overrides →
// the label's values into its layers → format refs in barcode/qr
// values expanded over the text layers' plain text → every drawn barcode's
// expanded value validated, whatever tier supplied it → layers with
// enabled === false dropped. Pure and synchronous. Relative `y` bindings
// are NOT resolved here: that needs measured heights and is the renderer's
// step. The layers come back in draw order, ready to measure and place.
import type { ImageLayer, LabelFile, Layer, LayerValue, Master, TextLayer, TextLine } from "./layers";
import { foldScale, uppercaseOf } from "./layers";
import { deepMerge, stripNulls, type DeepPartial } from "./merge";
import { validateLayerInput } from "./fields";
import { expandFormat, fieldRefs } from "./format";
import { parseRuns, printableText } from "../description";
import { machineName } from "../qr";
import { validateFor } from "../barcode";

type Result = { layer: Layer } | { error: string };

/** A stored value in the shape the LAYER holds it: a string on a text layer
 *  is one plain line in the layer's style — what the number and code widgets
 *  write. The inverse of `valueOf`, and the one spelling of the widening, so
 *  the Save Master review diffs a value against exactly what the canvas would
 *  resolve from it (edit.ts's masterChanges). */
export const widenValue = (l: Layer, v: LayerValue): LayerValue =>
  l.kind === "text" && typeof v === "string"
    ? [{ text: v, fill: l.style.fill, layer: l.style.layer }] : v;

/** One value onto one layer, UNVALIDATED — the per-kind shaping applyValue
 *  and withStoredValue share. Undefined when the value has the wrong shape
 *  for the layer (a .label is parsed JSON, so the guard is real). */
function putValue(l: Layer, v: LayerValue): Layer | undefined {
  if (l.kind === "text") {
    const lines = widenValue(l, v);
    // Cleaned here, where every stored value (file, CLI, editor) meets its
    // layer, so validation, {ref} expansion and titles never see a tab (#282).
    return Array.isArray(lines)
      ? { ...l, lines: lines.map((ln) => (typeof ln?.text === "string" ? { ...ln, text: printableText(ln.text) } : ln)) }
      : undefined;
  }
  if (typeof v !== "string") return undefined;
  return l.kind === "image" ? { ...l, asset: v } : { ...l, value: v };
}

/** A label's stored value put on its layer for DISPLAY only, unvalidated —
 *  for the two cases the resolver's own value never reaches the field:
 *  a value it REJECTED (#128/#129: applyValue skips it so the canvas and
 *  exports never draw it, but the fill field must show what the label holds,
 *  not the master's fallback, beside the error), and a layer only an OFF
 *  variant adds (#222: layerRows shows it raw, since the resolver never sees
 *  it). No `format`: such a value never reached ref expansion, so it is its
 *  own template. A value of the wrong shape leaves the layer as it was. */
export function withStoredValue(l: Layer, v: LayerValue): Layer {
  const shown = putValue(l, v);
  if (!shown) return l;
  return shown.kind === "barcode" || shown.kind === "qr" ? { ...shown, format: undefined } : shown;
}

/** One value into one layer, validated per kind. */
function applyValue(l: Layer, v: LayerValue): Result {
  const layer = putValue(l, v);
  if (!layer) {
    return { error: l.kind === "text" ? "Expected text." : l.kind === "image" ? "Expected an image." : "Expected a code value." };
  }
  if (layer.kind === "text" && layer.enabled !== false) {
    const r = validateLayerInput(layer, plainText(layer.lines));
    if (!r.ok) return { error: r.error! };
  }
  // Enabled, nonblank literals are checked here so a bad one keeps the
  // master's value. Templates can only be judged after expansion below;
  // blank and disabled codes must reach that same non-blocking guard.
  if (layer.kind === "barcode" && layer.enabled !== false && layer.value.trim() && !fieldRefs(layer.value).length) {
    const r = validateFor(layer.symbology, layer.value);
    if (!r.ok) return { error: r.error! };
  }
  return { layer };
}

/** Lines as one plain string: runs joined with their markers stripped. */
const plainText = (lines: TextLine[]): string =>
  lines.map((l) => parseRuns(l).map((r) => r.text).join("")).join(" ");

/** The `name` layer's filled text, if present, for exports and tabs without a file. */
export function titleOf(layers: Layer[]): string {
  const name = layers.find((l) => l.id === "name");
  return name?.kind === "text" ? plainText(name.lines).trim() : "";
}

/** Filename stem for every export (PDF, PSD, their mask plates and the
 *  .label): the title slugged the way the QR URL is, cut at the last word
 *  boundary within 40 characters (#618; one unbroken word is cut at 40).
 *  The QR slug itself stays whole. One fallback, so an unnamed label is
 *  "label.*" in the app and the CLI alike. */
export function exportBase(layers: Layer[]): string {
  const slug = machineName(titleOf(layers));
  if (slug.length <= 40) return slug || "label";
  const cut = slug.lastIndexOf("-", 40);
  return slug.slice(0, cut > 0 ? cut : 40);
}

/** What a `{layerId}` ref in a barcode/qr value reads: the layer's plain
 *  text, uppercased if the layer draws that way, or its placeholder while
 *  blank (the old displayName rule, so a blank name still encodes "name"). */
function refText(l: TextLayer): string {
  const t = plainText(l.lines).trim() || l.placeholder || "";
  return uppercaseOf(l) ? t.toUpperCase() : t;
}

/** A matching placeholder follows the layer name. Derive it on the same
 *  merge for label overrides and master promotions, so a label rename never
 *  edits the master. Distinct examples (ABV's "#") and absent hints stay put. */
export function mergeLayer(base: DeepPartial<Layer>, patch: DeepPartial<Layer>): DeepPartial<Layer> {
  const merged = deepMerge(base, patch);
  if (patch.name && !("placeholder" in patch) && base.kind === "text" && base.name
    && base.placeholder === base.name && merged.kind === "text") merged.placeholder = patch.name;
  return merged;
}

/** A diff onto a layer: deepMerge, then honour `null` as "unset this key".
 *  A label override spells a cleared optional field (wrap width back to none,
 *  image height back to auto) as null, because deepMerge skips `undefined`
 *  and JSON cannot store it. Variant overrides follow the same rule. */
export function applyDiff(base: Layer, p: DeepPartial<Layer>): Layer {
  const merged = mergeLayer(base, p);
  stripNulls(merged, p);
  return merged as Layer;
}

export interface ResolveOpts {
  /** Keep `enabled: false` layers in the list (the Layers list shows them
   *  dimmed, the inspector edits them); the renderer's callers leave this
   *  off and get only what draws. */
  keepDisabled?: boolean;
}

export function resolveLayers(
  master: Master, enabledVariants: string[], values: Record<string, LayerValue>,
  overrides?: Record<string, DeepPartial<Layer>>,
  opts: ResolveOpts = {},
): { layers: Layer[]; warnings: string[]; errors: Record<string, string> } {
  const warnings: string[] = [];
  const errors: Record<string, string> = {};
  let layers: Layer[] = master.layers.map((l) => structuredClone(l));
  const patch = (id: string, p: DeepPartial<Layer>, ctx: string) => {
    const i = layers.findIndex((l) => l.id === id);
    if (i >= 0) layers[i] = applyDiff(layers[i], p);
    else if (p.kind) layers.push(applyDiff({} as Layer, p)); // a whole added layer
    else warnings.push(`${ctx} overrides unknown layer "${id}"; skipped.`);
  };
  for (const id of enabledVariants) {
    const v = master.variants.find((x) => x.id === id);
    if (!v) { warnings.push(`Unknown variant "${id}"; skipped.`); continue; }
    for (const [lid, p] of Object.entries(v.layers)) patch(lid, p, `Variant "${id}"`);
  }
  for (const [id, p] of Object.entries(overrides ?? {})) {
    // Complete label-local layers keep their own draw order after an explicit
    // master promotion too. Partial overrides never move template layers.
    if (p.kind) {
      const i = layers.findIndex((l) => l.id === id);
      if (i >= 0) layers.splice(i, 1);
    }
    patch(id, p, "Label");
  }
  const filled = Object.entries(values);
  if (filled.length) {
    // Variants and complete label overrides can append or reorder layers.
    // Index their final positions once, rather than scan the document for
    // every filled value on each edit, undo and tab switch.
    const indices = new Map<string, number>();
    for (let i = 0; i < layers.length; i++) {
      // Partial overrides from older labels may change an id: keep the
      // first matching layer, just as the previous findIndex did.
      if (!indices.has(layers[i].id)) indices.set(layers[i].id, i);
    }
    for (const [id, v] of filled) {
      const i = indices.get(id);
      // Any layer the master HAS can be filled — the `fillable` flag that used
      // to gate this is gone (docs/plans/label-first-editing.md). A value for an
      // id this master lacks stays dormant, not an error: it belongs to another
      // master the label was rebound from.
      if (i === undefined) continue;
      const r = applyValue(layers[i], v);
      if ("error" in r) errors[id] = r.error;
      else layers[i] = r.layer;
    }
  }
  const texts: Record<string, string> = {};
  for (const l of layers) if (l.kind === "text") texts[l.id] = refText(l);
  layers = layers.map((l) => {
    if ((l.kind !== "barcode" && l.kind !== "qr") || !fieldRefs(l.value).length) return l;
    const { text, missing } = expandFormat(l.value, texts);
    if (missing.length) warnings.push(`Layer "${l.id}" value refers to missing layers: ${missing.join(", ")}.`);
    // Keep the template: the inspector edits `format`, everything downstream
    // (renderers, PSD/PDF builders) reads the expanded `value`.
    return { ...l, value: text, format: l.value };
  });
  // Validate the code the renderer will actually draw, whichever tier (master,
  // variant, override, label) supplied it — prepareBarcode silently drops an
  // invalid one, so this error is what blocks export instead (#94). Blank is
  // "not filled yet" and a switched-off layer never draws: neither blocks.
  for (const l of layers) {
    if (l.kind !== "barcode" || l.enabled === false || !l.value.trim() || errors[l.id]) continue;
    const r = validateFor(l.symbology, l.value);
    if (!r.ok) errors[l.id] = r.error!;
  }
  return { layers: opts.keepDisabled ? layers : layers.filter((l) => l.enabled !== false), warnings, errors };
}

/** A label's overrides with any old image `scale` folded into w/h (see
 *  layers.ts foldScale; parseMaster has already folded the master's own).
 *  Each override folds against the layer it lands on, resolved from the
 *  master, the label's variants and its values. Call once, when a label
 *  opens on its master. The resolved base is the FOLDED master, so a label
 *  that set a size or a scale over a master or variant scale other than 1
 *  cannot be told apart from one that did not; it takes the folded size. */
export function foldLabelScale(label: LabelFile, master: Master): LabelFile {
  const scaled = Object.entries(label.overrides ?? {}).filter(([, p]) => "scale" in p);
  if (!scaled.length) return label;
  const { layers } = resolveLayers(master, label.enabledVariants, label.values, undefined, { keepDisabled: true });
  const overrides = structuredClone(label.overrides!);
  for (const [id] of scaled) {
    const p = overrides[id] as DeepPartial<Layer> & { scale?: unknown };
    const base = layers.find((l) => l.id === id);
    if ((base ?? p).kind === "image") foldScale(p, base as ImageLayer | undefined);
  }
  return { ...label, overrides };
}

/** A layer's content, in the shape a .label stores it. */
export const valueOf = (layer: Layer): LayerValue =>
  layer.kind === "text" ? layer.lines : layer.kind === "image" ? layer.asset : layer.value;

/** The dotted path `valueOf` reads — what a value-sourced promote row in the
 *  Save Master review writes into the master. Kept beside valueOf so the two
 *  switches cannot drift. */
export const valuePath = (layer: Layer): string =>
  layer.kind === "text" ? "lines" : layer.kind === "image" ? "asset" : "value";
