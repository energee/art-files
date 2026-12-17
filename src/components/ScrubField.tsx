// ScrubField.tsx — a numeric style field you tune by dragging its label, the
// gesture Photoshop and Figma use for values judged against a live preview
// (tracking, stroke width) rather than known in advance. With a fine primary
// pointer only: on a touch-first device the name scrolls the panel instead,
// and the value is typed. Built on Base UI's NumberField, which owns
// clamping, rounding, arrow keys and the scrub gesture (ScrubArea,
// Shift/Alt for coarse/fine). NumberRoot below pins the few
// NumberField defaults that don't suit an editor that writes on every change.
// Styling stays shadcn — a Label as the scrub handle, an InputGroup holding
// the Input and its unit addon. LayerInspector's BlankableField shares
// NumberRoot and UnitInput.
import { useState, type ReactNode } from "react";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";
import { MoveHorizontal } from "lucide-react";
import { NumberField } from "@base-ui/react/number-field";
import { Label } from "@/components/ui/label";
import {
  InputGroup, InputGroupAddon, InputGroupInput, InputGroupText,
} from "@/components/ui/input-group";
// The step's decimal places become NumberField's maximumFractionDigits, so it
// clamps and rounds every typed or scrubbed value (no 0.5000000000000001 in a
// saved config) — the rule numeric.ts states for callers that predict it.
import { decimalsOf } from "@/numeric";

const WIDE_UNITS = new Set(["in", "mm", "px"]);

/** Text NumberField (en-US, no grouping) parses as a number. */
const PARSEABLE = /^[-+]?(\d+\.?\d*|\.\d+)$/;

/** A NumberField.Root for this app's fields. `step` is the typed precision
 *  (shown and rounded to); `dragStep` what one arrow press or scrub
 *  increment moves, with Shift/Alt at ×10/÷10 — never finer than `step`, or
 *  a fine step would round straight back to where it started. Fixed to en-US
 *  without grouping, so a value reads "1200.5" whatever the OS locale. */
export function NumberRoot(props: {
  id: string; min: number; max: number; step: number; dragStep?: number;
  value: number | null;
  /** Whether blank is a value (BlankableField's "none"); otherwise a blank
   *  field reverts on blur, like any other text that isn't a number. */
  blankable?: boolean;
  /** Greyed out and ignores typing, arrows and scrubbing. */
  disabled?: boolean;
  onChange: (v: number | null) => void;
  className?: string;
  children: ReactNode;
}) {
  const inc = props.dragStep ?? props.step;
  // NumberField leaves unparseable text ("-", ".", or blank here) on screen
  // after blur, since there is no number to reformat. Remounting re-seeds it
  // from `value`, the number actually applied.
  const [epoch, setEpoch] = useState(0);
  return (
    <NumberField.Root
      key={epoch}
      id={props.id} min={props.min} max={props.max} disabled={props.disabled}
      step={inc} smallStep={Math.max(inc / 10, props.step)} largeStep={inc * 10}
      locale="en-US"
      format={{ useGrouping: false, maximumFractionDigits: decimalsOf(props.step) }}
      value={props.value}
      // Typing already applied the value (reason "input-change"). The blur
      // commit only re-sends a stale or re-rounded copy — merely focusing an
      // imported 15.829999 would write 15.83 — so it is dropped.
      onValueChange={(v, details) => { if (details.reason !== "input-blur") props.onChange(v); }}
      onBlur={(e) => {
        const text = (e.target as HTMLInputElement).value.trim();
        const ok = text === "" ? props.blankable : PARSEABLE.test(text);
        if (!ok) setEpoch((n) => n + 1);
      }}
      className={props.className}
    >
      {props.children}
    </NumberField.Root>
  );
}

/** The input and its unit addon; render inside a NumberRoot. Wider for the
 *  length units whose readings run to more digits than points (0.0139 in,
 *  0.353 mm, 4800.25 px), and wider again on a touch screen, where the
 *  value is 16px. `compact` fills the rest of its row instead, for a
 *  FieldPair cell too narrow for either fixed width. */
export function UnitInput(props: { unit: string; unitTitle?: string; placeholder?: string; compact?: boolean; scrubUnit?: boolean }) {
  const { t } = useTranslation();
  const unit = <InputGroupText className="text-[10px]" title={props.unitTitle}>{props.unit}</InputGroupText>;
  const width = props.compact ? "min-w-0 flex-1" : WIDE_UNITS.has(props.unit) ? "w-28 touch:w-32" : "w-24 touch:w-30";
  return (
    <InputGroup className={`h-6 ${width}`}>
      <NumberField.Input
        render={<InputGroupInput className="h-6 text-xs" />}
        placeholder={props.placeholder}
        // First click replaces the value. Once focused, ordinary clicks and
        // drag-selection still position the caret. Scrubs start on the unit.
        onMouseDown={(event) => {
          const input = event.currentTarget;
          if (event.button !== 0 || input === document.activeElement || event.shiftKey) return;
          event.preventDefault();
          input.focus();
          input.select();
        }}
        // NumberField maps Home/End to min/max; here they move the caret, as
        // in every other text field (End on X would throw a layer off-page).
        onKeyDown={(e) => { if (e.key === "Home" || e.key === "End") e.preventBaseUIHandler(); }}
      />
      <InputGroupAddon align="inline-end">
        {props.scrubUnit ? (
          <NumberField.ScrubArea pixelSensitivity={1} title={t("Drag to change")}
            className="cursor-ew-resize select-none touch:pointer-events-none">
            {unit}
            <NumberField.ScrubAreaCursor className="drop-shadow">
              <MoveHorizontal className="size-4" aria-hidden="true" />
            </NumberField.ScrubAreaCursor>
          </NumberField.ScrubArea>
        ) : unit}
      </InputGroupAddon>
    </InputGroup>
  );
}

/** Where a control's reset (and a multi-selection's mixed mark) goes: LEFT
 *  of the control, so controls end flush with the panel's right padding. It
 *  holds no width open: beside a fixed-width control a mark only uses the gap
 *  after the label. `reserve` keeps the old 24px column (44px on a touch
 *  screen, a reset's size there) for a control that fills its cell (a
 *  FieldPair's compact input), which would otherwise resize the moment its
 *  first change adds a reset (#619). The reserve holds one mark; a second
 *  (a differ mark, the other reset) narrows the input. On touch the marks,
 *  each a 44px target with a different edit, keep a gap between them. */
export function BadgeSlot(props: { badge?: ReactNode; reserve?: boolean }) {
  return <span className={`flex shrink-0 justify-end touch:gap-1 ${props.reserve ? "min-w-6 touch:min-w-tap" : ""}`}>{props.badge}</span>;
}

export function ScrubField(props: {
  /** Ties the Label to the Input; callers prefix it per element. */
  id: string;
  label: string;
  /** Shown as the InputGroup's trailing addon, e.g. "pt" or "px". */
  unit: string;
  /** The addon's tooltip, for a field the app's length unit does not
   *  convert ("Type size is always points"). */
  unitTitle?: string;
  value: number;
  min: number;
  max: number;
  /** Typed precision: the decimals shown, and what values round to. */
  step: number;
  /** Scrub and arrow-key granularity, when a finger-friendly increment is
   *  coarser than the typed precision — tracking types in hundredths but
   *  scrubs in tenths, since 0.01 per pixel would make its full range
   *  ~2200px of travel. Defaults to `step`. */
  dragStep?: number;
  /** See NumberRoot. */
  disabled?: boolean;
  /** The input fills the field's cell instead of its fixed width — set
   *  inside a FieldPair, where two fields share one row. */
  compact?: boolean;
  /** A toolbar field: keep the accessible label and scrub using the unit. */
  inline?: boolean;
  /** The reset for an overridden value, drawn just left of the input. */
  badge?: ReactNode;
  onChange: (v: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <NumberRoot {...props} onChange={(v) => { if (v !== null) props.onChange(v); }}
      className={cn("group/reset flex items-center", props.inline ? "w-20 shrink-0" : "justify-between gap-2")}>
      {props.inline ? <Label htmlFor={props.id} className="sr-only">{props.label}</Label> : <NumberField.ScrubArea
        render={<Label htmlFor={props.id} />}
        title={t("Drag to change")}
        // One step per pixel. At the default 2, NumberField applies only the
        // triggering event's movement, so the rate varied with pointer speed.
        pixelSensitivity={1}
        // Scrubbing needs a fine primary pointer (a mouse, trackpad or desktop
        // pen). On a touch-first device (pointer: coarse; a pen or trackpad
        // there too) the name takes no pointer input, so a finger on it
        // scrolls the inspector (Base UI's touchstart handler would block
        // that) and the value is typed.
        className="cursor-ew-resize select-none gap-1 text-xs text-muted-foreground touch:pointer-events-none"
      >
        {props.label}
        {/* Stands in for the OS cursor, which pointer lock hides during a
            scrub (Chromium and Firefox; WebKit skips pointer lock). */}
        <NumberField.ScrubAreaCursor className="drop-shadow">
          <MoveHorizontal className="size-4" aria-hidden="true" />
        </NumberField.ScrubAreaCursor>
      </NumberField.ScrubArea>}
      <span className={cn("flex items-center gap-1.5", (props.compact || props.inline) && "min-w-0 flex-1")}>
        <BadgeSlot badge={props.badge} reserve={props.compact && !props.inline} />
        <UnitInput unit={props.unit} unitTitle={props.unitTitle} compact={props.compact || props.inline} scrubUnit={props.inline} />
      </span>
    </NumberRoot>
  );
}
