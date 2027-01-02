import { useEffect, useMemo, useState } from "react";
import type { TextLayer } from "@/model/layers";
import { bindingOf } from "@/model/layers";
import type { FontFamilyId } from "@/fontCatalog";
import type { BaselineMeasure, TypographyMeasure } from "@/typography";
import { errMsg } from "@/lib/utils";
import { roundToStep } from "@/numeric";
import { useTranslation } from "@/i18n";
import { Button } from "./ui/button";
import { ScrubField } from "./ScrubField";
import { DimensionField, FieldPair, PT, type Ctx } from "./LayerInspectorControls";

/** Single-layer diagnostics and explicit repairs. Nothing is auto-fitted, and
 *  every edit goes through the inspector's normal undoable minimal patch. */
export function TextLayoutControls({ layer, fontFamily, family, set, badge, unit }: Ctx & {
  layer: TextLayer; fontFamily?: string; family: FontFamilyId;
}) {
  const { t } = useTranslation();
  const requested = layer.fontFamily ?? fontFamily;
  const [loaded, setLoaded] = useState<{
    measure: TypographyMeasure; baseline: BaselineMeasure;
  } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void import("@/typography").then(async (module) => ({
      measure: await module.loadTypographyMeasure(family), baseline: module.firstBaseline,
    })).then((value) => { if (live) setLoaded(value); })
      .catch((reason) => { if (live) setError(errMsg(reason)); });
    return () => { live = false; };
  }, [family]);
  const measured = useMemo(() => {
    if (!loaded) return null;
    try { return { layout: loaded.measure(layer), error: "" }; }
    catch (reason) { return { layout: null, error: errMsg(reason) }; }
  }, [loaded, layer]);
  const layout = measured?.layout;
  const message = error || measured?.error;
  const baseline = layout && loaded?.baseline(layer, layout);
  const width = layout && Math.ceil((layout.widestLine - 1e-9) * 100) / 100;
  const leading = layout && Math.ceil((layout.minimumLeading - 1e-9) * 100) / 100;
  let baselineLabel = layer.rotation === 90 ? t("First baseline X") : t("First baseline Y");
  if (baseline?.guide) baselineLabel = t("Baseline offset");
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t pt-2" data-slot="text-layout-controls">
      {requested && requested !== family && <p role="alert" className="text-xs text-warning-text">
        {t("Font {{font}} is unavailable. Poppins is shown instead. Choose or import the intended font.", { font: requested })}
      </p>}
      <FieldPair>
        <ScrubField id={`${layer.id}-baseline-spacing`} label={t("Baseline spacing")} unit="pt"
          value={(layer.leading ?? 1.2) * layer.size} min={0.5 * layer.size} max={4 * layer.size} {...PT}
          badge={badge(["leading"], t("Leading"))}
          onChange={(spacing) => set({ leading: spacing / layer.size })} />
        {baseline ? <DimensionField id={`${layer.id}-first-baseline`} label={baselineLabel} unit={unit}
          value={baseline.value} min={-2000} max={2000} {...PT}
          badge={badge([baseline.axis], baselineLabel)}
          onChange={(value) => set({ [baseline.axis]: roundToStep(value - baseline.offset, PT.step) })} />
          : bindingOf(layer) ? <span className="text-xs text-muted-foreground">{t("Bound text follows its target. Adjust its gap to move the baseline.")}</span> : null}
      </FieldPair>
      <p className="text-xs text-muted-foreground">{t("Positive letter spacing spreads letters; negative spacing tightens them.")}</p>
      {message && <p role="status" className="text-xs text-warning-text">{t("Text layout unavailable: {{message}}", { message })}</p>}
      {layout && <>
        <p role="status" className="text-xs text-muted-foreground">
          {t("Printed lines: {{count}}. Baseline spacing: {{spacing}} pt.", { count: layout.lineCount, spacing: layout.baselineStep.toFixed(2) })}
        </p>
        {layout.overflow > 0.005 && <div className="flex flex-col items-start gap-1">
          <p role="alert" className="text-xs text-warning-text">
            {t("Text exceeds wrap width by {{overflow}} pt. It is not clipped. Widen the box, reduce type size or split the long word.", { overflow: layout.overflow.toFixed(2) })}
          </p>
          {width && width <= 2000 ? <Button variant="outline" size="xs" onClick={() => set({ width })}>
            {t("Widen to fit text")}
          </Button> : null}
        </div>}
        {!!leading && leading > (layer.leading ?? 1.2) && <div className="flex flex-col items-start gap-1">
          <p role="alert" className="text-xs text-warning-text">{t("Printed lines may overlap. Increase line spacing or reduce heading scale.")}</p>
          {leading <= 4 && <Button variant="outline" size="xs" onClick={() => set({ leading })}>{t("Separate lines")}</Button>}
        </div>}
        {layout.substitutions.map(({ requested: weight, actual, name }) => <p key={weight} role="alert" className="text-xs text-warning-text">
          {t("Weight {{requested}} is unavailable. Using {{face}} ({{actual}}). Import the intended font faces to replace it.", { requested: weight, face: name ?? actual, actual })}
        </p>)}
      </>}
    </div>
  );
}
