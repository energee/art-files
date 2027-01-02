// src/model/layers.ts — the v3 label model (spec:
// docs/superpowers/specs/2026-09-04-master-as-layers-design.md).
//
// A LAYER is the only unit. A master is its layers in draw order plus the
// variants that diff them; a label is a master reference, the variants it
// turned on, and the values filled into its layers. There is no
// separate field list, no defaults bag, no Document group: background and
// mask are the two bottom image layers, and every element of the shipped
// Starter master is an ordinary layer in model/starterLayers.ts.
//
// This file replaces model/types.ts's Master/Variant/MasterLayer/FieldDecl/
// LabelFileV2 and LabelConfig's per-element fields. Pure types + parser; no
// DOM, no rendering. Converters for v1/v2 files live in model/convert.ts.
import type { Style, StyledLine } from "../types";
import type { Anchor } from "./position";
import type { CustomLine, GuideTarget } from "./guideAnchor";
import { FONT_FAMILIES, type FontFamilyId } from "../fontCatalog";
import { deepMerge, stripNulls, type DeepPartial } from "./merge";
import { normalizeFill } from "../layout";
import { t } from "@/i18n";

/** Asset ids the page-art slots (texture / mask) ride under in every image
 *  map the PDF and PSD builders key on. Shared by the app and the CLI so a
 *  background/mask layer's `asset` resolves the same way in both. */
export const PAGE_ART_ID = { background: "texture", mask: "mask" } as const;

export type Symbology = "upc-a" | "ean-13" | "code-128";
export type LayerKind = "text" | "image" | "barcode" | "qr";
/** A new mask is a positioned image, not another full-page mask slot. */
export type AddLayerKind = LayerKind | "mask";

/** Vertical binding: this layer's top edge sits at layer `below`'s resolved
 *  bottom edge plus `gap` points (positive = down). Chains resolve in
 *  dependency order; a cycle or a reference to a missing/disabled layer is
 *  a load-time fail() on the master (only Design mode can create one). */
export interface RelativeY { below: string; gap: number }
export type BindingSide = "top" | "left" | "right" | "bottom";
export interface LayerBinding { to: string; side: BindingSide; gap: number }

/** The guide a layer's numeric x/y is measured from, or undefined for a
 *  legacy absolute position ("none" and absent mean the same thing). */
export function guideOf<G extends string | object>(g: G | "none" | undefined): Exclude<G, "none"> | undefined {
  return g && g !== "none" ? g as Exclude<G, "none"> : undefined;
}

/** The edge a layer's numeric x places: its guide attachment's edge when it
 *  has one (a legacy string names both line and edge), else its anchor. The ONE precedence rule,
 *  shared by placement and resize — the y axis has had `vAnchorOf` all along,
 *  and resize reading `anchor` raw instead is what made the two disagree. */
export function hAnchorOf(l: { guideX?: LayerBase["guideX"]; anchor: Anchor }): Anchor {
  return l.guideX && typeof l.guideX === "object" ? l.guideX.edge : guideOf(l.guideX) ?? l.anchor;
}

/** The edge a layer's numeric y places: its guide attachment's edge when it
 *  has one, else its vAnchor, else the top. The ONE
 *  precedence rule, shared by placement and resize. */
export function vAnchorOf(l: { guideY?: LayerBase["guideY"]; vAnchor?: LayerBase["vAnchor"] }): "top" | "middle" | "bottom" {
  return l.guideY && typeof l.guideY === "object" ? l.guideY.edge : guideOf(l.guideY) ?? l.vAnchor ?? "top";
}

/** Legacy below bindings and new edge bindings share one placement path. */
export function bindingOf(layer: { binding?: LayerBinding | null; y?: unknown }): LayerBinding | undefined {
  if (layer.binding) return layer.binding;
  const y = layer.y as RelativeY | undefined;
  return y && typeof y === "object" && typeof y.below === "string"
    ? { to: y.below, side: "bottom", gap: y.gap } : undefined;
}

/** One offered value in a layer's fill vocabulary. `title` is what the picker
 *  lists, `value` is what the label draws; absent title = show the value. The
 *  shape comes from the deleted presets.json, whose barcode tiers were exactly
 *  `{ name, upc }` (docs/plans/choice-input.md). */
export interface Choice { title?: string; value: string }

export interface LayerBase {
  id: string;
  /** Shown in the Layers list. */
  name: string;
  /** Caption above the fill widget, when the layer's name is not what you
   *  want to say to whoever is filling it. Absent = the name. */
  title?: string;
  /** The fill vocabulary. Present = the fill widget offers these AND still
   *  takes anything typed, and a typed value is appended here (edit.ts's
   *  learnChoice). Absent = today's widget. Deliberately NOT a mode of
   *  `input`: a barcode tier picker is a list AND `code` validation, so the
   *  two cannot share one enum. Empty means absent — parseMaster drops it. */
  choices?: Choice[];
  kind: LayerKind;
  /** Off = never draws. The only visibility switch (no session "eye"). */
  enabled: boolean;
  /** Fillers cannot move it. Universal — every kind honors it. */
  locked?: boolean;
  /** Horizontal position in PDF points, measured from the page origin
   *  (bleed included, like layout.ts's constants), interpreted per `anchor`:
   *  left = the box's left edge, center = its center, right = its right
   *  edge. */
  x: number;
  /** Positions the facing edge outside another layer; positive gap separates them. */
  binding?: LayerBinding | null;
  anchor: Anchor;
  /** TOP edge of the layer's box in PDF points from the page origin, or a
   *  binding to another layer. For text the box top is the first line's
   *  ascender (baseline - FONT_ASC * size); for a rotated layer it is the
   *  rotated box's top. */
  y: number | RelativeY;
  /** Which edge `y` (a number) places: the box's top (absent) or its
   *  bottom — a bottom-anchored layer grows upward, which is how a
   *  right-hand column hangs from the bottom margin. Ignored when `y` is a
   *  binding (a bound layer's top follows the layer above). */
  vAnchor?: "top" | "bottom";
  /** Offset from a vertical guide line (left, center, right or a custom
   *  vertical line). A string attaches its matching edge;
   *  an object chooses the line and edge independently. none/absent = absolute x. */
  guideX?: "none" | Anchor | Omit<Extract<GuideTarget, { axis: "x" }>, "axis">;
  /** Offset from a horizontal guide line (top, middle, bottom or a custom
   *  horizontal line); none/absent keeps absolute y. */
  guideY?: "none" | "top" | "middle" | "bottom" | Omit<Extract<GuideTarget, { axis: "y" }>, "axis">;
  /** 90 = rotated counter-clockwise, reading bottom-to-top (a
   *  right-hand column). Absent = 0. */
  rotation?: 0 | 90;
}

/** Does this text layer draw in caps? `style.uppercase` is the authored
 *  home; a layer-level `uppercase` is the legacy one, still honoured so old
 *  masters render unchanged. `??` and not `||`, so a label override of
 *  `style.uppercase: false` beats a legacy `uppercase: true`. */
export function uppercaseOf(l: { style?: Style; uppercase?: boolean }): boolean {
  return l.style?.uppercase ?? l.uppercase ?? false;
}

/** One line of a text layer: the description's per-run rich model, plus the
 *  header flag the description's `# ` line used to carry. A line still
 *  STORES a fill and layer (required, so older readers keep opening the
 *  file), but they are copies of the block style: planLayers draws every
 *  line in the layer's `style.fill`, on `style.layer` unless the line's own
 *  layer is "white" (the white-ink underlay). Bold stays per line / run. */
export interface TextLine extends StyledLine { header?: boolean }

export interface TextLayer extends LayerBase {
  /** Omitted = inherit the master font. */
  fontFamily?: FontFamilyId;
  kind: "text";
  /** The content. A text layer's .label value is this array. */
  lines: TextLine[];
  /** Type size in points. */
  size: number;
  /** Line height as a multiple of `size`. Absent = 1.2 (DESC: 10.8 / 9). */
  leading?: number;
  /** Header lines are set at `size * headerScale`. Absent = 1. */
  headerScale?: number;
  align: "left" | "center" | "right" | "justify";
  /** Wrap width in points (along the reading direction, so for a rotated
   *  layer it is the column length). Absent = never wrap. */
  width?: number;
  /** Fill-mode widget hint. Absent = the rich text editor. `number` shows a
   *  number box writing one plain line; `code` shows a validated code box
   *  for `symbology`. */
  input?: "number" | "code";
  min?: number; max?: number;
  symbology?: Symbology;
  /** number/code inputs: fixed text drawn after the filled value on the
   *  same line ("% alc by vol"). Fill mode never edits it. */
  suffix?: string;
  /** Fill-mode placeholder while the layer is empty (e.g. "Name"). */
  placeholder?: string;
  /** LEGACY home for `style.uppercase`, kept so masters authored before the
   *  move keep rendering. Read it through uppercaseOf(), never directly. */
  uppercase?: boolean;
  /** Which font weights the layer sets in: `base` for plain runs, `bold`
   *  for **bold** runs. Absent = regular / semibold. */
  faces?: { base: "regular" | "semibold" | "bold"; bold: "regular" | "semibold" | "bold" };
  /** Block style: fill / plate, outer stroke, tracking — what the inspector
   *  edits, and what every line draws in. Only a line's or run's white-ink
   *  underlay and its bold deviate from it (see TextLine). */
  style: Style;
}

export interface ImageLayer extends LayerBase {
  kind: "image";
  /** Asset id into the master's or label's image store. "" = nothing
   *  loaded, draws nothing; so does an id with no bytes behind it (an old
   *  file's "builtin:logo", from when the app bundled the Lolev laurel).
   *  An image layer's .label value is this string. */
  asset: string;
  /** Box width in points. */
  w: number;
  /** Box height in points. Absent = follow the asset's aspect at `w`. */
  h?: number;
  /** How the asset meets a w×h box. contain = fit inside (collab slots),
   *  cover = fill and crop (background texture, mask). Absent = contain. */
  fit?: "contain" | "cover";
  /** Raster art only: repaint non-transparent pixels in `style.fill`. */
  tintRaster?: boolean;
  /** `background` and `mask` use the shared page slots. `printMask` uses
   *  this image's own asset and geometry on the White Ink plate only. */
  role?: "background" | "mask" | "art" | "printMask";
  /** A print mask paints through its alpha, or its complement inside the
   *  fitted rectangle. By default it knocks out White Ink. */
  maskEffect?: "metallic" | "white";
  invertMask?: boolean;
  style: Style;
}

export interface BarcodeLayer extends LayerBase {
  kind: "barcode";
  symbology: Symbology;
  /** Payload. May be a format string over text-layer ids ("{upc}"), see
   *  model/format.ts. A barcode layer's .label value is this. */
  value: string;
  /** Bar-area height in points. */
  h: number;
  /** Module width in points. */
  moduleW: number;
  /** Human-readable digits. Absent = true. */
  showDigits?: boolean;
  /** Fill the barcode box with the stroke colour, quiet zone included.
   *  Absent = the stroke halo only. */
  solidBackground?: boolean;
  /** Resolve-time only: the unexpanded `value` template, stashed by
   *  resolveLayers when `value` carried {ref}s so the inspector can edit the
   *  template instead of the expansion. Never authored, never persisted. */
  format?: string;
  /** fill/plate + stroke-as-halo. */
  style: Style;
}

export interface QrLayer extends LayerBase {
  kind: "qr";
  /** Payload; format string over text-layer ids with format.ts transforms
   *  ("https://example.com/beer/{name|slug}"). */
  value: string;
  /** Resolve-time only: the unexpanded `value` template — see BarcodeLayer. */
  format?: string;
  size: number;
  /** Opaque stroke-colour backing including the four-module quiet zone.
   * Absent preserves the original module-halo rendering. */
  solidBackground?: boolean;
  qrStyle: "square" | "rounded" | "dots";
  ecLevel?: "L" | "M" | "Q" | "H";
  style: Style;
}

export type Layer = TextLayer | ImageLayer | BarcodeLayer | QrLayer;

/** What a .label stores for a layer: text lines, or an asset id /
 *  code value. */
export type LayerValue = TextLine[] | string;

/** Master guide positions. */
export interface Guides {
  left: number | null; center: "auto" | null; right: number | null;
  top: number | null; bottom: number | null;   // null = guide removed
}

/** A diff on the master's layers, keyed by layer id. An id the master has
 *  = a deep-partial override; an id it lacks = a whole new layer that exists
 *  only while the variant is on (validated complete at load). New layers
 *  draw after the master's, in the order they appear here. */
export interface Variant {
  id: string;
  name: string;
  layers: Record<string, DeepPartial<Layer>>;
}

export interface Master {
  formatVersion: 3;
  id: string;
  name: string;
  physical: { labelWidthIn: number; labelHeightIn: number; bleedIn: number; canDiameterIn: number };
  guides: Guides;
  /** Default typeface, inherited by layers without a font override. Absent =
   *  "poppins". */
  fontFamily?: FontFamilyId;
  /** DRAW ORDER, back to front. */
  layers: Layer[];
  variants: Variant[];
}

/** The record travels with this label. The separately saved proof contains
 * the exact PDF bytes, not a link to mutable assets or a shared master. */
export interface PrintApproval {
  approvedAt: number;
  artwork: string;
  dpi: number;
  bleedIn: number;
  cmyk: boolean;
  profile?: string;
  pair: boolean;
}

export interface LabelFile {
  formatVersion: 3;
  masterId: string;
  approval?: PrintApproval;
  /** The master file this label was saved against, relative to the label
   *  (`./x.master`, `../lib/x.master`) since #428; older saves hold an
   *  absolute path. Read through masters.ts hintPath + hintTrusted. */
  masterHint?: string;
  enabledVariants: string[];
  values: Record<string, LayerValue>;
  /** Label-level deviations from the resolved master, by layer id. */
  overrides?: Record<string, DeepPartial<Layer>>;
  dormant?: { values: Record<string, LayerValue>; variants: string[]; variantOrder?: string[] };
}

function fail(message: string): never { throw new Error(t("Invalid master file: {{message}}", { message })); }

const KINDS = new Set<LayerKind>(["text", "image", "barcode", "qr"]);
const SYMBOLOGIES = new Set<Symbology>(["upc-a", "ean-13", "code-128"]);
const ANCHORS = new Set<Anchor>(["left", "center", "right"]);
const PLATES = new Set(["white", "metallic"]);

const VERTICAL_EDGES = new Set<string>(["top", "middle", "bottom"]);

function validCustomLine(value: unknown): value is CustomLine {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const line = value as Record<string, unknown>;
  return Number.isSafeInteger(line.id) && (line.id as number) > 0 && Number.isFinite(line.point)
    && Object.keys(line).every((key) => key === "id" || key === "point");
}

function validGuide(value: unknown, axis: "x" | "y"): boolean {
  // guideX's lines and edges are the layer anchors.
  const edges: ReadonlySet<string> = axis === "x" ? ANCHORS : VERTICAL_EDGES;
  if (typeof value === "string") return value === "none" || edges.has(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const guide = value as Record<string, unknown>;
  return typeof guide.edge === "string" && edges.has(guide.edge)
    && (typeof guide.line === "string" ? edges.has(guide.line) : validCustomLine(guide.line))
    && Object.keys(guide).every((key) => key === "line" || key === "edge");
}

/** What is wrong with the colours and ink plates of a style or a text run,
 *  or undefined. A 3-digit hex is widened to "#rrggbb" IN PLACE, because the
 *  PDF and PSD read exactly six digits (layout.ts's parseHexFill) while the
 *  canvas reads any CSS colour — left alone, "#fff" printed blue and "gold"
 *  black. A CMYK fill is rewritten to its canonical "cmyk(c,m,y,k)" the same
 *  way (layout.ts's normalizeFill). `complete` = fill and layer must be there
 *  (a whole style or run); a label override's partial style may omit them,
 *  or null them to unset. */
function styleProblem(s: Record<string, unknown>, complete: boolean): string | undefined {
  for (const key of ["fill", "stroke"]) {
    const v = s[key];
    if (v == null) {
      if (key === "fill" && complete) return t("is missing fill");
      continue;
    }
    if (v === "none") continue;
    const fill = typeof v === "string" ? normalizeFill(v) : undefined;
    if (!fill) return t("has {{key}} {{value}}, which is not a hex or CMYK colour", { key, value: JSON.stringify(v) });
    if (!/^#[0-9a-f]{6}$/i.test(v as string)) s[key] = fill;
  }
  for (const key of ["layer", "strokeLayer"]) {
    const v = s[key];
    if (v == null) {
      if (key === "layer" && complete) return t("is missing layer");
      continue;
    }
    if (!PLATES.has(v as string)) return t("has {{key}} {{value}}, which is not white or metallic", { key, value: JSON.stringify(v) });
  }
  return undefined;
}

/** What is wrong with a partial layer — a variant's diff or a label override —
 *  or undefined: its style may be partial, but whatever lines it carries
 *  replace the layer's whole, so they must be complete. Normalizes in place
 *  like styleProblem, so the stored diff is what prints. */
export function patchProblem(p: Record<string, unknown>): string | undefined {
  if (p.solidBackground != null && typeof p.solidBackground !== "boolean") return t("has invalid solidBackground");
  const mask = maskProblem(p);
  if (mask) return mask;
  if (p.guideX != null && !validGuide(p.guideX, "x")) return t("has invalid guideX");
  if (p.guideY != null && !validGuide(p.guideY, "y")) return t("has invalid guideY");
  if (p.style != null) {
    if (typeof p.style !== "object" || Array.isArray(p.style)) return t("has a style that is not an object");
    const s = styleProblem(p.style as Record<string, unknown>, false);
    if (s) return t("style {{problem}}", { problem: s });
  }
  return p.lines == null ? undefined : linesProblem(p.lines);
}

function maskProblem(layer: { maskEffect?: unknown; invertMask?: unknown }): string | undefined {
  if (layer.maskEffect != null && layer.maskEffect !== "metallic" && layer.maskEffect !== "white")
    return t("has {{key}} {{value}}, which is not white or metallic", { key: "maskEffect", value: JSON.stringify(layer.maskEffect) });
  if (layer.invertMask != null && typeof layer.invertMask !== "boolean") return t("has invalid invertMask");
}

/** What is wrong with a text layer's lines (or a stored value of lines), or
 *  undefined: each needs string text and a complete, printable style. */
export function linesProblem(lines: unknown): string | undefined {
  if (!Array.isArray(lines)) return t("has lines that are not a list");
  for (const [i, ln] of lines.entries()) {
    if (!ln || typeof ln !== "object" || typeof (ln as { text?: unknown }).text !== "string")
      return t("has line {{line}} whose text is not a string", { line: i + 1 });
    const problem = styleProblem(ln as Record<string, unknown>, true);
    if (problem) return t("has line {{line}} that {{problem}}", { line: i + 1, problem });
  }
  return undefined;
}

const layerMessage = (context: string, id: unknown, detail: string) =>
  t("{{context}} layer \"{{id}}\" {{detail}}", { context, id, detail });

/** Throws on a malformed layer. A text layer's fontFamily must be bundled or
 *  one of `importedFonts` — the imported ids the file being opened (or, for
 *  a label, it and its master) carries. */
export function validateLayer(l: Layer, ctx: string, importedFonts?: ReadonlySet<string>): void {
  if (!l || typeof l !== "object") fail(t("{{context}} layer is not an object", { context: ctx }));
  if (!l.id || typeof l.id !== "string") fail(t("{{context}} layer missing id", { context: ctx }));
  const detail = (message: string) => layerMessage(ctx, l.id, message);
  if (!l.name || typeof l.name !== "string") fail(detail(t("missing name")));
  if (!KINDS.has(l.kind)) fail(detail(t("has unknown kind \"{{kind}}\"", { kind: l.kind })));
  if (typeof l.enabled !== "boolean") fail(detail(t("missing enabled")));
  if (!Number.isFinite(l.x)) fail(detail(t("missing x")));
  if (!ANCHORS.has(l.anchor)) fail(detail(t("has unknown anchor \"{{anchor}}\"", { anchor: l.anchor })));
  const y = l.y as unknown;
  const relOk = !!y && typeof y === "object"
    && typeof (y as RelativeY).below === "string" && Number.isFinite((y as RelativeY).gap);
  if (!Number.isFinite(y) && !relOk) fail(detail(t("has invalid y")));
  if (l.guideX !== undefined && !validGuide(l.guideX, "x")) fail(detail(t("has invalid guideX")));
  if (l.guideY !== undefined && !validGuide(l.guideY, "y")) fail(detail(t("has invalid guideY")));
  if (guideOf(l.guideY) && typeof y !== "number") fail(detail(t("cannot bind to both a guide and a layer")));
  if (l.binding != null) {
    const b = l.binding;
    if (!b || typeof b !== "object" || typeof b.to !== "string" || !b.to || !["top", "left", "right", "bottom"].includes(b.side) || !Number.isFinite(b.gap)) fail(detail(t("has invalid binding")));
    if (typeof y !== "number") fail(detail(t("has two layer bindings")));
    const guide = b.side === "left" || b.side === "right" ? l.guideX : l.guideY;
    if (guideOf(guide)) fail(detail(t("cannot bind to both a guide and a layer on the same axis")));
  }
  if (l.rotation !== undefined && l.rotation !== 0 && l.rotation !== 90) fail(detail(t("has invalid rotation")));
  const typed = (kind: string, message: string) => layerMessage(kind, l.id, message);
  if (l.kind === "text") {
    if (l.fontFamily !== undefined && !Object.hasOwn(FONT_FAMILIES, l.fontFamily) && !importedFonts?.has(l.fontFamily)) fail(typed("text", t("has unknown font family \"{{family}}\"", { family: l.fontFamily })));
    if (!Array.isArray(l.lines)) fail(typed("text", t("missing lines")));
    const lines = linesProblem(l.lines);
    if (lines) fail(detail(lines));
    if (typeof l.size !== "number") fail(typed("text", t("missing size")));
    if (!["left", "center", "right", "justify"].includes(l.align)) fail(typed("text", t("has invalid align")));
    if (l.symbology !== undefined && !SYMBOLOGIES.has(l.symbology)) fail(typed("text", t("has unknown symbology \"{{symbology}}\"", { symbology: l.symbology })));
  } else if (l.kind === "image") {
    if (typeof l.asset !== "string") fail(typed("image", t("missing asset")));
    if (typeof l.w !== "number") fail(typed("image", t("missing w")));
    const mask = maskProblem(l);
    if (mask) fail(typed("image", mask));
  } else if (l.kind === "barcode") {
    if (!SYMBOLOGIES.has(l.symbology)) fail(typed("barcode", t("has unknown symbology \"{{symbology}}\"", { symbology: l.symbology })));
    if (typeof l.value !== "string") fail(typed("barcode", t("missing value")));
    if (typeof l.h !== "number" || typeof l.moduleW !== "number") fail(typed("barcode", t("missing h/moduleW")));
    if (l.solidBackground !== undefined && typeof l.solidBackground !== "boolean") fail(typed("barcode", t("has invalid solidBackground")));
  } else {
    if (typeof l.value !== "string") fail(typed("qr", t("missing value")));
    if (typeof l.size !== "number") fail(typed("qr", t("missing size")));
    if (l.solidBackground !== undefined && typeof l.solidBackground !== "boolean") fail(typed("qr", t("has invalid solidBackground")));
  }
  if (l.choices !== undefined) {
    if (!Array.isArray(l.choices)) fail(detail(t("has invalid choices")));
    for (const c of l.choices) {
      if (!c || typeof c !== "object" || typeof c.value !== "string" || !c.value.trim()) fail(detail(t("has a choice with no value")));
      if (c.title !== undefined && typeof c.title !== "string") fail(detail(t("has a choice with an invalid title")));
    }
    // Absent and [] are one state, so nothing downstream has to test both.
    if (l.choices.length === 0) delete (l as { choices?: Choice[] }).choices;
  }
  if (l.title !== undefined && typeof l.title !== "string") fail(detail(t("has an invalid title")));
  if (!l.style || typeof l.style !== "object") fail(detail(t("missing style")));
  const style = styleProblem(l.style as unknown as Record<string, unknown>, true);
  if (style) fail(detail(t("style {{problem}}", { problem: style })));
}

/** Every `below` reference must name a layer in the list, an enabled layer
 *  must not hang off a disabled one, and the graph must be acyclic. Runs over
 *  the master's own layers and again per variant with that variant's diff
 *  merged in; edit.ts's checkLabelBindings runs it over a label's resolved layers
 *  too, passing its own `report` since that failure is an edit refusal, not
 *  an invalid file. */
export function validateBindings(layers: Layer[], ctx: string, report: (msg: string) => never = fail): void {
  const byId = new Map(layers.map((l) => [l.id, l]));
  for (const l of layers) {
    const seen = new Set<string>([l.id]); let at = l; let binding = bindingOf(at);
    while (binding) {
      const next = byId.get(binding.to);
      if (!next) report(layerMessage(ctx, at.id, t("is bound to missing layer \"{{target}}\"", { target: binding.to })));
      if (l.enabled && !next.enabled) report(layerMessage(ctx, l.id, t("is bound to disabled layer \"{{target}}\"", { target: next.id })));
      if (seen.has(next.id)) report(layerMessage(ctx, l.id, t("has a cyclic binding")));
      seen.add(next.id); at = next; binding = bindingOf(at);
    }
  }
}

/** The size keys of an image layer or diff, plus the `scale` older files
 *  carry: until it was removed, the drawn box was w × scale by h × scale. */
type ScaledSize = { w?: unknown; h?: unknown; scale?: unknown };

/** Fold an old image `scale` into w and h, in place, and drop the key, so the
 *  drawn size does not move and the Width you type is the width drawn.
 *  `base` is the UNFOLDED layer a diff lands on (absent for a whole layer):
 *  a diff that sets a different scale but no size takes the base's size
 *  times it, and a diff that sets a size but no scale inherits the base's.
 *  A no-op on anything without a scale. */
export function foldScale(p: ScaledSize, base?: ScaledSize): void {
  const own = p.scale;
  delete p.scale;
  const under = typeof base?.scale === "number" ? base.scale : 1;
  // No scale of its own inherits; null (a label override clearing the key)
  // is back to the default, 1.
  let s = under;
  if (own !== undefined) s = typeof own === "number" ? own : 1;
  const pin = s !== under;
  if (typeof p.w === "number") p.w *= s;
  else if (pin && typeof base?.w === "number") p.w = base.w * s;
  // An explicit null height stays null: "follow the asset's aspect".
  if (typeof p.h === "number") p.h *= s;
  else if (pin && p.h === undefined && typeof base?.h === "number") p.h = base.h * s;
}

/** Validates a v3 master.json. `importedFonts` are the imported font ids the
 *  .master carries; a layer naming any other non-bundled family is refused. */
export function parseMaster(json: unknown, importedFonts?: ReadonlySet<string>): Master {
  const m = json as Master;
  if (!m || typeof m !== "object") fail(t("not an object"));
  if (m.formatVersion !== 3) fail(t("unsupported formatVersion (expected 3)"));
  if (!m.id || typeof m.id !== "string") fail(t("missing id"));
  if (!m.name || typeof m.name !== "string") fail(t("missing name"));
  const p = m.physical;
  if (!p || [p.labelWidthIn, p.labelHeightIn, p.bleedIn, p.canDiameterIn].some((n) => typeof n !== "number"))
    fail(t("missing or incomplete physical dimensions"));
  if (!m.guides || typeof m.guides !== "object") fail(t("missing guides"));
  if (!Array.isArray(m.layers)) fail(t("missing layers"));
  if (!Array.isArray(m.variants)) fail(t("missing variants"));
  const ids = new Set<string>();
  for (const l of m.layers) {
    validateLayer(l, "master", importedFonts);
    if (ids.has(l.id)) fail(t("duplicate layer id \"{{id}}\"", { id: l.id }));
    ids.add(l.id);
  }
  validateBindings(m.layers, "master");
  const vids = new Set<string>();
  for (const v of m.variants) {
    if (!v.id || typeof v.id !== "string") fail(t("variant without id"));
    if (!v.name || typeof v.name !== "string") fail(t("variant \"{{id}}\" missing name", { id: v.id }));
    if (vids.has(v.id)) fail(t("duplicate variant id \"{{id}}\"", { id: v.id }));
    vids.add(v.id);
    if (!v.layers || typeof v.layers !== "object") fail(t("variant \"{{id}}\" missing layers", { id: v.id }));
    const merged = m.layers.map((l) => structuredClone(l));
    for (const [id, patch] of Object.entries(v.layers)) {
      if (!patch || typeof patch !== "object" || Array.isArray(patch))
        fail(t("variant \"{{variant}}\" has invalid layer patch \"{{id}}\"", { variant: v.id, id }));
      const problem = patchProblem(patch as Record<string, unknown>);
      if (problem) fail(t("variant \"{{variant}}\" layer \"{{id}}\" {{problem}}", { variant: v.id, id, problem }));
      const i = merged.findIndex((l) => l.id === id);
      const layer = i >= 0 ? deepMerge(merged[i], patch) : { ...structuredClone(patch), id } as Layer;
      // Validate what the variant actually draws, including cleared fields.
      stripNulls(layer as unknown as Record<string, unknown>, patch);
      if (layer.id !== id) fail(t("variant \"{{variant}}\" cannot change layer id \"{{id}}\"", { variant: v.id, id }));
      validateLayer(layer, t("variant \"{{id}}\"", { id: v.id }), importedFonts);
      if (i >= 0) merged[i] = layer;
      else merged.push(layer);
    }
    validateBindings(merged, t("variant \"{{id}}\"", { id: v.id }));
  }
  // Older files' image scale. The variants fold against the master layers as
  // written, so they go first (see foldScale).
  for (const v of m.variants) {
    for (const [id, patch] of Object.entries(v.layers)) {
      const base = m.layers.find((l) => l.id === id);
      if ((base ?? patch).kind === "image") foldScale(patch as ScaledSize, base as ScaledSize);
    }
  }
  for (const l of m.layers) if (l.kind === "image") foldScale(l as ScaledSize);
  return m;
}
