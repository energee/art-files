import { SHIPPED_BLEED_IN, TRIM, FONT_ASC, FONT_DESC } from "./layout";
import { quietModulesFor } from "./barcode";
import type { BarcodeLayer, Layer } from "./model/layers";
import type { Box } from "./model/place";
import { digitStartX, type PlanAssets, type PlacedBarcode, type PlacedText } from "./plan";
import type { PlacedLayer } from "./planLayers";
import { codePreflight, type CodePreflightIssue } from "./codePreflight";
import type { TypographyPreflightIssue } from "./typographyPreflight";

type Edge = "left" | "right" | "top" | "bottom";
type Issue<T> = T & { severity: "error" | "advisory"; layerIds: string[] };

export type PrintPreflightIssue =
  | TypographyPreflightIssue
  | CodePreflightIssue
  | Issue<{ code: "invalid-layer"; message: string }>
  | Issue<{ code: "barcode-digit-overlap"; firstGroup: number; secondGroup: number; clearancePt: number; strokePt: number }>
  | Issue<{ code: "small-text"; sizePt: number; minimumPt: 6 }>
  | Issue<{ code: "missing-artwork"; assetId: string }>
  | Issue<{ code: "low-image-resolution"; assetId: string; ppi: number; ppiX: number; ppiY: number; minimumPpi: 300 }>
  | Issue<{ code: "insufficient-bleed"; source: "document" | "artwork"; availablePt: number; requiredPt: number; edge?: Edge }>;

export interface PrintPreflightInput {
  /** Resolved layers. Disabled layers and deliberately empty image slots are ignored. */
  layers: readonly Layer[];
  /** The export display list, planned with output:true (no field placeholders). */
  items: readonly PlacedLayer[];
  /** Raster art must carry its ORIGINAL pixel dimensions, not preview dimensions. */
  assets: PlanAssets;
  bleedIn: number;
}

const EPSILON = 1e-7;
const STANDARD_BLEED_PT = SHIPPED_BLEED_IN * 72;

function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function textBox(run: Pick<PlacedText, "x" | "y" | "w" | "size" | "rotated"> & { stroke: { w: number } | null }, shift: number): Box {
  const stroke = run.stroke?.w ?? 0;
  const x = run.rotated ? run.x - FONT_ASC * run.size : run.x;
  const y = run.rotated ? run.y - run.w : run.y - FONT_ASC * run.size;
  const w = run.rotated ? (FONT_ASC + FONT_DESC) * run.size : run.w;
  const h = run.rotated ? run.w : (FONT_ASC + FONT_DESC) * run.size;
  return { x: x + shift - stroke, y: y + shift - stroke, w: w + 2 * stroke, h: h + 2 * stroke };
}

/** The outer bars bound the scan axis, not the caption. An outline can leave
 * the reserved quiet zones exposed to artwork even when every bar is legible. */
export function scanBox(item: PlacedBarcode, layer: BarcodeLayer, shift: number): Box {
  const { bars, mod } = item.geo;
  const first = bars[0], last = bars[bars.length - 1];
  const quiet = quietModulesFor(layer.symbology) * mod;
  return item.rotated
    ? { x: first.x + shift, y: last.yTop + shift - quiet, w: layer.h, h: first.yTop + first.h - last.yTop + 2 * quiet }
    : { x: first.x + shift - quiet, y: first.yTop + shift, w: last.x + last.w - first.x + 2 * quiet, h: layer.h };
}

function barcodeIssues(item: PlacedBarcode, issues: PrintPreflightIssue[]): void {
  // Advance widths are conservative envelopes, not glyph outlines. A negative
  // clearance asks for review; it does not prove that the printed ink collides.
  for (let firstGroup = 0; firstGroup < item.digits.length; firstGroup++) {
    const first = item.digits[firstGroup];
    const firstStart = item.rotated ? first.y - first.w : first.x - first.w / 2;
    for (let secondGroup = firstGroup + 1; secondGroup < item.digits.length; secondGroup++) {
      const second = item.digits[secondGroup];
      const secondStart = item.rotated ? second.y - second.w : second.x - second.w / 2;
      const clearancePt = Math.max(firstStart, secondStart)
        - Math.min(firstStart + first.w, secondStart + second.w) - 2 * item.S;
      if (clearancePt >= -EPSILON) continue;
      issues.push({ code: "barcode-digit-overlap", severity: "advisory", layerIds: [item.id],
        firstGroup, secondGroup, clearancePt, strokePt: item.S });
    }
  }
}

function artworkBleedIssues(id: string, box: Box, bleedPt: number, issues: PrintPreflightIssue[]): void {
  if (bleedPt <= 0) return;
  const trim = { x: bleedPt, y: bleedPt, ...TRIM };
  const right = box.x + box.w;
  const bottom = box.y + box.h;
  const trimRight = trim.x + trim.w;
  const trimBottom = trim.y + trim.h;
  // Only art actually meeting the cut needs to extend past it. Interior logos
  // do not need bleed. Rectangles cannot establish opaque pixel coverage.
  const edges: [Edge, boolean, number][] = [
    ["left", box.x <= trim.x + EPSILON && right > trim.x && bottom > trim.y && box.y < trimBottom, trim.x - box.x],
    ["right", right >= trimRight - EPSILON && box.x < trimRight && bottom > trim.y && box.y < trimBottom, right - trimRight],
    ["top", box.y <= trim.y + EPSILON && bottom > trim.y && right > trim.x && box.x < trimRight, trim.y - box.y],
    ["bottom", bottom >= trimBottom - EPSILON && box.y < trimBottom && right > trim.x && box.x < trimRight, bottom - trimBottom],
  ];
  for (const [edge, meetsTrim, availablePt] of edges) {
    if (!meetsTrim || availablePt >= bleedPt - EPSILON) continue;
    issues.push({ code: "insufficient-bleed", severity: "advisory", layerIds: [id],
      source: "artwork", edge, availablePt: Math.max(0, availablePt), requiredPt: bleedPt });
  }
}

/** DOM-free checks over the SAME fitted rectangles and text runs exports draw.
 * Missing artwork blocks export; print-quality checks are recommendations,
 * not press certification.
 * No layout globals are read or changed: bleed is an explicit snapshot. */
export function printPreflight(input: PrintPreflightInput): PrintPreflightIssue[] {
  const { layers, items, assets, bleedIn } = input;
  const issues: PrintPreflightIssue[] = codePreflight(input);
  const enabled = new Map<string, Layer>();
  for (const layer of layers) {
    if (!layer.enabled) continue;
    enabled.set(layer.id, layer);
    if (layer.kind === "image" && layer.asset && !assets.custom?.[layer.asset]) {
      issues.push({ code: "missing-artwork", severity: "error", layerIds: [layer.id], assetId: layer.asset });
    }
  }
  const bleedPt = bleedIn * 72;
  const shift = bleedPt - STANDARD_BLEED_PT;
  const page = { x: 0, y: 0, w: TRIM.w + 2 * bleedPt, h: TRIM.h + 2 * bleedPt };
  if (bleedPt < STANDARD_BLEED_PT - EPSILON) {
    issues.push({ code: "insufficient-bleed", severity: "advisory", layerIds: [],
      source: "document", availablePt: bleedPt, requiredPt: STANDARD_BLEED_PT });
  }
  const smallestText = new Map<string, number>();
  for (const item of items) {
    const layer = enabled.get(item.id);
    if (!layer) continue;
    if (item.kind === "text" && item.text.trim() && item.size < 6 && intersects(textBox(item, shift), page)) {
      smallestText.set(item.id, Math.min(smallestText.get(item.id) ?? Infinity, item.size));
    }
    if (item.kind === "barcode") {
      barcodeIssues(item, issues);
      if (item.textSize < 6 && item.digits.some((digit) => intersects(textBox({
        x: digitStartX(digit, item.rotated), y: digit.y, w: digit.w,
        size: item.textSize, rotated: item.rotated, stroke: { w: item.S },
      }, shift), page))) smallestText.set(item.id, item.textSize);
    }
    if (item.kind !== "image" && item.kind !== "page") continue;
    // Page art is ALREADY in page space; ordinary images receive BLEED_SHIFT
    // at the output boundary. Never use an image layer's unfilled envelope.
    const box = { x: item.x, y: item.y, w: item.w, h: item.h };
    if (item.kind === "image") { box.x += shift; box.y += shift; }
    if (!intersects(box, page)) continue;
    artworkBleedIssues(item.id, box, bleedPt, issues);
    const art = item.asset ? assets.custom?.[item.asset]?.art : undefined;
    if (art?.kind !== "raster") continue;
    // Even when cover-fit art is cropped, its full fitted size determines
    // sampling density. Dividing original pixels by the clipped page would
    // overestimate PPI and miss low-resolution panoramic backgrounds.
    const ppiX = art.w * 72 / item.w;
    const ppiY = art.h * 72 / item.h;
    const ppi = Math.min(ppiX, ppiY);
    if (ppi < 300 - EPSILON) {
      issues.push({ code: "low-image-resolution", severity: "advisory", layerIds: [item.id],
        assetId: item.asset!, ppi, ppiX, ppiY, minimumPpi: 300 });
    }
  }
  for (const [id, sizePt] of smallestText) {
    issues.push({ code: "small-text", severity: "advisory", layerIds: [id], sizePt, minimumPt: 6 });
  }
  return issues;
}
