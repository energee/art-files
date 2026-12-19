// CharacterHeight.tsx — editable minimum and maximum printed character heights,
// characters per inch, and a
// warning naming any character the layer's font cannot print. Rendering shapes
// the text with fontkit, so it is memoized on what the shaping reads (#731):
// the layer's text and type, never where it sits.
import { memo, useEffect, useState } from "react";
import type { TextLayer } from "@/model/layers";
import type { FontFamilyId } from "@/fontCatalog";
import type * as Heights from "@/textheight";
import { errMsg } from "@/lib/utils";
import { ignoringPlacement } from "./LayerInspectorControls";
import { ScrubField } from "./ScrubField";
import { useTranslation } from "@/i18n";


export const CharacterHeight = memo(function CharacterHeight({ layer, family, onChange }: {
  layer: TextLayer; family: FontFamilyId; onChange: (size: number) => void;
}) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<Heights.TextChecks & {
    sizeForMinimum: typeof Heights.sizeForMinimum; describeCodepoints: typeof Heights.describeCodepoints;
  } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    setError("");
    void import("@/textheight").then(async (module) => ({
      ...await module.loadTextChecks(family),
      sizeForMinimum: module.sizeForMinimum, describeCodepoints: module.describeCodepoints,
    })).then((result) => { if (!cancelled) setLoaded(result); })
      .catch((reason) => { if (!cancelled) setError(errMsg(reason)); });
    return () => { cancelled = true; };
  }, [family]);
  let range: Heights.CharacterHeights | null = null;
  let message = error;
  let missing: number[] = [];
  if (loaded) {
    try { missing = loaded.missingGlyphs(layer); range = loaded.measure(layer); }
    catch (reason) { message = errMsg(reason); }
  }
  // Export refuses these characters; say so while the text is being typed.
  const glyphWarning = loaded && missing.length > 0 && <p role="alert" className="text-xs text-warning-text">
    {t("This font cannot print {{characters}}. Replace them or choose another font.", { characters: loaded.describeCodepoints(missing) })}
  </p>;
  if (message) return <>{glyphWarning}<p role="status" className="text-xs text-warning-text">{t("Character height unavailable: {{message}}", { message })}</p></>;
  if (!loaded) return <p role="status" className="text-xs text-muted-foreground">{t("Measuring character height…")}</p>;
  if (!range) return <>{glyphWarning}<p className="text-xs text-muted-foreground">{t("Add letters or numbers to measure their printed height.")}</p></>;
  const max = (Math.ceil((range.max - 1e-9) * 100) / 100).toFixed(2);
  const tallest = t("Tallest character: {{height}} mm", { height: max });
  const cpi = range.cpi.toFixed(1);
  const density = `${t("Characters per inch:")} ${cpi}`;
  return <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
    {glyphWarning}
    {/* Always mm: TTB's character-height minimums are written in millimetres (#626). */}
    <ScrubField id={`${layer.id}-min-character-height`} label={t("Minimum height")} unit="mm"
        unitTitle={t("Character height is always millimetres")}
        value={Math.floor((range.min + 1e-9) * 100) / 100}
        min={0.01} max={Math.max(0.01, Math.floor(range.min / layer.size * 300 * 100) / 100)}
        step={0.01} dragStep={0.01}
        onChange={(mm) => onChange(loaded.sizeForMinimum(layer.size, range.min, mm))} />
    <div className="flex gap-2 text-[11px] text-muted-foreground tabular-nums">
      <span title={tallest}>
        <span className="sr-only">{tallest}</span>
        <span aria-hidden="true">{t("Max {{height}} mm", { height: max })}</span>
      </span>
      <span title={density}>
        <span className="sr-only">{density}</span>
        <span aria-hidden="true">{t("{{density}} cpi", { density: cpi })}</span>
      </span>
    </div>
  </div>;
}, ignoringPlacement);
