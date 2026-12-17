// ColorField.tsx — Fill editor: a swatch Button opening a react-colorful
// picker in a popover, HEX / CMYK inputs (CMYK writes exactly to the PDF),
// and an optional "no ink" checkerboard toggle.
// All controls are shadcn; the picker is react-colorful
// (no shadcn color-picker primitive exists). The popover also offers a
// screen eyedropper where the browser supports the native EyeDropper API.
import { useRef, useState, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { HexColorPicker } from "react-colorful";
import { Check, Pipette, Plus } from "lucide-react";
import type { Fill } from "@/types";
import { cn } from "@/lib/utils";
import { cssFill, formatInk, GOLD, normalizeFill, parseFill, rgbToCmyk, toCmykFill } from "@/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { addColor, setSwatches, useSwatches } from "@/settings";
import { useTranslation } from "@/i18n";
import { PickerGamut } from "./PickerGamut";

/** "No ink" checkerboard chip background. */
const CHECKER =
  "repeating-conic-gradient(#3a3d43 0% 25%, #1a1c1f 0% 50%) 0 0 / 8px 8px";

// ponytail: EyeDropper is Chromium-only and still absent from lib.dom, so it
// gets a local type instead of a global Window augmentation. Read once here:
// narrowing a const survives into the click handler, a window property doesn't.
const EyeDropper = (window as { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } })
  .EyeDropper;

export type ColorMode = "hex" | "cmyk";
type Cmyk = [number, number, number, number];

function cmykFill(channels: Cmyk): Fill {
  return `cmyk(${channels.map(formatInk).join(",")})`;
}

/** A typed percentage as a number, or undefined. inputMode="decimal" gives
 *  comma locales a "," key, so a decimal comma reads as a point. */
function percentage(text: string): number | undefined {
  const point = text.replace(",", ".");
  return /^(?:\d+\.?\d*|\.\d+)$/.test(point) && Number(point) <= 100 ? Number(point) : undefined;
}

/** Editing one ink preserves every other ink's exact percentage. */
function CmykChannel(props: {
  value: Fill;
  channels: Cmyk;
  index: number;
  label: string;
  id?: string;
  disabled: boolean;
  onChange: (value: Fill) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<{ fill: Fill; text: string } | null>(null);
  // A draft belongs to the value it was typed over; once that changes it is
  // dropped, so an invalid entry can't return with the colour.
  if (draft && draft.fill !== props.value) setDraft(null);
  const text = draft?.fill === props.value ? draft.text : null;
  const valid = text === null || percentage(text) !== undefined;
  const finish = () => { if (valid) setDraft(null); };
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      <span aria-hidden="true">{["C", "M", "Y", "K"][props.index]} %</span>
      <Input
        id={props.id}
        aria-label={props.label}
        inputMode="decimal"
        value={text ?? formatInk(props.channels[props.index])}
        disabled={props.disabled}
        aria-invalid={!valid || undefined}
        title={!valid ? t("Enter a percentage from 0 to 100.") : undefined}
        onChange={(e) => {
          const text = e.target.value;
          let fill = props.value;
          const value = percentage(text);
          if (value !== undefined) {
            const channels: Cmyk = [...props.channels];
            channels[props.index] = value;
            fill = cmykFill(channels);
            props.onChange(fill);
          }
          setDraft({ fill, text });
        }}
        onPaste={(e) => {
          // A pasted "100" is a percentage, not shorthand for #110000.
          const pasted = e.clipboardData.getData("text").trim();
          if (!/^(#|cmyk\()/i.test(pasted)) return;
          const parsed = normalizeFill(pasted);
          if (!parsed) return;
          e.preventDefault();
          setDraft(null);
          props.onChange(toCmykFill(parsed));
        }}
        onBlur={finish}
        onKeyDown={(e) => { if (e.key === "Enter") finish(); }}
        className="h-6 px-1.5 font-mono text-xs"
      />
    </label>
  );
}

function CmykInputs(props: {
  value: Fill;
  label: string;
  id?: string;
  onChange: (value: Fill) => void;
  ref?: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation();
  const parsed = parseFill(props.value);
  const channels = parsed.cmyk ?? rgbToCmyk(parsed.rgb);
  const labels = [
    t("{{label}} cyan (%)", { label: props.label }),
    t("{{label}} magenta (%)", { label: props.label }),
    t("{{label}} yellow (%)", { label: props.label }),
    t("{{label}} black (%)", { label: props.label }),
  ];
  return (
    <div ref={props.ref} className="grid w-full min-w-0 grid-cols-4 gap-1">
      {labels.map((label, index) => (
        <CmykChannel key={index} value={props.value} channels={channels} index={index}
          label={label} id={props.id && (index === 0 ? props.id : `${props.id}-${index}`)}
          disabled={props.value === "none"} onChange={props.onChange} />
      ))}
    </div>
  );
}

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
  /** The HEX/CMYK format menu: given, a switch calls this instead of
   *  onChange, so a multi-selection converts each layer's own colour
   *  (model/multiEdit.ts formatPatch), and is told of a switch made while
   *  there is no ink. Absent, onChange gets this colour converted. */
  onFormat?: (mode: ColorMode) => void;
}) {
  const none = props.value === "none";
  const { t } = useTranslation();
  // Partial entries never clobber the config or outlive an external reset.
  const [draft, setDraft] = useState<{ fill: Fill; text: string } | null>(null);
  const text = draft?.fill === props.value ? draft.text : null;
  // The stored fill determines the editor, including external resets and swatches.
  // While no ink is active, remember the format to use when ink returns.
  const valueMode: ColorMode = props.value.startsWith("cmyk") ? "cmyk" : "hex";
  const [emptyMode, setEmptyMode] = useState<ColorMode>(valueMode);
  // Follow the last ink's format, however it was entered.
  if (!none && emptyMode !== valueMode) setEmptyMode(valueMode);
  const mode: ColorMode = none ? emptyMode : valueMode;
  const hex = cssFill(props.value);
  const cmykRef = useRef<HTMLDivElement>(null);
  const apply = (value: Fill) => { setDraft(null); props.onChange(value); };
  const applyPicked = (value: string) => {
    const fill = value as Fill;
    apply(mode === "cmyk" ? toCmykFill(fill) : fill);
  };
  // Blur / Enter: apply a valid typed hex (the 3-digit form lands only here)
  // and drop the local text; an invalid entry stays up, flagged.
  const commitText = () => {
    const parsed = text === null ? undefined : normalizeFill(text);
    if (!parsed) return;
    if (parsed === props.value) setDraft(null);
    else apply(parsed);
  };
  // Saved swatches are this operator's, not the element's, so a color saved
  // here is offered by every other ColorField the moment it lands — all the
  // fields read one shared list (see settings.ts).
  const colors = useSwatches();
  // addColor owns the lowercase-canonicalization rule; "already saved" is just
  // "adding it changes nothing", so the two can't drift apart.
  // Save keeps the value as typed, so a saved CMYK swatch stays CMYK.
  const saved = !none && addColor(colors, props.value) === colors;
  const SaveIcon = saved ? Check : Plus;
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
      onClick={() => {
        setEmptyMode(mode);
        if (!none) apply("none");
        else apply(mode === "cmyk" ? toCmykFill(GOLD) : GOLD);
      }}
      className={cn("size-6 rounded-sm", none && "ring-2 ring-ring")}
      style={{ background: CHECKER }}
    />
  );
  const colorInput = (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Select
        items={[{ value: "hex", label: "HEX" }, { value: "cmyk", label: "CMYK" }]}
        value={mode}
        onValueChange={(value) => {
          if (value !== "hex" && value !== "cmyk") return;
          setEmptyMode(value);
          setDraft(null);
          if (value === mode) return;
          if (props.onFormat) props.onFormat(value);
          else if (!none) apply(value === "cmyk" ? toCmykFill(props.value) : hex as Fill);
        }}
      >
        <SelectTrigger size="sm" aria-label={t("{{label}} color format", { label: props.label })}
          className="h-6 shrink-0 px-1.5 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <SelectGroup>
            <SelectItem value="hex">HEX</SelectItem>
            <SelectItem value="cmyk">CMYK</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      {mode === "hex" && <Input
        id={props.id}
        aria-label={t("{{label}} color", { label: props.label })}
        value={none ? "none" : (text ?? props.value)}
        disabled={none}
        data-draft={text !== null ? "" : undefined}
        // Apply complete hex or CMYK immediately; keep short hex as a draft.
        onChange={(e) => {
          const text = e.target.value;
          const parsed = normalizeFill(text);
          const complete = parsed && /([0-9a-f]{6}|\))\s*$/i.test(text);
          setDraft({ fill: complete ? parsed : props.value, text });
          if (!complete) return;
          // A typed cmyk(...) swaps this box for the four ink fields. Render
          // them now and move focus there, or it falls to <body>, where the
          // next Backspace deletes the selected layer.
          if (parsed.startsWith("cmyk")) {
            flushSync(() => props.onChange(parsed));
            cmykRef.current?.querySelector("input")?.focus();
          } else props.onChange(parsed);
        }}
        aria-invalid={text !== null && !normalizeFill(text) || undefined}
        title={text !== null && !normalizeFill(text) ? t("Enter a hex color or cmyk(c,m,y,k).") : undefined}
        onKeyDown={(e) => { if (e.key === "Enter") commitText(); }}
        onBlur={commitText}
        className="h-6 min-w-0 flex-1 px-2 font-mono text-xs"
      />}
    </div>
  );
  const cmykInputs = mode === "cmyk" && (
    <CmykInputs ref={cmykRef} value={props.value} label={props.label} id={props.id} onChange={apply} />
  );
  return (
    <div className={cn("flex flex-wrap items-center gap-1", props.compact && "shrink-0")}>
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
        <PopoverContent align="start" aria-label={props.label}
          className="max-h-[var(--available-height)] max-w-[var(--available-width)] gap-3 overflow-y-auto p-3">
          <HexColorPicker className="ink-picker" color={hex} onChange={applyPicked} />
          <div className="group/reset flex shrink-0 items-center gap-1.5">
            <span aria-hidden="true" className="size-6 shrink-0 rounded-sm border border-foreground/15"
              style={{ background }} />
            {props.compact && <>{colorInput}{props.badge}{noInk}</>}
            {EyeDropper && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6"
                title={t("Pick from screen")}
                aria-label={t("Pick from screen")}
                onClick={() =>
                  // Esc / cancel rejects with AbortError; nothing to do.
                  new EyeDropper().open().then((r) => applyPicked(r.sRGBHex), () => {})
                }
              >
                <Pipette />
              </Button>
            )}
          </div>
          {props.compact && cmykInputs}
          <PickerGamut fill={props.value} onApply={apply} />
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {colors.map((c, index) => (
              <button
                key={c}
                type="button"
                title={t("{{color}} (Delete or shift-click to remove)", { color: c })}
                aria-label={t("Saved color {{color}}", { color: c })}
                aria-keyshortcuts="Delete Backspace"
                className="size-6 rounded-sm border border-foreground/15 hover:ring-1 hover:ring-ring touch:size-tap"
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
                    : apply(c as Fill)
                }
              />
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-1.5"
              disabled={none || saved}
              onClick={() => setSwatches((cs) => addColor(cs, props.value))}
            >
              <SaveIcon data-icon="inline-start" />
              {saved ? t("Saved") : t("Save")}
            </Button>
          </div>
          {props.pickerControls && (
            <div className="shrink-0 border-t pt-2">{props.pickerControls}</div>
          )}
        </PopoverContent>
      </Popover>
      {!props.compact && colorInput}
      {!props.compact && cmykInputs}
    </div>
  );
}
