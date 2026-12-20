// Shared metallic-plate toggle for the inspector's fill and stroke controls.
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useId } from "react";
import { useTranslation } from "@/i18n";
import { PlateStack } from "./icons";

export function MetallicToggle(props: {
  pressed: boolean;
  onPressedChange: (on: boolean) => void;
  /** Prefixes the accessible name, e.g. "Beer Name: metallic". */
  label?: string;
  /** The inspector disables the fill's toggle while Fill is "No ink" —
   *  nothing to plate. */
  disabled?: boolean;
  /** Why metallic can't apply here. The toggle stays visible and focusable,
   *  greyed out and inert, with this as its tooltip and description. */
  unavailable?: string;
}) {
  const { t } = useTranslation();
  const reasonId = useId();
  const off = props.unavailable !== undefined;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Toggle
            size="icon"
            pressed={props.pressed && !off}
            onPressedChange={off ? () => {} : props.onPressedChange}
            disabled={props.disabled}
            aria-disabled={off || undefined}
            aria-describedby={off ? reasonId : undefined}
            aria-label={props.label ? t("{{label}}: metallic", { label: props.label }) : t("Metallic")}
            className={cn(
              "shrink-0 aria-pressed:bg-transparent aria-pressed:hover:bg-muted",
              !props.pressed && "opacity-50",
              off && "cursor-not-allowed opacity-40 hover:bg-transparent",
            )}
          >
            <PlateStack className="size-[18px]" />
          </Toggle>
        }
      />
      <TooltipContent aria-hidden={off || undefined}>{props.unavailable ?? t("Metallic")}</TooltipContent>
      {off && <span id={reasonId} className="sr-only">{props.unavailable}</span>}
    </Tooltip>
  );
}
