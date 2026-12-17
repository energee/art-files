// ColorField.tsx — Fill editor: a swatch Button opening a react-colorful
// picker in a popover, a text Input taking a hex or a typed
// "cmyk(c,m,y,k)" (written exactly to the PDF), and an optional "no ink"
// checkerboard toggle. All controls are shadcn; the picker is react-colorful
// (no shadcn color-picker primitive exists). The popover also offers a
// screen eyedropper where the browser supports the native EyeDropper API.
import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { HexColorPicker } from "react-colorful";
import { Pipette } from "lucide-react";
import type { Fill } from "@/types";
import { cn } from "@/lib/utils";
import { cssFill, GOLD, normalizeFill } from "@/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { addColor, setSwatches, useSwatches } from "@/settings";
import { useTranslation } from "@/i18n";

/** "No ink" checkerboard chip background. */
const CHECKER =
  "repeating-conic-gradient(#3a3d43 0% 25%, #1a1c1f 0% 50%) 0 0 / 8px 8px";

// Override react-colorful's fixed 200px square. Let the palette shrink before
// the panel needs to scroll, without shrinking the hue strip or other controls.
const TOOLBAR_PICKER = { width: "100%", height: 164, minHeight: 104, marginTop: 8 };

// ponytail: EyeDropper is Chromium-only and still absent from lib.dom, so it
// gets a local type instead of a global Window augmentation. Read once here:
// narrowing a const survives into the click handler, a window property doesn't.
const EyeDropper = (window as { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } })
  .EyeDropper;

export function ColorField(props: {
  value: Fill;
  onChange: (v: Fill) => void;
  /** Accessible context supplied by the inspector caller. */
  label: string;
  allowNone?: boolean;
  id?: string;
  /** A toolbar swatch; its text and no-ink control move into the same picker. */
  compact?: "fill" | { weight: number; description: string };
  triggerLabel?: string;
  /** Color reset/mixed marks stay beside the text inside a compact picker. */
  badge?: ReactNode;
  /** Related ink controls share this popover, never a second nested picker. */
  pickerControls?: ReactNode;
}) {
  const none = props.value === "none";
  const { t } = useTranslation();
  // Local text state so a half-typed hex doesn't clobber the config.
  const [text, setText] = useState<string | null>(null);
  // The picker and chips need a real "#rrggbb": white while the value reads
  // "none", the RGB approximation for CMYK (picking from it switches to hex).
  const hex = cssFill(props.value);
  // Commit a picked color and drop any half-typed hex sitting in the Input.
  const apply = (v: string) => { setText(null); props.onChange(v as Fill); };
  // Blur / Enter: apply a valid typed hex (the 3-digit form lands only here)
  // and drop the local text; an invalid entry stays up, flagged.
  const commitText = () => {
    const parsed = text === null ? undefined : normalizeFill(text);
    if (!parsed) return;
    if (parsed === props.value) setText(null);
    else apply(parsed);
  };
  // Saved swatches are this operator's, not the element's, so a color saved
  // here is offered by every other ColorField the moment it lands — all the
  // fields read one shared list (see settings.ts).
  const colors = useSwatches();
  // addColor owns the lowercase-canonicalization rule; "already saved" is just
  // "adding it changes nothing", so the two can't drift apart.
  // Save keeps the value as typed, so a saved CMYK swatch stays CMYK.
  const swatch = none ? "#ffffff" : props.value;
  const saved = addColor(colors, swatch) === colors;
  const stroke = typeof props.compact === "object" ? props.compact : undefined;
  const triggerLabel = props.triggerLabel ?? t("Pick {{label}} color", { label: props.label.toLowerCase() });
  const background = none ? CHECKER : hex;
  const noInk = props.allowNone !== false && (
    <Button
      type="button"
      variant="outline"
      size="icon"
      title={t('No ink ("none")')}
      aria-label={t("Use no {{label}} ink", { label: props.label.toLowerCase() })}
      aria-pressed={none}
      onClick={() => { setText(null); props.onChange(none ? GOLD : "none"); }}
      className={cn("size-6 rounded-sm", none && "ring-2 ring-ring")}
      style={{ background: CHECKER }}
    />
  );
  const colorInput = (
      <Input
        id={props.id}
        aria-label={t("{{label}} color", { label: props.label })}
        value={none ? "none" : (text ?? props.value)}
        disabled={none}
        data-draft={text !== null ? "" : undefined}
        // Apply complete hex or CMYK immediately; keep short hex as a draft.
        onChange={(e) => {
          setText(e.target.value);
          const parsed = normalizeFill(e.target.value);
          if (parsed && /([0-9a-f]{6}|\))\s*$/i.test(e.target.value)) props.onChange(parsed);
        }}
        aria-invalid={text !== null && !normalizeFill(text) || undefined}
        title={text !== null && !normalizeFill(text) ? t("Enter a hex color or cmyk(c,m,y,k).") : undefined}
        onKeyDown={(e) => { if (e.key === "Enter") commitText(); }}
        onBlur={commitText}
        className="h-6 w-24 px-2.5 font-mono text-xs touch:w-28"
      />
  );
  return (
    <div className={cn("flex items-center gap-1", props.compact && "shrink-0")}>
      {!props.compact && noInk}
      <Popover>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="icon"
              id={props.compact && props.id ? `${props.id}-trigger` : undefined}
              aria-label={triggerLabel}
              aria-description={stroke?.description}
              title={stroke ? `${triggerLabel} · ${stroke.description}` : triggerLabel}
              disabled={none && !props.compact}
              className={cn("size-6 rounded-sm", props.compact && "relative size-[21px] rounded-full ring-1 ring-foreground/30 touch:size-tap",
                stroke && !none && "border-0",
                stroke && none && "after:absolute after:h-px after:w-4/5 after:-rotate-45 after:bg-muted-foreground")}
              style={stroke || (none && !props.compact) ? undefined : { background }}
            >
              {stroke && !none && (
                // Both edges share the SVG origin, even at fractional stroke widths.
                <svg aria-hidden="true" className="absolute inset-0 size-full" viewBox="-10 -10 20 20">
                  <circle r="10" fill={hex} />
                  <circle r={9 - 5 * Math.sqrt(stroke.weight)} className="fill-popover stroke-foreground/30"
                    strokeWidth="1" vectorEffect="non-scaling-stroke" />
                </svg>
              )}
            </Button>
          }
        />
        {/* Leave room above and beside the palette for its 14px-radius handles. */}
        <PopoverContent align="start" aria-label={props.label}
          className={cn("w-auto p-2", props.compact && "max-h-[var(--available-height)] w-72 overflow-y-auto px-[16px] py-3")}>
          {props.compact && (
            <div className="group/reset flex items-center gap-2">
              {noInk}{colorInput}{props.badge}
            </div>
          )}
          {props.pickerControls}
          <HexColorPicker color={hex} onChange={apply} style={props.compact ? TOOLBAR_PICKER : undefined} />
          {/* Screen eyedropper: the OS takes over the cursor once opened, so
              the user can sample any pixel outside the popover. */}
          {EyeDropper && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn("w-full", !props.compact && "mt-2")}
              onClick={() =>
                // Esc / cancel rejects with AbortError; nothing to do.
                new EyeDropper().open().then((r) => apply(r.sRGBHex), () => {})
              }
            >
              <Pipette /> {t("Pick from screen")}
            </Button>
          )}
          {/* Saved swatches. Click applies, shift-click or Delete removes — a delete
              affordance per chip would double the row's height for something
              used once in a while. */}
          <div className={cn("flex flex-wrap items-center gap-1", !props.compact && "mt-2 max-w-[200px]")}>
            {colors.map((c, index) => (
              <button
                key={c}
                type="button"
                title={t("{{color}} (Delete or shift-click to remove)", { color: c })}
                aria-label={t("Saved color {{color}}", { color: c })}
                aria-keyshortcuts="Delete Backspace"
                className="size-5 rounded-sm border border-border"
                style={{ background: cssFill(c as Fill) }}
                onKeyDown={(e) => {
                  // A held key must not auto-repeat through the chips that slide into this slot.
                  if ((e.key !== "Delete" && e.key !== "Backspace") || e.repeat) return;
                  e.preventDefault(); e.stopPropagation();
                  // Flush first, then focus what now sits in this slot (the
                  // previous chip after the last one): the Save button next to
                  // the last chip is disabled until this hex stops being saved.
                  const row = e.currentTarget.parentElement!;
                  flushSync(() => setSwatches((cs) => cs.filter((x) => x !== c)));
                  const slot = index < colors.length - 1 ? index : Math.max(index - 1, 0);
                  (row.children[slot] as HTMLElement | undefined)?.focus();
                }}
                onClick={(e) =>
                  e.shiftKey
                    ? setSwatches((cs) => cs.filter((x) => x !== c))
                    : apply(c)
                }
              />
            ))}
            {/* Disabled once this exact hex is saved: a second save is a no-op,
                and a dead button says so up front. */}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-[11px]"
              disabled={saved}
              onClick={() => setSwatches((cs) => addColor(cs, swatch))}
            >
              {saved ? t("Saved") : t("Save")}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {!props.compact && colorInput}
    </div>
  );
}
