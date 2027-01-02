// Typography diagnostics use the export planner and the actual embedded faces.
// They report issues and suggest explicit edits; they never rewrite a document.
import type { TextLayer } from "./model/layers";
import { bindingOf, guideOf, hAnchorOf, vAnchorOf } from "./model/layers";
import { FACE_WEIGHT, type FontFamilyId } from "./fontCatalog";
import { openFont } from "./fontkit";
import { planTextLayout, type TextLayout } from "./planLayers";
import type { Face } from "./plan";

export interface TypographyLayout extends TextLayout {
  minimumLeading: number;
  substitutions: { requested: number; actual: number; name: string | null }[];
}
export type TypographyMeasure = (layer: TextLayer) => TypographyLayout;

export function createTypographyMeasure(bytes: Record<Face, Uint8Array>): TypographyMeasure {
  const fonts = {
    regular: openFont(bytes.regular), semibold: openFont(bytes.semibold), bold: openFont(bytes.bold),
  };
  const measure = (text: string, size: number, face: Face) => {
    const font = fonts[face];
    return font.layout(text).glyphs.reduce((sum, glyph) => sum + glyph.advanceWidth, 0) * size / font.unitsPerEm;
  };
  return (layer: TextLayer) => {
    const layout = planTextLayout(layer, measure);
    const used = new Set<Face>();
    // Measure foreground glyph outlines. Contrasting background halos may
    // intentionally merge into a shared keyline without colliding letters.
    const ink = new Map<number, { top: number; bottom: number }>();
    for (const run of layout.runs) {
      if (!run.text.trim()) continue;
      used.add(run.face);
      const font = fonts[run.face];
      const baseline = run.rotated ? run.x : run.y;
      let top = Infinity, bottom = -Infinity;
      for (const glyph of font.layout(run.text).glyphs) {
        const box = glyph.bbox;
        if (box.maxY <= box.minY) continue; // Spaces have no printed outline.
        top = Math.min(top, baseline - box.maxY * run.size / font.unitsPerEm);
        bottom = Math.max(bottom, baseline - box.minY * run.size / font.unitsPerEm);
      }
      if (top === Infinity) continue;
      const previous = ink.get(baseline);
      ink.set(baseline, {
        top: Math.min(previous?.top ?? Infinity, top),
        bottom: Math.max(previous?.bottom ?? -Infinity, bottom),
      });
    }
    let minimumLeading = 0;
    let previous: { baseline: number; bottom: number } | undefined;
    for (const [baseline, bounds] of ink) {
      if (previous) {
        const steps = (baseline - previous.baseline) / layout.baselineStep;
        const required = (bounds.top < previous.bottom)
          ? (baseline - previous.baseline + previous.bottom - bounds.top) / steps / layer.size : 0;
        minimumLeading = Math.max(minimumLeading, required);
      }
      previous = { baseline, bottom: bounds.bottom };
    }
    const substitutions = [...used].flatMap((face) => {
      const font = fonts[face];
      // fontkit's declarations omit OS/2 weight, the same metadata fontImport
      // uses to assign each supplied file to its nearest requested face.
      const metadata = font as unknown as { "OS/2"?: { usWeightClass: number } };
      const actual = metadata["OS/2"]?.usWeightClass;
      return actual !== undefined && actual !== FACE_WEIGHT[face]
        ? [{ requested: FACE_WEIGHT[face], actual, name: font.postscriptName ?? font.familyName }] : [];
    });
    return { ...layout, minimumLeading, substitutions };
  };
}

export interface BaselinePosition {
  axis: "x" | "y";
  guide: boolean;
  value: number;
  offset: number;
}
export type BaselineMeasure = (layer: TextLayer, layout: TextLayout) => BaselinePosition | null;

/** The coordinate of the first baseline, in the same frame as the existing
 *  position field (page origin, or an attached guide). Bound layers follow
 *  another layer, so an absolute baseline edit must not detach that binding. */
export function firstBaseline(layer: TextLayer, layout: Pick<TextLayout, "lineCount" | "firstBaseline" | "w" | "h">): BaselinePosition | null {
  if (!layout.lineCount || bindingOf(layer) || typeof layer.y !== "number") return null;
  const rotated = layer.rotation === 90;
  const fraction = rotated
    ? ({ left: 0, center: 0.5, right: 1 } as const)[hAnchorOf(layer)]
    : ({ top: 0, middle: 0.5, bottom: 1 } as const)[vAnchorOf(layer)];
  const offset = layout.firstBaseline - fraction * (rotated ? layout.w : layout.h);
  return {
    axis: rotated ? "x" as const : "y" as const,
    guide: !!guideOf(rotated ? layer.guideX : layer.guideY),
    value: (rotated ? layer.x : layer.y) + offset,
    offset,
  };
}

const cached = new Map<FontFamilyId, Promise<TypographyMeasure>>();
export function loadTypographyMeasure(family: FontFamilyId): Promise<TypographyMeasure> {
  let result = cached.get(family);
  if (!result) {
    result = import("./fonts").then(({ loadFonts }) => loadFonts(family)).then(createTypographyMeasure).catch((error) => {
      cached.delete(family);
      throw error;
    });
    cached.set(family, result);
  }
  return result;
}
