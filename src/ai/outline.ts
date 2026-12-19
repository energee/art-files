import type { Font } from "@pdf-lib/fontkit";
import type { FontFamilyId } from "../fontCatalog";
import type { Face, PlacedPaths, PlacedText, StrokeSpec } from "../plan";
import type { PlacedLayer } from "../planLayers";
import { barcodeDigit, outlineText } from "../pdf/outline";
import { describeCodepoints, VARIATION_SELECTOR } from "../textheight";
import type { dilate } from "./expand";

export type FaceFont = (face: Face, family?: FontFamilyId) => Font;

/** Replace live paint in place in the drawing order. Only the underlay is
 *  unioned: Illustrator must still let the operator select the original fills. */
export async function outlineItems(items: readonly PlacedLayer[], font: FaceFont, expand: typeof dilate): Promise<PlacedLayer[]> {
  const out: PlacedLayer[] = [];
  const glyphs = (run: PlacedText) => {
    const face = font(run.face, run.fontFamily);
    for (const ch of run.text) {
      const cp = ch.codePointAt(0)!;
      if (!VARIATION_SELECTOR.test(ch) && !face.hasGlyphForCodePoint(cp))
        throw new Error(`${run.id}: cannot outline ${describeCodepoints([cp])} in ${face.fullName}. Choose a font that supports it.`);
    }
    return outlineText(face, run, "glyph");
  };
  for (const item of items) {
    let fill: PlacedPaths;
    let stroke: StrokeSpec | null;
    switch (item.kind) {
      case "page":
      case "image":
        out.push(item);
        continue;
      case "paths":
        stroke = item.stroke;
        fill = stroke ? { ...item, stroke: null } : item;
        break;
      case "text":
        stroke = item.stroke;
        fill = { kind: "paths", id: item.id, x: 0, y: 0, paths: glyphs(item), fill: item.fill, layer: item.layer, stroke: null };
        break;
      case "barcode": {
        const paths = item.geo.bars.map(({ x, yTop, w, h }) => `M ${x} ${yTop} h ${w} v ${h} h ${-w} Z`);
        for (const digit of item.digits) paths.push(...glyphs(barcodeDigit(item, digit)));
        stroke = item.S > 0 && item.stroke !== "none" ? { fill: item.stroke, layer: item.strokeLayer, w: item.S } : null;
        fill = { kind: "paths", id: item.id, x: 0, y: 0, paths, fill: item.fill, layer: item.fillLayer, stroke: null };
        break;
      }
      default:
        throw new Error(`Unsupported Illustrator item: ${JSON.stringify(item satisfies never)}`);
    }
    if (!fill.paths.length) continue;
    if (stroke && stroke.w > 0) {
      const paths = await expand(fill.paths, stroke.w);
      if (!paths.length) throw new Error(`${item.id}: could not outline the keyline.`);
      out.push({ ...fill, paths, fillRule: "evenodd", fill: stroke.fill, layer: stroke.layer });
    }
    out.push(fill);
  }
  return out;
}
