// InspectorInk.tsx — a layer's fill, stroke and plate controls: two swatches
// on the desktop toolbar, full Color and Stroke rows in the phone sheet.
import { memo, useState } from "react";
import { useTranslation } from "@/i18n";
import { DEFAULT_STROKE_PX, PX, toCmykFill } from "@/layout";
import type { Layer } from "@/model/layers";
import type { DeepPartial } from "@/model/merge";
import { roundToStep } from "@/numeric";
import { strokeLayerOf } from "@/strokes";
import type { Style } from "@/types";
import { Switch } from "@/components/ui/switch";
import { ColorField } from "./ColorField";
import {
  DimensionField, Field, Heading, SwitchRow, displayValue, ignoringContentAndPlacement, type Ctx,
} from "./LayerInspectorControls";
import { MetallicToggle } from "./MetallicToggle";
import { BadgeSlot } from "./ScrubField";
import { QuickField } from "./InspectorQuickTools";

const MAX_STROKE_PX = 60;
const STROKE_STEP_PT = 0.0001;

/** Desktop ink lives in the toolbar's two swatches. Phone sheets keep their
 * full rows; both surfaces share the same defaults, patches and reset marks. */
export const InspectorInk = memo(function InspectorInk(props: Ctx & { layer: Layer; rasterArt?: boolean }) {
  const { layer, set, setFormat, badge } = props;
  const { t } = useTranslation();
  const { style } = layer;
  const id = layer.id;
  const setStyle = (patch: DeepPartial<Style>) => set({ style: patch });
  const strokeOn = !!style.stroke && style.stroke !== "none";
  const isCode = layer.kind === "barcode" || layer.kind === "qr";
  const fillMetallic = (
    <MetallicToggle
      pressed={style.layer === "metallic"}
      disabled={style.fill === "none"}
      unavailable={props.rasterArt ? t("Raster art always prints on white ink. Use an SVG for metallic.") : undefined}
      onPressedChange={(on) => setStyle({ layer: on ? "metallic" : "white" })}
      className="size-6 border border-input"
    />
  );
  const fillPlateBadge = !props.rasterArt && badge(["style.layer"], t("Plate"));
  // The format a stroke turns on in: the one it was turned off in, or the
  // one its picker's format menu was switched to while off.
  const [strokeFormat, setStrokeFormat] = useState(style.stroke?.startsWith("cmyk") ? "cmyk" : "hex");
  const strokeSwitch = (
    <Switch aria-label={t("Outer stroke")} checked={strokeOn}
      onCheckedChange={(on) => {
        if (on !== true) {
          setStrokeFormat(style.stroke?.startsWith("cmyk") ? "cmyk" : "hex");
          setStyle({ stroke: "none" });
          return;
        }
        const ink = isCode ? "#FFFFFF" : "#000000";
        setStyle({ stroke: strokeFormat === "cmyk" ? toCmykFill(ink) : ink });
      }} />
  );
  const strokeMetallic = strokeOn && (
    <MetallicToggle label={t("Stroke")} pressed={strokeLayerOf(style) === "metallic"}
      onPressedChange={(on) => setStyle({ strokeLayer: on ? "metallic" : "white" })}
      className="size-6 border border-input" />
  );
  // Stored pixels are always at 600 DPI, independent of export settings.
  const strokePx = style.strokeWidth ?? DEFAULT_STROKE_PX;
  const strokePt = strokePx * PX;
  const strokeWidth = strokeOn && (
    <DimensionField badge={badge(["style.strokeWidth"], t("Stroke Width"))}
      id={`${id}-stroke-width`} label={t("Width")} unit={props.unit}
      value={strokePt} min={PX} max={MAX_STROKE_PX * PX}
      step={STROKE_STEP_PT} dragStep={PX}
      onChange={(points) => setStyle({ strokeWidth: roundToStep(points / PX, 0.01) })} />
  );
  const solidBackground = strokeOn && layer.kind === "barcode" && (
    <SwitchRow label={t("Solid background")} checked={!!layer.solidBackground}
      badge={badge(["solidBackground"], t("Solid background"))}
      onChange={(solidBackground) => set({ solidBackground })} />
  );

  if (props.floating) {
    const quickLabel = (control: string) => t("Quick {{control}}", { control });
    return (
      <div className="flex h-[30px] shrink-0 items-center gap-2 border-l px-2 touch:h-auto">
        {/* Each swatch's mixed mark hangs above it, like the toolbar's other
            controls; its resets stay inside the picker. */}
        <div className="flex items-center gap-1">
          <QuickField badge={props.mixed?.(["style.fill"], t("Fill"))}>
            <ColorField id={`quick-${id}-fill`} label={t("Fill")} value={style.fill}
              triggerLabel={quickLabel(t("{{label}} color", { label: t("Fill") }))}
              allowNone={!isCode} compact="fill" onChange={(fill) => setStyle({ fill })}
              onFormat={setFormat && ((mode) => setFormat("fill", mode))}
              badge={badge(["style.fill"], t("Fill"))}
              pickerControls={<Field label={t("Plate")} badge={fillPlateBadge}>{fillMetallic}</Field>} />
          </QuickField>
          <QuickField badge={props.mixed?.(["style.stroke"], t("Stroke Color"))}>
            <ColorField id={`quick-${id}-stroke-color`} label={t("Stroke")} value={style.stroke ?? "none"}
              triggerLabel={quickLabel(t("{{label}} color", { label: t("Stroke") }))}
              allowNone={false} onChange={(stroke) => setStyle({ stroke })}
              onFormat={!strokeOn ? setStrokeFormat : setFormat && ((mode) => setFormat("stroke", mode))}
              compact={{
                weight: Math.min(strokePx / MAX_STROKE_PX, 1),
                description: strokeOn
                  ? `${displayValue(strokePt, props.unit, STROKE_STEP_PT)} ${props.unit}`
                  : t('No ink ("none")'),
              }}
              badge={badge(["style.stroke"], t("Stroke Color"))}
              pickerControls={
                <div className="flex flex-col gap-2">
                  <Field label={t("Stroke")}>{strokeSwitch}</Field>
                  {strokeOn && <>
                    {strokeWidth}
                    <Field label={t("Stroke Plate")} badge={badge(["style.strokeLayer"], t("Stroke Plate"))}>
                      {strokeMetallic}
                    </Field>
                    {solidBackground}
                  </>}
                </div>
              } />
          </QuickField>
        </div>
        <QuickField badge={!props.rasterArt && props.mixed?.(["style.layer"], t("Plate"))}>{fillMetallic}</QuickField>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Heading>{t("Color")}</Heading>
        <div className="group/reset flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <ColorField id={`${id}-fill`} label={t("Fill")} value={style.fill} allowNone={!isCode}
              onChange={(fill) => setStyle({ fill })} onFormat={setFormat && ((mode) => setFormat("fill", mode))} />
          </div>
          {badge(["style.fill"], t("Fill"))}
          {fillMetallic}{fillPlateBadge}
        </div>
      </div>
      <div className="space-y-1">
        <Heading control={
          <span className="flex items-center gap-1.5 touch:gap-3">
            <BadgeSlot badge={!strokeOn && badge(["style.stroke"], t("Stroke"))} />
            {strokeSwitch}
          </span>
        }>{t("Stroke")}</Heading>
        {strokeOn && <>
          <div className="group/reset flex items-center gap-1.5">
            <div className="min-w-0 flex-1">
              <ColorField id={`${id}-stroke-color`} label={t("Stroke")} value={style.stroke!} allowNone={false}
                onChange={(stroke) => setStyle({ stroke })} onFormat={setFormat && ((mode) => setFormat("stroke", mode))} />
            </div>
            {badge(["style.stroke"], t("Stroke Color"))}
            {strokeMetallic}{badge(["style.strokeLayer"], t("Stroke Plate"))}
          </div>
          {strokeWidth}{solidBackground}
        </>}
      </div>
    </div>
  );
}, ignoringContentAndPlacement);
