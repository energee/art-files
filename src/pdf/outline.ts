// Outlines stay in label coordinates (top-left origin), ready for
// drawSvgPath(path, { x: 0, y: PAGE.h }).
import type { Font, Glyph } from "@pdf-lib/fontkit";
import { digitStartX, type PlacedBarcode, type PlacedText } from "../plan";

type Pt = [number, number];
type Knot = { linked: false; points: [number, number, number, number, number, number] };
type OutlineFont = Pick<Font, "unitsPerEm" | "layout">;

/** Neutral cubic paths; the PSD adapter (psd/build.ts digitGroupPaths) converts them to ag-psd's BezierPath. */
interface OutlinePath {
  readonly closed: true;
  readonly knots: readonly Knot[];
}

export interface GlyphPaths {
  readonly paths: readonly OutlinePath[];
  /** Control-point bounds in label coordinates, retained for PSD's barcode contract. */
  readonly bbox: { minX: number; maxX: number; minY: number; maxY: number };
}

const knot = (cIn: Pt, anchor: Pt, cOut: Pt): Knot => ({
  linked: false,
  points: [cIn[0], cIn[1], anchor[0], anchor[1], cOut[0], cOut[1]],
});

/** Use pdf-lib's shaped glyph sequence and raw advances, without GPOS
 *  kerning or offsets. Tracked runs disable ligatures on both plates (#776). */
function walkGlyphs(
  font: OutlineFont, text: string, size: number, rotated: boolean, anchorX: number, anchorY: number,
  tracking: number, draw: (glyph: Glyph, toLabel: (x: number, y: number) => Pt) => void,
) {
  const scale = size / font.unitsPerEm;
  let advance = 0;
  const toLabel = rotated
    ? (x: number, y: number): Pt => [anchorX - y * scale, anchorY - (advance + x * scale)]
    : (x: number, y: number): Pt => [anchorX + advance + x * scale, anchorY - y * scale];
  for (const glyph of font.layout(text, tracking ? { liga: false } : undefined).glyphs) {
    draw(glyph, toLabel);
    advance += glyph.advanceWidth * scale + tracking;
  }
}

function appendContours(glyph: Glyph, toLabel: (x: number, y: number) => Pt, paths: OutlinePath[], track?: (p: Pt) => void) {
  let points: { anchor: Pt; in?: Pt; out?: Pt }[] = [];
  let last: Pt = [0, 0];
  const flush = () => {
    if (points.length >= 2)
      paths.push({ closed: true, knots: points.map((point) => knot(point.in ?? point.anchor, point.anchor, point.out ?? point.anchor)) });
    points = [];
  };
  for (const command of glyph.path.commands) {
    if (command.command === "moveTo" || command.command === "lineTo") {
      if (command.command === "moveTo") flush();
      last = toLabel(command.args[0], command.args[1]);
      points.push({ anchor: last });
      track?.(last);
    } else if (command.command === "quadraticCurveTo") {
      const control = toLabel(command.args[0], command.args[1]);
      const end = toLabel(command.args[2], command.args[3]);
      const c1: Pt = [last[0] + (2 / 3) * (control[0] - last[0]), last[1] + (2 / 3) * (control[1] - last[1])];
      const c2: Pt = [end[0] + (2 / 3) * (control[0] - end[0]), end[1] + (2 / 3) * (control[1] - end[1])];
      points[points.length - 1].out = c1;
      points.push({ anchor: end, in: c2 });
      track?.(control);
      track?.(end);
      last = end;
    } else if (command.command === "bezierCurveTo") {
      const c1 = toLabel(command.args[0], command.args[1]);
      const c2 = toLabel(command.args[2], command.args[3]);
      const end = toLabel(command.args[4], command.args[5]);
      points[points.length - 1].out = c1;
      points.push({ anchor: end, in: c2 });
      track?.(c1);
      track?.(c2);
      track?.(end);
      last = end;
    } else if (command.command === "closePath") flush();
  }
  flush();
}

export function glyphPaths(
  font: OutlineFont, text: string, size: number, rotated: boolean, anchorX: number, anchorY: number, tracking = 0,
): GlyphPaths {
  const paths: OutlinePath[] = [];
  const bbox = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  const track = (point: Pt) => {
    bbox.minX = Math.min(bbox.minX, point[0]);
    bbox.maxX = Math.max(bbox.maxX, point[0]);
    bbox.minY = Math.min(bbox.minY, point[1]);
    bbox.maxY = Math.max(bbox.maxY, point[1]);
  };
  walkGlyphs(font, text, size, rotated, anchorX, anchorY, tracking, (glyph, toLabel) => appendContours(glyph, toLabel, paths, track));
  return { paths, bbox };
}

function contourData(path: OutlinePath): string {
  const first = path.knots[0].points;
  let d = `M ${first[2]} ${first[3]}`;
  for (let i = 1; i < path.knots.length; i++) {
    const previous = path.knots[i - 1].points;
    const current = path.knots[i].points;
    d += ` C ${previous[4]} ${previous[5]} ${current[0]} ${current[1]} ${current[2]} ${current[3]}`;
  }
  const last = path.knots.at(-1)!.points;
  return `${d} C ${last[4]} ${last[5]} ${first[0]} ${first[1]} ${first[2]} ${first[3]} Z`;
}

/** One compound path for the print plate, or one per visible glyph for
 *  Illustrator. A glyph's counters always stay in its own compound path. */
export function outlineText(font: OutlineFont, item: PlacedText, grouping: "run" | "glyph" = "run"): string[] {
  const paths: OutlinePath[] = [];
  const out: string[] = [];
  walkGlyphs(font, item.text, item.size, item.rotated, item.x, item.y, item.tracking, (glyph, toLabel) => {
    appendContours(glyph, toLabel, paths);
    if (grouping === "glyph" && paths.length) {
      out.push(paths.map(contourData).join(" "));
      paths.length = 0;
    }
  });
  if (paths.length) out.push(paths.map(contourData).join(" "));
  return out;
}

/** Both the spot pass and the Illustrator pass use the planned digit anchors. */
export function barcodeDigit(item: PlacedBarcode, digit: PlacedBarcode["digits"][number]): PlacedText {
  return {
    kind: "text", id: item.id, text: digit.text, face: "regular", size: item.textSize,
    x: digitStartX(digit, item.rotated), y: digit.y, rotated: item.rotated,
    fill: item.fill, layer: item.fillLayer, w: digit.w, tracking: 0, stroke: null,
  };
}
