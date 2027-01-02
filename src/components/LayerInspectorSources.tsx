import { useLayoutEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { ListTree } from "lucide-react";
import type { LabelFile, Layer, Master } from "@/model/layers";
import { useTranslation } from "@/i18n";
import { FONT_FAMILIES, type BundledFontId } from "@/fontCatalog";
import { cn } from "@/lib/utils";
import { PX } from "@/layout";
import { guideValueTarget } from "@/model/guideAnchor";
import { guideRelationshipText, type LengthUnit } from "@/rulers";
import { displayValue } from "./LayerInspectorControls";
import { Button } from "@/components/ui/button";
import {
  Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger,
} from "@/components/ui/popover";
import { inspectorProperties, type InspectorResetSource } from "./inspectorProperties";

export interface InspectorDocument { master: Master; label: LabelFile }

const LENGTHS: Record<string, true> = {
  x: true, y: true, size: true, width: true, w: true, h: true, moduleW: true,
  "style.strokeWidth": true, "style.letterSpacing": true,
};
const SIDES = { top: "Top", bottom: "Bottom", left: "Left", right: "Right" } as const;

/** Show content and relationships, not serialized records or custom guide ids. */
function sourceValue(value: unknown, path: string, unit: LengthUnit, names: readonly { id: string; name: string }[], t: TFunction): string {
  if (value === undefined || value === null || value === "") return t("none");
  if (typeof value === "boolean") return t(value ? "On" : "Off");
  if (path === "guideX" || path === "guideY") {
    const target = guideValueTarget(path, value);
    return target ? guideRelationshipText(target, unit, t) : t("none");
  }
  if (typeof value === "number") {
    const points = path === "style.strokeWidth" ? value * PX : value;
    return LENGTHS[path] ? `${displayValue(points, unit, 0.0001)} ${unit}` : String(value);
  }
  if (path === "fontFamily" && typeof value === "string" && Object.hasOwn(FONT_FAMILIES, value)) {
    return FONT_FAMILIES[value as BundledFontId].label;
  }
  if (Array.isArray(value)) {
    return value.map((entry: unknown) => {
      if (!entry || typeof entry !== "object") return String(entry);
      const item = entry as { text?: string; title?: string; value?: string };
      return item.text ?? item.title ?? item.value ?? JSON.stringify(entry);
    }).join("\n") || t("none");
  }
  if (typeof value === "object") {
    const binding = value as { to?: string; below?: string; side?: keyof typeof SIDES; gap?: number };
    const id = binding.to ?? binding.below;
    if (id) {
      const name = names.find((entry) => entry.id === id)?.name ?? id;
      const side = t(SIDES[binding.side ?? "bottom"]);
      return `${t("Bound to")}: ${name} (${side}), ${t("Gap")}: ${displayValue(binding.gap ?? 0, unit, 0.0001)} ${unit}`;
    }
    return JSON.stringify(value);
  }
  return String(value);
}

/** A quiet, keyboard-accessible entry point in Layer properties. All source
 * walking and list rendering are deferred until the disclosure is opened. */
export function LayerInspectorSources(props: {
  document: InspectorDocument;
  layer: Layer;
  unit: LengthUnit;
  layerNames: readonly { id: string; name: string }[];
  onReset: (path: string, source: InspectorResetSource, variantId?: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const properties = open ? inspectorProperties(props.document.master, props.document.label, props.layer) : [];
  const changed = properties.filter((property) => property.sources.some((source) => source.kind !== "master"));
  const inherited = properties.filter((property) => property.sources.every((source) => source.kind === "master"));
  const resetFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!resetFocus.current) return;
    // The last override moves into the inherited disclosure after its reset.
    const heading = document.getElementById(resetFocus.current)
      ?? document.getElementById(`${props.layer.id}-sources-title`);
    const disclosure = heading?.closest("details");
    if (disclosure) disclosure.open = true;
    heading?.focus();
    resetFocus.current = null;
  }, [props.document, props.layer.id]);
  const renderProperty = (property: (typeof properties)[number]) => {
    const label = t(property.label);
    const headingId = `${props.layer.id}-source-${property.path}`;
    return (
      <div key={property.path} className="flex flex-col gap-1">
        <dt id={headingId} tabIndex={-1}
          className="rounded text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{label}</dt>
        <dd className="flex flex-col gap-1">
          {property.sources.map((source, index) => {
            const kind = source.kind;
            let name: string;
            switch (kind) {
              case "master": name = t("Base master"); break;
              case "variant": name = t("Variant: {{name}}", { name: source.name }); break;
              case "value": name = t("Label content"); break;
              case "label": name = source.local ? t("Label-local layer") : t("Label override"); break;
            }
            const current = index === property.sources.length - 1;
            return (
              <div key={`${source.kind}:${source.variantId ?? ""}`} className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col text-xs wrap-anywhere">
                  <span className="text-muted-foreground">
                    {current ? t("{{source}} (current)", { source: name }) : name}
                  </span>
                  <span className={cn("whitespace-pre-wrap tabular-nums", current ? "font-medium" : "text-muted-foreground")}>
                    {sourceValue(source.value, property.path, props.unit, props.layerNames, t)}
                  </span>
                </div>
                {source.resettable && kind !== "master" && (
                  <Button variant="outline" size="xs" className="shrink-0"
                    aria-label={t("Reset {{property}} from {{source}}", { property: label, source: name })}
                    onClick={() => {
                      // The reset control disappears. Keep focus on its property.
                      document.getElementById(headingId)?.focus();
                      resetFocus.current = headingId;
                      props.onReset(property.path, kind, source.variantId);
                    }}>
                    {kind === "variant" ? t("Reset in master") : t("Reset on label")}
                  </Button>
                )}
              </div>
            );
          })}
        </dd>
      </div>
    );
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        <ListTree data-icon="inline-start" aria-hidden="true" />
        {t("Property sources")}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(360px,calc(100vw-24px))]">
        <PopoverHeader>
          <PopoverTitle id={`${props.layer.id}-sources-title`} tabIndex={-1}>
            {t("Sources for {{name}}", { name: props.layer.name })}
          </PopoverTitle>
          <PopoverDescription>
            {t("The last source wins. Reset changes only this property on this layer. Variant resets change the shared master.")}
          </PopoverDescription>
        </PopoverHeader>
        <div className="max-h-[min(55dvh,420px)] overflow-y-auto overscroll-contain">
          {changed.length > 0 && <dl className="flex flex-col gap-3">{changed.map(renderProperty)}</dl>}
          {inherited.length > 0 && <details open={changed.length === 0} className="mt-3">
            <summary className="cursor-pointer rounded text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {t("Inherited properties ({{count}})", { count: inherited.length })}
            </summary>
            <dl className="mt-3 flex flex-col gap-3">{inherited.map(renderProperty)}</dl>
          </details>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
