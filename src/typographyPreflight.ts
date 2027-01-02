import type { FontFamilyId } from "./fontCatalog";
import type { Layer } from "./model/layers";
import type { Face } from "./plan";
import type { PrintPreflightIssue } from "./printPreflight";
import { printableText } from "./description";
import { createTypographyMeasure, type TypographyMeasure } from "./typography";

type Advisory<T> = T & { severity: "advisory"; layerIds: string[] };
export type TypographyPreflightIssue =
  | Advisory<{ code: "text-wrap-overflow"; widthPt: number; requiredPt: number }>
  | Advisory<{ code: "text-line-overlap"; leading: number; minimumLeading: number }>
  | Advisory<{ code: "font-weight-substitution"; family: FontFamilyId; requested: number; actual: number; name: string | null }>
  | { code: "missing-font-face"; severity: "error"; layerIds: string[]; family: FontFamilyId; face: Face };

/** DOM-free, output-only diagnostics over the actual embedded font bytes.
 * Import lazily: fontkit and font bundles never belong in the dialog's bundle. */
export function typographyPreflight(
  layers: readonly Layer[], family: FontFamilyId,
  fonts: ReadonlyMap<FontFamilyId, Record<Face, Uint8Array>>,
): PrintPreflightIssue[] {
  const issues: PrintPreflightIssue[] = [];
  const measures = new Map<FontFamilyId, TypographyMeasure>();
  for (const layer of layers) {
    if (!layer.enabled || layer.kind !== "text") continue;
    // The output planner suppresses an unfilled placeholder field, including
    // its suffix. Never preflight something that will not be printed.
    if ((layer.placeholder || !layer.suffix) && layer.lines.every(line => !printableText(line.text).trim())) continue;
    const id = layer.fontFamily ?? family;
    const bytes = fonts.get(id);
    const missing = (["regular", "semibold", "bold"] as const).filter(face => !bytes?.[face]?.byteLength);
    if (missing.length) {
      // Output embeds the complete face pack, even for a plain-text layer.
      // Missing bytes must not be silently replaced with another face.
      for (const face of missing) issues.push({ code: "missing-font-face", severity: "error", layerIds: [layer.id], family: id, face });
      continue;
    }
    let measure = measures.get(id);
    if (!measure) measures.set(id, measure = createTypographyMeasure(bytes!));
    const layout = measure(layer);
    if (!layout.runs.some(run => run.text.trim())) continue;
    if (layout.overflow > 1e-7) issues.push({ code: "text-wrap-overflow", severity: "advisory", layerIds: [layer.id],
      widthPt: layer.width!, requiredPt: layout.widestLine });
    if (layout.minimumLeading > 0) issues.push({ code: "text-line-overlap", severity: "advisory", layerIds: [layer.id],
      leading: layer.leading ?? 1.2, minimumLeading: layout.minimumLeading });
    for (const substitution of layout.substitutions) issues.push({ code: "font-weight-substitution", severity: "advisory",
      layerIds: [layer.id], family: id, ...substitution });
  }
  return issues;
}

