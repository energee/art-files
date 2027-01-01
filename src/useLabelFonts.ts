// useLabelFonts.ts — the fonts this label draws with: the master's own and the
// ones its layers name instead. Starts loading them and reports one that fails.
import { useEffect, useMemo } from "react";
import { type FontFamilyId, fontFamilyOf, usedFontFamilies } from "@/fontCatalog";
import { importedFamilies, loadLabelFaces } from "@/fonts";
import { errMsg } from "@/lib/utils";
import type { Master } from "@/model/layers";
import type { LayerRow } from "@/model/rows";
import { useOwnedToast } from "@/useOwnedToast";

export function useLabelFonts(active: boolean, master: Master, rows: readonly LayerRow[]) {
  // The font gate right here and the preview's asset assembly
  // (useRenderSource.ts) fail on the same missing font, so they report through
  // one owned toast, not two. Its clear() leaves an image or texture error
  // alone (#511).
  const assetError = useOwnedToast(active);
  // Warm the face-aware measure for the families this label uses (the single
  // font gate) and surface a font-load failure early. Only the master's
  // family and the layers' overrides load (#411); picking another family
  // changes fontKey and loads it. useRenderSource and useExport each await
  // loadLabelFaces themselves, so nothing here is stored. Every listed row
  // counts, disabled ones too, since the inspector measures those boxes.
  const family = fontFamilyOf(master, importedFamilies());
  const fontKey = useMemo(() => usedFontFamilies(family, rows.map((r) => r.layer)).join(","), [family, rows]);
  const fontOverrides = useMemo(() => fontKey.split(",").slice(1) as FontFamilyId[], [fontKey]);
  useEffect(() => {
    let cancelled = false;
    loadLabelFaces(family, fontOverrides)
      .catch((error) => { if (!cancelled) assetError.set(errMsg(error)); });
    return () => { cancelled = true; };
  }, [family, fontOverrides, assetError]);
  return { family, fontOverrides, assetError };
}
