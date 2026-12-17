// MetallicToggle.tsx — the shared metallic-plate toggle: the metal-horns
// icon (drawn in ./icons) on a shadcn Toggle with a "Metallic" tooltip. Used
// by the inspector's Ink group for both the fill and the stroke, so the two
// cannot drift in behavior or accessibility.
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useId } from "react";
import { useTranslation } from "@/i18n";
import { HandMetal } from "./icons";

export function MetallicToggle(props: {
  pressed: boolean;
  onPressedChange: (on: boolean) => void;
  /** Prefixes the accessible name, e.g. "Beer Name: metallic". */
  label?: string;
  className?: string;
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
            variant="format"
            size="sm"
            pressed={props.pressed && !off}
            onPressedChange={off ? () => {} : props.onPressedChange}
            disabled={props.disabled}
            aria-disabled={off || undefined}
            aria-describedby={off ? reasonId : undefined}
            aria-label={props.label ? t("{{label}}: metallic", { label: props.label }) : t("Metallic")}
            className={cn(
              "size-5 min-w-0 shrink-0 rounded-sm p-0",
              !props.pressed && "opacity-40 hover:opacity-100",
              off && "cursor-not-allowed hover:bg-transparent hover:opacity-40",
              props.className,
            )}
          >
            <HandMetal className="size-3.5" />
          </Toggle>
        }
      />
      <TooltipContent aria-hidden={off || undefined}>{props.unavailable ?? t("Metallic")}</TooltipContent>
      {off && <span id={reasonId} className="sr-only">{props.unavailable}</span>}
    </Tooltip>
  );
}
