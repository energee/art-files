import svgpath from "svgpath";
import { t } from "@/i18n";
import { quietModulesFor } from "./barcode";
import { reviewCodeDestination } from "./codeDestination";
import { DEFAULT_STROKE_PX, FONT_ASC, FONT_DESC, parseFill, SHIPPED_BLEED_IN, TRIM } from "./layout";
import type { BarcodeLayer, Layer, QrLayer } from "./model/layers";
import type { Box } from "./model/place";
import type { PlacedBarcode } from "./plan";
import type { PlacedLayer } from "./planLayers";
import type { PrintPreflightInput } from "./printPreflight";
import { qrShapes } from "./qr";
import { strokeLayerOf } from "./strokes";

type CodeLayer = BarcodeLayer | QrLayer;
type Issue<T> = T & { severity: "advisory"; layerIds: string[]; kind: CodeLayer["kind"] };
export type CodePreflightIssue =
  | Issue<{ code: "code-quiet-zone"; quietPt: number }>
  | Issue<{ code: "code-obstruction"; obstructingIds: string[] }>
  | Issue<{ code: "code-trim"; dx: number; dy: number; fits: boolean }>
  | Issue<{ code: "code-contrast" }>
  | Issue<{ code: "code-destination"; status: "suspicious" | "indeterminate"; message: string }>;

const EPSILON = 1e-7;
const pathBoxes = new WeakMap<readonly string[], Box | null>();
function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.w - EPSILON && a.x + a.w > b.x + EPSILON
    && a.y < b.y + b.h - EPSILON && a.y + a.h > b.y + EPSILON;
}
function grow(b: Box, pad: number): Box {
  return { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad };
}

/** Conservative control-point bounds for vector ink, not an image's empty
 * authored envelope. Curves can trigger a review, never a collision claim. */
function pathsBox(paths: readonly string[]): Box | null {
  if (pathBoxes.has(paths)) return pathBoxes.get(paths)!;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const point = (x: number, y: number) => {
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  };
  for (const path of paths) svgpath(path).abs().unarc().unshort().iterate((seg, _index, x, y) => {
    const command = seg[0];
    if (command === "Z") return;
    if (command !== "M") point(x, y);
    if (command === "H") point(seg[1] as number, y);
    else if (command === "V") point(x, seg[1] as number);
    else for (let i = 1; i + 1 < seg.length; i += 2) point(seg[i] as number, seg[i + 1] as number);
  });
  const box = left < right && top < bottom ? { x: left, y: top, w: right - left, h: bottom - top } : null;
  pathBoxes.set(paths, box);
  return box;
}

function itemBox(item: PlacedLayer, shift: number): Box | null {
  switch (item.kind) {
    case "page": return item.role === "mask" ? null : item;
    case "image": return item.printMask ? null : { x: item.x + shift, y: item.y + shift, w: item.w, h: item.h };
    case "paths": {
      const box = pathsBox(item.paths);
      if (!box) return null;
      return grow({ ...box, x: box.x + item.x + shift, y: box.y + item.y + shift }, item.stroke?.w ?? 0);
    }
    case "text": {
      if (!item.text.trim()) return null;
      return grow({
        x: (item.rotated ? item.x - FONT_ASC * item.size : item.x) + shift,
        y: (item.rotated ? item.y - item.w : item.y - FONT_ASC * item.size) + shift,
        w: item.rotated ? (FONT_ASC + FONT_DESC) * item.size : item.w,
        h: item.rotated ? item.w : (FONT_ASC + FONT_DESC) * item.size,
      }, item.stroke?.w ?? 0);
    }
    case "barcode": {
      let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
      for (const b of item.footprint) {
        x = Math.min(x, b.x); y = Math.min(y, b.yTop);
        right = Math.max(right, b.x + b.w); bottom = Math.max(bottom, b.yTop + b.h);
      }
      return grow({ x: x + shift, y: y + shift, w: right - x, h: bottom - y }, item.S);
    }
  }
}

function barcodeScan(item: PlacedBarcode, layer: BarcodeLayer, shift: number): Box {
  const first = item.geo.bars[0], last = item.geo.bars[item.geo.bars.length - 1];
  const quiet = quietModulesFor(layer.symbology) * item.geo.mod;
  return item.rotated
    ? { x: first.x + shift, y: last.yTop + shift - quiet, w: layer.h, h: first.yTop + first.h - last.yTop + 2 * quiet }
    : { x: first.x + shift - quiet, y: first.yTop + shift, w: last.x + last.w - first.x + 2 * quiet, h: layer.h };
}

function luminance({ r, g, b }: { r: number; g: number; b: number }): number {
  const linear = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}
function poorContrast(layer: CodeLayer): boolean {
  const s = layer.style;
  const { rgb: foregroundRgb } = parseFill(s.fill);
  const foreground = luminance(foregroundRgb);
  const strokeVisible = !!s.stroke && s.stroke !== "none"
    && ((s.strokeWidth ?? DEFAULT_STROKE_PX) > 0 || (layer.kind === "qr" && layer.solidBackground));
  const background = strokeVisible ? luminance(parseFill(s.stroke!).rgb) : 1;
  const { r, g, b } = foregroundRgb;
  // Approximate screen luminance is a review heuristic, not press reflectance.
  // Red bars also disappear under many retail red-light scanners.
  return s.fill === "none" || s.layer === "metallic" || (!!strokeVisible && strokeLayerOf(s) === "metallic")
    || foreground > 0.3 || background < 0.65 || (background + 0.05) / (foreground + 0.05) < 4.5
    || (layer.kind === "barcode" && r > 0.6 && g < 0.4 && b < 0.4);
}

/** Synchronous, DOM-free checks of the exported display list. All findings
 * require operator review; no code value or artwork is changed here. */
export function codePreflight({ layers, items, bleedIn }: PrintPreflightInput): CodePreflightIssue[] {
  const issues: CodePreflightIssue[] = [];
  if (!layers.some(layer => layer.enabled && (layer.kind === "barcode" || layer.kind === "qr") && layer.value.trim())) return issues;
  const shift = (bleedIn - SHIPPED_BLEED_IN) * 72;
  const trim = { x: bleedIn * 72, y: bleedIn * 72, ...TRIM };
  const enabledIds = new Set<string>();
  for (const layer of layers) if (layer.enabled) enabledIds.add(layer.id);
  const boxes = items.map(item => enabledIds.has(item.id) ? itemBox(item, shift) : null);
  for (const layer of layers) {
    if (!layer.enabled || (layer.kind !== "barcode" && layer.kind !== "qr") || !layer.value.trim()) continue;
    const indexes: number[] = [];
    for (let i = 0; i < items.length; i++) if (items[i].id === layer.id) indexes.push(i);
    if (!indexes.length) continue; // Empty/invalid codes are handled by resolution.
    const lastIndex = indexes[indexes.length - 1];
    const last = items[lastIndex];
    let quiet: number;
    let scan: Box;
    if (layer.kind === "barcode") {
      if (last.kind !== "barcode") continue;
      quiet = quietModulesFor(layer.symbology) * layer.moduleW;
      scan = barcodeScan(last, layer, shift);
    } else {
      if (last.kind !== "paths") continue;
      quiet = 4 * layer.size / qrShapes(layer.value, { style: layer.qrStyle, ecLevel: layer.ecLevel, rotation: layer.rotation }).count;
      scan = grow({ x: last.x + shift, y: last.y + shift, w: layer.size, h: layer.size }, quiet);
    }
    // Captions, extended guards and halos also have to survive trimming,
    // even though only the scan-axis quiet zones affect bar decoding.
    let left = scan.x, top = scan.y, right = scan.x + scan.w, bottom = scan.y + scan.h;
    for (const index of indexes) {
      const box = boxes[index];
      if (!box) continue;
      left = Math.min(left, box.x); top = Math.min(top, box.y);
      right = Math.max(right, box.x + box.w); bottom = Math.max(bottom, box.y + box.h);
    }
    const base = { severity: "advisory" as const, layerIds: [layer.id], kind: layer.kind };
    const fits = right - left <= trim.w + EPSILON && bottom - top <= trim.h + EPSILON;
    const dx = left < trim.x ? trim.x - left : Math.min(0, trim.x + trim.w - right);
    const dy = top < trim.y ? trim.y - top : Math.min(0, trim.y + trim.h - bottom);
    if (Math.abs(dx) > EPSILON || Math.abs(dy) > EPSILON || !fits)
      issues.push({ ...base, code: "code-trim", dx, dy, fits });
    if (poorContrast(layer)) issues.push({ ...base, code: "code-contrast" });
    const backed = layer.solidBackground && !!layer.style.stroke && layer.style.stroke !== "none"
      && (layer.kind === "qr" || (last.kind === "barcode" && last.S > 0));
    let exposed = false;
    const obstructingIds = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      if (items[i].id === layer.id || !boxes[i] || !overlaps(scan, boxes[i]!)) continue;
      if (i > lastIndex) obstructingIds.add(items[i].id);
      else if (!backed) exposed = true;
    }
    if (exposed) issues.push({ ...base, code: "code-quiet-zone", quietPt: quiet });
    if (obstructingIds.size) issues.push({ ...base, code: "code-obstruction", obstructingIds: [...obstructingIds] });
    if (layer.kind === "qr") {
      const review = reviewCodeDestination(layer, layers);
      if (review) issues.push({ ...base, code: "code-destination", ...review });
    }
  }
  return issues;
}

export function describeCodeIssue(issue: CodePreflightIssue): string {
  switch (issue.code) {
    case "code-quiet-zone": return t("Artwork may enter the code or its quiet zone. Add a solid light background, keep other ink clear, then scan a printed proof.");
    case "code-obstruction": return t("Later artwork may cover the code or its quiet zone. Move the overlapping layers clear; a background cannot fix ink printed on top.");
    case "code-trim": return t("The code or its required quiet zone crosses trim. Move the whole code inside trim; do not shrink its modules to fit.");
    case "code-contrast": return t("The code may lack print contrast or use metallic ink. Use dark modules on a solid light non-metallic background, then scan a printed proof.");
    case "code-destination": return issue.message;
  }
}

/** Explicit proposals only. Never rewrite a destination, move another layer,
 * break a placement binding or reduce the physical size of a code. */
export function codeRepair(issue: CodePreflightIssue, layer: Layer): Partial<Layer> | null {
  if ((layer.kind !== "barcode" && layer.kind !== "qr") || !issue.layerIds.includes(layer.id) || layer.locked) return null;
  if (issue.code === "code-contrast" || issue.code === "code-quiet-zone") {
    return { solidBackground: true, style: { ...layer.style, fill: "#000000", layer: "white", stroke: "#FFFFFF", strokeLayer: "white", strokeWidth: layer.kind === "qr" ? 0 : 1 } };
  }
  if (issue.code !== "code-trim" || !issue.fits || layer.binding || typeof layer.y !== "number"
    || (layer.guideX && layer.guideX !== "none") || (layer.guideY && layer.guideY !== "none")) return null;
  return { x: layer.x + issue.dx, y: layer.y + issue.dy };
}
