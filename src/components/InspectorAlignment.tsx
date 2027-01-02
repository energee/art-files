import { useId, useState } from "react";
import { AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal, AlignStartVertical, AlignCenterVertical, AlignEndVertical } from "lucide-react";
import { useTranslation } from "@/i18n";
import type { AlignmentTarget, SelectionAlignment } from "@/model/selectionAlignment";
import { Button } from "./ui/button";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

export type InspectorAlignmentProps = {
  count: number;
  available: boolean;
  onAlign: (alignment: SelectionAlignment, target: AlignmentTarget) => void;
};

/** Explicit alignment actions, separate from typing a shared X/Y value. */
export function InspectorAlignment({ count, available, onAlign }: InspectorAlignmentProps) {
  const { t } = useTranslation();
  const hint = useId();
  const [target, setTarget] = useState<AlignmentTarget>("selection");
  const effectiveTarget = count > 1 ? target : "label";
  const actions = [
    { value: "left", label: t("Align left"), icon: AlignStartVertical },
    { value: "center", label: t("Center horizontally"), icon: AlignCenterVertical },
    { value: "right", label: t("Align right"), icon: AlignEndVertical },
    { value: "top", label: t("Align top"), icon: AlignStartHorizontal },
    { value: "middle", label: t("Center vertically"), icon: AlignCenterHorizontal },
    { value: "bottom", label: t("Align bottom"), icon: AlignEndHorizontal },
  ] as const;
  return (
    <section className="mt-2 flex min-w-0 flex-col gap-2 border-t pt-2" aria-label={t("Align layers")} data-slot="inspector-alignment">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium">{t("Align layers")}</h3>
        <ToggleGroup variant="outline" size="sm" className="max-w-full flex-wrap" value={[effectiveTarget]} aria-label={t("Align to")}
          onValueChange={(values) => {
            const value = values[0];
            if (value === "selection" || value === "label") setTarget(value);
          }} onKeyDown={(event) => {
            if (event.key.startsWith("Arrow") || event.key === "Home" || event.key === "End") event.stopPropagation();
          }}>
          {count > 1 && <ToggleGroupItem value="selection">{t("Selection bounds")}</ToggleGroupItem>}
          <ToggleGroupItem value="label">{t("Label edges")}</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div role="toolbar" aria-label={t("Align layers")} aria-describedby={hint}
        className="grid grid-cols-3 gap-1" onKeyDown={(event) => {
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          if (index < 0) return;
          let next: number;
          switch (event.key) {
            case "ArrowLeft": next = (index + buttons.length - 1) % buttons.length; break;
            case "ArrowRight": next = (index + 1) % buttons.length; break;
            case "ArrowUp": case "ArrowDown": next = (index + 3) % buttons.length; break;
            case "Home": next = 0; break;
            case "End": next = buttons.length - 1; break;
            default: return;
          }
          event.preventDefault();
          event.stopPropagation();
          buttons[next].focus();
        }}>
        {actions.map(({ value, label, icon: Icon }) => (
          <Button key={value} variant="outline" size="sm" disabled={!available}
            title={label} aria-label={label} onClick={() => onAlign(value, effectiveTarget)}>
            <Icon aria-hidden="true" />
            <span className="sr-only">{label}</span>
          </Button>
        ))}
      </div>
      <p id={hint} className="text-xs text-muted-foreground">
        {t("Aligns unlocked layers individually. Anchors stay attached; bound layers keep following their targets.")}
      </p>
    </section>
  );
}
