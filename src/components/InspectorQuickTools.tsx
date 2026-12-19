// InspectorQuickTools.tsx — the floating inspector toolbar's per-kind quick
// controls (font, size, align, fit, QR size and style, barcode module width),
// and QuickField, which hangs a control's reset and mixed marks above it.
import { memo, type ReactNode } from "react";
import { Separator } from "@base-ui/react/separator";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "@/i18n";
import type { Layer, TextLayer } from "@/model/layers";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { InspectorFontPicker } from "./LayerInspectorSections";
import {
  DimensionField, PT, ignoringContentAndPlacement, useInspectorOptions, type Ctx,
} from "./LayerInspectorControls";
import { ScrubField } from "./ScrubField";

/** Keep the toolbar stationary when an override appears. The padding bridges
 * the hover target to its reset; keyboard and touch need no pointer hover. */
export function QuickField({ children, badge }: { children: ReactNode; badge?: ReactNode }) {
  return (
    <div className="group/reset relative flex min-w-0 items-center">
      {children}
      {badge && (
        <div className="pointer-events-none absolute bottom-full left-1/2 flex -translate-x-1/2 pb-1 opacity-0 not-has-[button]:hidden group-hover/reset:pointer-events-auto group-hover/reset:opacity-100 group-focus-within/reset:pointer-events-auto group-focus-within/reset:opacity-100 has-[[data-mixed]]:pointer-events-auto has-[[data-mixed]]:opacity-100 touch:pointer-events-auto touch:static touch:translate-x-0 touch:pb-0 touch:opacity-100">
          <div className="flex items-center gap-1 rounded-md border bg-popover p-0.5 shadow-sm touch:border-0 touch:shadow-none [&_button]:opacity-100">
            {badge}
          </div>
        </div>
      )}
    </div>
  );
}

function QuickChoices<T extends string>(props: {
  label: string; value: T; badge: ReactNode;
  items: readonly { value: T; label: string; icon?: LucideIcon }[];
  onChange: (value: T) => void;
}) {
  return (
    <QuickField badge={props.badge}>
      <ToggleGroup aria-label={props.label} variant="format" size={props.items[0].icon ? "icon" : "sm"}
        spacing={1} value={[props.value]} onValueChange={([value]) => {
          const option = props.items.find((item) => item.value === value);
          if (option) props.onChange(option.value);
        }}>
        {props.items.map(({ value, label, icon: Icon }) => (
          <ToggleGroupItem key={value} value={value} aria-label={label} title={label}>
            {Icon ? <Icon aria-hidden="true" /> : label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </QuickField>
  );
}

/** Selection and typing share the same font list, size and scrub gesture. */
export function QuickTypeFields(props: {
  layer: TextLayer; set: Ctx["set"]; fontFamily?: string; badge?: Ctx["badge"];
  inlineEditor?: boolean; onPickerClose?: () => void;
}) {
  const { t } = useTranslation();
  const { layer, set, badge } = props;
  const id = `${props.inlineEditor ? "inline" : "quick"}-${layer.id}-size`;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <QuickField badge={badge?.(["fontFamily"], t("Font"))}>
        <InspectorFontPicker layer={layer} set={set} fontFamily={props.fontFamily} quick
          inlineEditor={props.inlineEditor} onPickerClose={props.onPickerClose} />
      </QuickField>
      <Separator orientation="vertical" className="h-5 w-px shrink-0 bg-border" />
      <QuickField badge={badge?.(["size"], t("Size"))}>
        <ScrubField id={id} label={t("Quick {{control}}", { control: t("Size") })} unit="pt"
          unitTitle={t("Type size is always points")} value={layer.size}
          min={1} max={300} {...PT} inline onChange={(size) => set({ size })} />
      </QuickField>
    </div>
  );
}

export const InspectorQuickTools = memo(function InspectorQuickTools(props: Ctx & {
  layer: Layer; fontFamily?: string;
}) {
  const { layer, set, badge } = props;
  const { t } = useTranslation();
  const { aligns, fits, qrStyles } = useInspectorOptions();
  const quickLabel = (control: string) => t("Quick {{control}}", { control });
  const id = `quick-${layer.id}`;
  switch (layer.kind) {
    case "text": return (
      <>
        <QuickTypeFields layer={layer} set={set} fontFamily={props.fontFamily} badge={badge} />
        <QuickChoices label={quickLabel(t("Align"))} value={layer.align} badge={badge(["align"], t("Align"))}
          items={aligns} onChange={(align) => set({ align })} />
      </>
    );
    case "image": return layer.role === "printMask" ? (
      <QuickField badge={badge(["w"], t("Width"))}>
        <DimensionField id={`${id}-w`} label={quickLabel(t("Width"))} unit={props.unit}
          value={layer.w} min={1} max={2000} {...PT} inline onChange={(w) => set({ w })} />
      </QuickField>
    ) : (
      <QuickChoices label={quickLabel(t("Fit"))} value={layer.fit ?? "contain"} badge={badge(["fit"], t("Fit"))}
        items={fits} onChange={(fit) => set({ fit })} />
    );
    case "qr": return (
      <>
        <QuickField badge={badge(["size"], t("Size"))}>
          <DimensionField id={`${id}-size`} label={quickLabel(t("Size"))} unit={props.unit}
            value={layer.size} min={1} max={300} {...PT} inline onChange={(size) => set({ size })} />
        </QuickField>
        <QuickChoices label={quickLabel(t("QR style"))} value={layer.qrStyle} badge={badge(["qrStyle"], t("QR style"))}
          items={qrStyles} onChange={(qrStyle) => set({ qrStyle })} />
      </>
    );
    case "barcode": return (
      <QuickField badge={badge(["moduleW"], t("Module width"))}>
        <DimensionField id={`${id}-modulew`} label={quickLabel(t("Module width"))} unit={props.unit}
          value={layer.moduleW} min={0.01} max={10} step={0.01} dragStep={0.05} inline
          onChange={(moduleW) => set({ moduleW })} />
      </QuickField>
    );
  }
}, ignoringContentAndPlacement);
