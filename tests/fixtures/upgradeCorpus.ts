// Shared DATA, not checkout readers: copied into each independent tagged export.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import type { LabelAssets } from "../../src/labelfile";
import type { LabelFile, Master, TextLayer } from "../../src/model/layers";

export interface CompatibilityRecord {
  id: string;
  features: string[];
  modern: boolean;
  master: Master;
  label: LabelFile;
  assets: LabelAssets;
}

export function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// Object keys are unordered; arrays (variants, layers, runs) are not. Hash
// bytes rather than expanding large embedded images/fonts into JSON numbers.
export function fingerprint(value: unknown): unknown {
  if (value instanceof Uint8Array) return { byteLength: value.length, sha256: digest(value) };
  if (Array.isArray(value)) return value.map(fingerprint);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, fingerprint(v)]));
  }
  return value;
}

/** Missing keys and changed bytes matter even when both parsers returned successfully. */
export function changedPaths(before: unknown, after: unknown, path = ""): string[] {
  if (Object.is(before, after)) return [];
  if (before && after && typeof before === "object" && typeof after === "object"
    && Array.isArray(before) === Array.isArray(after)) {
    const a = before as Record<string, unknown>;
    const b = after as Record<string, unknown>;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].sort().flatMap(key => changedPaths(a[key], b[key], `${path}/${key}`));
  }
  return [path || "/"];
}

const style = { fill: "#C4A465", layer: "metallic" } as const;
function text(id: string, y: TextLayer["y"] = 24): TextLayer {
  return { id, name: id, kind: "text", enabled: true, x: 24, y, anchor: "left", size: 12,
    align: "left", style: { ...style }, lines: [{ text: "", ...style }] };
}

function record(id: string, features: string[], modern = false): CompatibilityRecord {
  const master: Master = {
    formatVersion: 3, id: `compat-${id}`, name: `Été / ${id}`,
    physical: { labelWidthIn: 8, labelHeightIn: 5, bleedIn: 0.0625, canDiameterIn: 2.6 },
    guides: { left: 24, center: "auto", right: 24, top: 24, bottom: 24 },
    layers: [text("name"), { ...text("abv", { below: "name", gap: 6 }), input: "number", min: 0, max: 20, suffix: "% alc by vol" }],
    variants: [],
  };
  return { id, features, modern, master, assets: {}, label: {
    formatVersion: 3, masterId: master.id, masterHint: "../Été/production.master", enabledVariants: [],
    values: { name: "Été IPA", abv: "6.25" },
  } };
}

function imageAssets(): LabelAssets {
  const png = new PNG({ width: 2, height: 2 });
  png.data.set([255, 24, 64, 255, 2, 140, 37, 255, 0, 0, 0, 0, 255, 255, 255, 128]);
  const bytes = new Uint8Array(PNG.sync.write(png));
  return { texture: { name: "Été artwork.png", bytes }, mask: { name: "White Ink.png", bytes },
    customImages: { laurel: { name: "laurel.svg", bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path d="M0 0H8V8H0Z" fill="#f00"/></svg>') } } };
}

export function compatibilityCorpus(modern: boolean): CompatibilityRecord[] {
  const basic = record("plain-flow", ["plain text", "numeric input", "relative flow", "Unicode paths"]);
  const rich = record("rich-text", ["rich runs", "white ink", "rotated text", "label overrides"]);
  rich.master.layers.push({ ...text("description", 100), rotation: 90, width: 180, leading: 1.25,
    style: { ...style, stroke: "#FFFFFF", strokeWidth: 0.5, strokeLayer: "white", letterSpacing: 0.2 } });
  rich.label.values.description = [{ text: "HOPS", ...style, header: true, bold: true },
    { text: "Citra, café & grapefruit", fill: "#FFFFFF", layer: "white" }];
  rich.label.overrides = { name: { x: 101.125, style: { fill: "#123456" } }, description: { size: 10 } };
  const variants = record("variants-dormant", ["variant-added layers", "variant order", "dormant values", "choices"]);
  variants.master.variants = [
    { id: "collab", name: "Collaboration", layers: { partner: { ...text("partner", 160), lines: [{ text: "Partner brewery", ...style }] } } },
    { id: "large", name: "Large type", layers: { name: { size: 18 } } },
  ];
  (variants.master.layers[0] as TextLayer).choices = [{ title: "Seasonal", value: "Été IPA" }, { value: "Lager" }];
  variants.label.enabledVariants = ["collab", "large"];
  variants.label.dormant = { values: { retired: "Keep my recipe", prior: [{ text: "Old copy", ...style }] }, variants: ["old-collab"] };
  variants.label.values.partner = "Löwenbräu × Été";
  const artwork = record("artwork-codes", ["PNG alpha", "SVG custom art", "texture and mask", "UPC-A", "QR template"]);
  artwork.assets = imageAssets();
  artwork.master.layers.push(
    { id: "background", name: "Art", kind: "image", enabled: true, x: 0, y: 0, anchor: "left", asset: "texture", w: 585, h: 369, role: "background", fit: "cover", style },
    { id: "mask", name: "Mask", kind: "image", enabled: true, x: 0, y: 0, anchor: "left", asset: "mask", w: 585, h: 369, role: "mask", fit: "cover", style },
    { id: "logo", name: "Logo", kind: "image", enabled: true, x: 260, y: 100, anchor: "center", asset: "laurel", w: 36, h: 36, style },
    { id: "barcode", name: "Barcode", kind: "barcode", enabled: true, x: 400, y: 240, anchor: "left", symbology: "upc-a", value: "850051366224", h: 30, moduleW: 1, style },
    { id: "qr", name: "QR", kind: "qr", enabled: true, x: 30, y: 240, anchor: "left", value: "https://example.com/beer/{name|slug}", size: 48, qrStyle: "square", ecLevel: "Q", style },
  );
  const records = [basic, rich, variants, artwork];
  if (!modern) return records;

  const approval = record("approval", ["print approval", "CMYK profile digest"], true);
  approval.label.approval = { approvedAt: 1798761600000, artwork: "a".repeat(64), dpi: 600,
    bleedIn: 0.0625, cmyk: true, profile: "b".repeat(64), pair: false };
  const dormant = record("dormant-order", ["rebind variant order"], true);
  dormant.label.dormant = { values: { recipe: "Citra 8g/L" }, variants: ["seasonal"], variantOrder: ["seasonal", "collab"] };
  const fontAsset = { name: "Poppins-Regular.ttf", bytes: new Uint8Array(readFileSync("src/assets/fonts/Poppins-Regular.ttf")) };
  // The shipped font's real bytes, using the documented regular/semibold/bold content identity.
  const id = `imported:${createHash("sha256").update(fontAsset.bytes).update(fontAsset.bytes).update(fontAsset.bytes).digest("hex").slice(0, 32)}` as const;
  const font = { family: "Poppins", faces: { regular: fontAsset, semibold: fontAsset, bold: fontAsset } };
  const carried = record("font-carried", ["embedded unreferenced real font"], true);
  carried.assets.fonts = { [id]: font };
  const referenced = record("font-referenced", ["master imported font", "label imported-font override"], true);
  referenced.assets.fonts = { [id]: font };
  (referenced.master.layers[0] as TextLayer).fontFamily = id;
  referenced.label.overrides = { name: { fontFamily: id } };
  const mask = record("positioned-mask", ["positioned white-ink mask", "inversion", "CMYK fill"], true);
  mask.assets = imageAssets();
  mask.master.layers.push({ id: "print-mask", name: "White ink", kind: "image", enabled: true, x: 120, y: 80,
    anchor: "left", asset: "laurel", w: 70, h: 44, role: "printMask", maskEffect: "white", invertMask: true,
    style: { fill: "cmyk(10,20,30,40)", layer: "white" } });
  const guides = record("guide-attachments", ["independent guide line and edge", "edge binding"], true);
  guides.master.layers[0].guideX = { line: "center", edge: "right" };
  guides.master.layers[1].y = 0;
  guides.master.layers[1].binding = { to: "name", side: "bottom", gap: 6 };
  records.push(approval, dormant, carried, referenced, mask, guides);
  return records;
}
