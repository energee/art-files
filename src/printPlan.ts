import { usedFontFamilies, type FontFamilyId } from "@/fontCatalog";
import { loadFonts } from "@/fonts";
import { withGeometry, type Geometry } from "@/layout";
import type { Layer } from "@/model/layers";
import type { Assets } from "@/pdf/build";
import type { PlanAssets } from "@/plan";
import { planLayers, type PlacedLayer } from "@/planLayers";

export type PlannedOutput = {
  items: PlacedLayer[];
  packs: Record<FontFamilyId, Assets["fonts"]>;
  assets: PlanAssets;
  bleedIn: number;
};

/** Full-size output, without placeholders, measured with the unkerned widths
 * used by the PDF writer. Approval compares this same display list. */
export async function planOutput(
  geometry: Geometry, assets: PlanAssets, family: FontFamilyId, drawLayers: Layer[],
  loadFamily: (id: FontFamilyId) => Promise<Assets["fonts"]> = loadFonts,
): Promise<PlannedOutput> {
  const [{ pdfMeasureFace }, loaded] = await Promise.all([
    import("@/pdf/build"),
    Promise.all(usedFontFamilies(family, drawLayers).map(async (id) => [id, await loadFamily(id)] as const)),
  ]);
  const packs = Object.fromEntries(loaded) as Record<FontFamilyId, Assets["fonts"]>;
  const measure = await pdfMeasureFace(packs, family);
  const items = withGeometry(geometry, () => planLayers(drawLayers, measure, assets, { output: true }));
  return { items, packs, assets, bleedIn: geometry.bleedIn };
}
