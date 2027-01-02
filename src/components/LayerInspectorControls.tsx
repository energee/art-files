// LayerInspectorControls.tsx — the inspector's shared building blocks: the
// pt -> length-unit conversion every dimensional field goes through, the row and
// field layouts, the per-source override Badge, the option lists the
// dropdowns and segmented controls offer, and the `Ctx` each section of
// LayerInspector.tsx receives. Split out of LayerInspector.tsx (#433); see
// that file's header for the patch contract these controls write through.
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "@/i18n";
import {
  ChevronDown, Undo2, TextAlignCenter, TextAlignEnd, TextAlignJustify, TextAlignStart,
  type LucideIcon,
} from "lucide-react";
import type { Layer, Symbology } from "@/model/layers";
import type { OverrideBadges as Overridden } from "@/model/edit";
import { deepEqual, type DeepPartial } from "@/model/merge";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { BadgeSlot, NumberRoot, ScrubField, UnitInput } from "./ScrubField";
import { decimalsOf, MODULE_STEP_PT, PT_STEP, roundDecimal, roundToStep } from "@/numeric";
import { unitPt, type LengthUnit } from "@/rulers";

export type Patch = DeepPartial<Layer>;

/** Points precision for positions and sizes: typing keeps the model's PT_STEP
 *  and a scrub or arrow press moves in halves — fine enough to land a snap,
 *  coarse enough to cross the label. */
export const PT = { step: PT_STEP, dragStep: 0.5 } as const;
export const MODULE_WIDTH = { min: 0.01, max: 10, step: MODULE_STEP_PT, dragStep: 0.05 } as const;

// The model stays in PDF points; only dimensional controls convert for display,
// into the app's one length unit (rulers.ts unitPt).

/** The finest reading each unit shows: fine enough that every 0.01pt model
 *  value (PT_STEP) has its own reading. A millimetre is ~2.8 points, so mm
 *  needs three decimals — at two, a sub-millimetre value (a barcode's module
 *  width) rounds to 0.00 in the field while the layer holds a real one; an
 *  inch needs four, and a 600 DPI pixel (0.12pt) two. */
const DISPLAY_STEP: Record<LengthUnit, number> = { in: 0.0001, mm: 0.001, pt: PT_STEP, px: 0.01 };
// Module and stroke widths need two more places to round-trip through units.
const FINE_DISPLAY_STEP: Record<LengthUnit, number> = { in: 0.000001, mm: 0.00001, pt: 0.0001, px: 0.0001 };
const displayStep = (unit: LengthUnit, step: number) =>
  (step < PT_STEP ? FINE_DISPLAY_STEP : DISPLAY_STEP)[unit];

/** A field's reading back to points at the model's `step` — the one
 *  conversion both committing a value and choosing its display go through. */
const toPoints = (value: number, unit: LengthUnit, step: number) =>
  roundToStep(value * unitPt(unit), step);

/** A typed or scrubbed reading back to points (toPoints), then clamped to
 *  the field's point bounds — after rounding, so a rounded-up millimetre
 *  reading of a bound (1pt -> 0.353mm -> 1.0006pt) cannot slip past it. */
const clampedPoints = (value: number, b: { unit: LengthUnit; step: number; min: number; max: number }) =>
  Math.min(b.max, Math.max(b.min, toPoints(value, b.unit, b.step)));

/** A stored point value as the field shows it. Other units than points use
 *  the FEWEST decimals (up to their DISPLAY_STEP) that store back to the same
 *  points: 50mm is kept as 141.73pt, which reads 49.999mm at three decimals —
 *  the drift in #131 — but 50 already stores 141.73, so 50 is what shows. A
 *  value that needs the last decimal (1pt is 0.353mm; 0.35 would store
 *  0.99pt) still gets it. Points show the value at `step`. */
export function displayValue(points: number, unit: LengthUnit, step: number): number {
  if (unit === "pt") return roundToStep(points, step);
  const exact = points / unitPt(unit);
  const stored = roundToStep(points, step);
  const fine = displayStep(unit, step);
  const digits = decimalsOf(fine);
  for (let d = 0; d < digits; d++) {
    const shown = roundDecimal(exact, d);
    if (toPoints(shown, unit, step) === stored) return shown;
  }
  return roundToStep(exact, fine);
}

/** A point-valued field's bounds, steps and shown value in its display unit
 *  — the one pt->display mapping DimensionField and BlankableField share.
 *  Coming back, clampedPoints returns a reading to points. */
function unitProps(p: { unit: LengthUnit; value: number; min: number; max: number; step: number; dragStep?: number }) {
  if (p.unit === "pt") return { value: displayValue(p.value, "pt", p.step), min: p.min, max: p.max, step: p.step, dragStep: p.dragStep };
  const scale = 1 / unitPt(p.unit);
  const fine = displayStep(p.unit, p.step);
  return {
    value: displayValue(p.value, p.unit, p.step), min: p.min * scale, max: p.max * scale,
    // The pt drag step converted, so an arrow press moves the same physical
    // distance in every unit (never below the unit's display precision).
    step: fine, convertToPoints: true,
    dragStep: Math.max(fine, roundToStep((p.dragStep ?? p.step) * scale, fine)),
  };
}

export function DimensionField(props: Omit<ComponentProps<typeof ScrubField>, "unit"> & { unit: LengthUnit }) {
  return <ScrubField {...props} key={props.unit} {...unitProps(props)}
    // Back to points at the MODEL's precision, then clamped (clampedPoints).
    onChange={(value) => props.onChange(clampedPoints(value, props))} />;
}


/** Section heading — the idiom StyleProperties' inspector used, so the new
 *  panel reads in the app's established voice. `control` sits at the
 *  heading's right (Stroke's switch), centred on the heading text (#621).
 *  No rule above it: the heading and the gap group the section.
 *
 *  `more` adds the section's More chevron after `control`: a ghost icon
 *  button that shows or hides the rarely changed rows. `label` is its
 *  translated accessible name ("More Typography options"); `open` drives
 *  `aria-expanded` and turns the chevron up. The section decides which rows
 *  it hides (Ctx `more`/`overridden`). */
export function Heading(props: {
  children?: ReactNode; control?: ReactNode;
  more?: { open: boolean; onToggle: () => void; label: string };
}) {
  const { more } = props;
  return (
    <div className="group/reset mb-2 mt-7 flex items-center justify-between gap-2 touch:min-h-tap">
      <h2 className="min-w-0 text-xs font-medium wrap-anywhere text-foreground">{props.children}</h2>
      <span className="flex shrink-0 items-center gap-1.5">
        {props.control}
        {more && (
          <Button variant="ghost" size="icon-xs" aria-label={more.label} title={more.label}
            aria-expanded={more.open} onClick={more.onToggle}>
            <ChevronDown aria-hidden="true" className={cn("transition-transform", more.open && "rotate-180")} />
          </Button>
        )}
      </span>
    </div>
  );
}

/** A stacked field (label over a full-width input: InputRow, Choices) with
 *  its override badge at the right end of the label line, so the input
 *  keeps the full width. On a touch screen the badge takes its own column
 *  beside the field instead, bottom-aligned, so its 44px reset never covers
 *  the input; that column's 6px gap is spent even with no badge, since the
 *  badge span always renders. Side-by-side fields take `badge` directly
 *  (Field, ScrubField), which draws it left of the control. */
export function Row(props: { badge?: ReactNode; children: ReactNode }) {
  return (
    <div className="group/reset relative touch:flex touch:items-end touch:gap-1.5 touch:[&>:first-child]:min-w-0 touch:[&>:first-child]:flex-1">
      {props.children}
      <span className="absolute right-0 top-0 touch:static"><BadgeSlot badge={props.badge} /></span>
    </div>
  );
}

/** Let long labels and reset controls wrap inside their own column. */
export function FieldPair(props: { children: [ReactNode, ReactNode] }) {
  return (
    <div className={cn(
      "grid min-w-0 grid-cols-2 items-center gap-3 max-[360px]:grid-cols-1 touch:grid-cols-1 touch:gap-2",
      "[&>*]:flex-wrap [&>*]:gap-1 [&_label]:[overflow-wrap:anywhere]",
      "[&>*>span]:ml-auto [&_span:empty]:hidden",
    )}>
      {props.children}
    </div>
  );
}

/** A label on the left, a compact control on the right — the layout every
 *  non-ScrubField row here shares (ScrubField draws its own label). 44px
 *  tall on a touch screen, so a Switch's widened hit area stays in its row,
 *  and a wider gap there, so that hit area stops short of the reset beside it. */
export function Field(props: { id?: string; label: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <div className="group/reset flex flex-wrap items-center justify-between gap-2 touch:min-h-tap">
      <Label htmlFor={props.id} className="min-w-0 text-xs wrap-anywhere text-muted-foreground">{props.label}</Label>
      <span className="ml-auto flex max-w-full items-center gap-1.5 touch:gap-3">
        <BadgeSlot badge={props.badge} />
        {props.children}
      </span>
    </div>
  );
}

/** The reset beside an overridden control — up to TWO buttons, one per
 *  source: this label's (muted) and a variant's (info ink; it rewrites the
 *  master, and its tooltip says so). Each resets only its own source, so
 *  clearing your own edit can never rewrite the shipped variant.
 *
 *  A reset is offered on demand, not as a standing mark: it shows while its
 *  row (the nearest `group/reset` ancestor) is hovered or holds focus. Every
 *  container a badge is drawn in carries that class. A touch screen has no
 *  hover, so there it always shows and is a 44px button, sitting in space its
 *  row gives it, never over a field.
 *
 *  `paths` are checked in order and the first hit is what Reset restores. A
 *  binding and a bound y are each ONE path to edit.ts's leaf-path walk
 *  ("binding", "y"), never split into their fields (#92). */
export function Badge(props: {
  paths: readonly string[];
  overridden: Overridden;
  label: string;
  onReset: (path: string, source: "variant" | "label", variantId?: string) => void;
}) {
  const { t } = useTranslation();
  const label = t(props.label);
  const variantPath = props.paths.find((p) => props.overridden.variant.has(p));
  const contributor = variantPath ? props.overridden.variantSources?.[variantPath] : undefined;
  const who = contributor?.name ?? props.overridden.variantName ?? t("A variant");
  const marks = ([
    { source: "variant", cls: "text-info-text", title: t("{{who}} sets {{label}}. Click to reset it in the master.", { who, label }),
      aria: t("Reset {{label}} in {{who}}", { label, who }),
      path: props.paths.find((p) => props.overridden.variant.has(p)) },
    { source: "label", cls: "text-muted-foreground hover:text-foreground", title: t("Reset {{label}}", { label }),
      aria: t("Reset {{label}} to this label's master value", { label }),
      path: props.paths.find((p) => props.overridden.label.has(p)) },
  ] as const).filter((m) => m.path);
  if (!marks.length) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {marks.map((m) => (
        <button
          key={m.source}
          type="button"
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            "opacity-0 focus-visible:opacity-100 group-hover/reset:opacity-100 group-focus-within/reset:opacity-100",
            "touch:size-tap touch:opacity-100", m.cls,
          )}
          title={m.title}
          aria-label={m.aria}
          onClick={() => m.source === "variant" && contributor
            ? props.onReset(m.path!, m.source, contributor.id)
            : props.onReset(m.path!, m.source)}
        >
          <Undo2 aria-hidden="true" className="size-3" />
        </button>
      ))}
    </span>
  );
}

/** A number that may be ABSENT (text wrap width, image height): blank means
 *  "none"/"auto" and emits `undefined` — see LayerInspector.tsx's header for
 *  what the parent must do with that. The same NumberField and InputGroup as
 *  ScrubField, without the scrub, so it sits in the same right-hand column.
 *  `unit` "" is a plain number (a fill's Minimum/Maximum): no conversion and
 *  an empty addon. */
export function BlankableField(props: {
  id: string; label: string; unit: LengthUnit | ""; placeholder: string;
  value: number | undefined; min: number; max: number; step: number; dragStep?: number;
  badge?: ReactNode;
  onChange: (v: number | undefined) => void;
}) {
  const conv = { ...props, unit: props.unit || "pt" as const };
  const shown = unitProps({ ...conv, value: props.value ?? 0 });
  return (
    <Field id={props.id} label={props.label} badge={props.badge}>
      <NumberRoot
        {...shown} id={props.id} blankable
        value={props.value === undefined ? null : shown.value}
        // Back to points at the MODEL's precision before clamping, as
        // DimensionField does: without it a millimetre reading typed back
        // verbatim (35pt -> 12.347mm -> 34.99916pt) never re-matches the
        // master, so the override badge can't be cleared from this field.
        onChange={(v) => props.onChange(v === null ? undefined : clampedPoints(v, conv))}
      >
        <UnitInput unit={props.unit} placeholder={props.placeholder} />
      </NumberRoot>
    </Field>
  );
}

/** A labelled switch row. The label activates the switch as well as naming
 *  it; useId keeps repeated inspector sections independently addressable. */
export function SwitchRow(props: {
  label: string; checked: boolean; badge?: ReactNode; onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <Field id={id} label={props.label} badge={props.badge}>
      <Switch
        id={id} aria-label={props.label}
        checked={props.checked}
        onCheckedChange={(on) => props.onChange(on === true)}
      />
    </Field>
  );
}

/** A single-choice segmented control (align; undefined = nothing chosen). base-ui's
 *  ToggleGroup reports a re-click of the pressed item as an empty value;
 *  that is ignored so the field never goes blank. */
export function Segmented<T extends string>(props: {
  label: string;
  value: T | undefined;
  options: readonly { value: T; label: string; icon: LucideIcon }[];
  badge?: ReactNode;
  onChange: (v: T) => void;
}) {
  return (
    <Field label={props.label} badge={props.badge}>
      <ToggleGroup
        aria-label={props.label}
        variant="outline" size="sm" spacing={0}
        value={props.value ? [props.value] : []}
        onValueChange={(v) => { const next = v[0] as T | undefined; if (next) props.onChange(next); }}
      >
        {props.options.map((o) => (
          <ToggleGroupItem
            key={o.value} value={o.value}
            aria-label={o.label} title={o.label}
            className="h-6 min-w-6 px-1.5"
          >
            <o.icon className="size-3.5" />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  );
}



/** Localized option labels are created while rendering, never at module import. */
// Dropdown options. Each list is also handed to its Select as `items`, so the
// closed trigger shows the option's label, not its raw value (#232).
export function useInspectorOptions() {
  const { t } = useTranslation();
  return {
    aligns: [
      { value: "left" as const, label: t("Align left"), icon: TextAlignStart },
      { value: "center" as const, label: t("Align center"), icon: TextAlignCenter },
      { value: "right" as const, label: t("Align right"), icon: TextAlignEnd },
      { value: "justify" as const, label: t("Justify"), icon: TextAlignJustify },
    ],
    symbologies: [
      { value: "upc-a" as const, label: "UPC-A" }, { value: "ean-13" as const, label: "EAN-13" }, { value: "code-128" as const, label: "Code 128" },
    ] satisfies readonly { value: Symbology; label: string }[],
    inputs: [
      { value: "text" as const, label: t("Rich text") }, { value: "number" as const, label: t("Number") }, { value: "code" as const, label: t("Code") },
    ],
    fits: [{ value: "contain" as const, label: t("Contain") }, { value: "cover" as const, label: t("Cover") }],
    qrStyles: [
      { value: "square" as const, label: t("Square") }, { value: "rounded" as const, label: t("Rounded") }, { value: "dots" as const, label: t("Dots") },
    ],
    ecLevels: [
      { value: "L" as const, label: t("L (default)") }, { value: "M" as const, label: "M" }, { value: "Q" as const, label: "Q" }, { value: "H" as const, label: "H" },
    ],
  };
}

/** Inspector dropdown; stack long option labels above their full-width control. */
export function SelectField<T extends string>(props: {
  id: string; label: string; ariaLabel?: string; badge?: ReactNode; stacked?: boolean;
  items: readonly { value: T; label: string }[]; value: T | undefined; onChange: (value: T) => void;
}) {
  const select = (
    <Select items={props.items} value={props.value} onValueChange={(value) => {
      const option = props.items.find((item) => item.value === value);
      if (option) props.onChange(option.value);
    }}>
      <SelectTrigger id={props.id} size="sm" aria-label={props.ariaLabel ?? props.label}
        className={cn("h-6 text-xs", props.stacked ? "w-full" : "w-24")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent><SelectGroup>{props.items.map((o) =>
        <SelectItem key={o.value} value={o.value} className="text-xs">{o.label}</SelectItem>)}</SelectGroup></SelectContent>
    </Select>
  );
  if (props.stacked) return (
    <Row badge={props.badge}>
      <div className="flex flex-col gap-1">
        <Label htmlFor={props.id} className="text-xs text-muted-foreground">{props.label}</Label>
        {select}
      </div>
    </Row>
  );
  return <Field id={props.id} label={props.label} badge={props.badge}>{select}</Field>;
}

/** What every section receives: the layer, the one write, the badge
 *  factory bound to this layer's overridden set, and the More state. The
 *  functions keep their identity across renders (see sameProps). */
export interface Ctx {
  /** Quick fields live on the bar instead of being repeated in the panel. */
  floating?: boolean;
  unit: LengthUnit;
  set: (patch: Patch) => void;
  /** A Fill/Stroke HEX/CMYK format switch: each selected layer converts its
   *  own colour. Absent, the switch writes the shown colour through `set`. */
  setFormat?: (key: "fill" | "stroke", mode: "hex" | "cmyk") => void;
  badge: (paths: readonly string[], label: string) => ReactNode;
  /** The mixed mark alone, for a toolbar control whose reset stays in its
   *  picker. Absent or null with one layer selected. */
  mixed?: (paths: readonly string[], label: string) => ReactNode;
  /** Which sections show their More rows: saved in view prefs, one setting
   *  per section for every layer. */
  more: { typography: boolean; position: boolean };
  /** Toggles a section's More rows (the Heading chevron). */
  onMore: (section: "typography" | "position") => void;
  /** True when a variant or this label overrides any of `paths` — the same
   *  sets `badge` reads. A section shows a row it hides behind More while
   *  `more[section] || overridden(paths)`, so a reset badge is never hidden. */
  overridden: (paths: readonly string[]) => boolean;
}

/** Layer keys no section reads: the content the parent's editor owns. */
const CONTENT = ["lines", "value", "format"];
/** Where the layer sits: read only by Position, rewritten by every drag move. */
const PLACEMENT = ["x", "y", "anchor", "vAnchor", "guideX", "guideY", "binding"];

/** A memo comparator for a section: same props, by value, apart from `ignored`
 *  keys of the layer. By value because App re-resolves every layer on every
 *  edit, so `layer` is a new object even when none of it changed (#715).
 *  Functions compare by identity, so LayerInspector hands the sections stable
 *  ones; a Set or Map would always compare equal, so none is passed. A section
 *  must never read a key it ignores, handlers included: it would keep the value
 *  from its last render. */
const sameProps = (ignored: string[]) => {
  const blank = Object.fromEntries(ignored.map((key) => [key, undefined]));
  return <P extends { layer: Layer }>(a: P, b: P) =>
    deepEqual({ ...a, layer: { ...a.layer, ...blank } }, { ...b, layer: { ...b.layer, ...blank } });
};
export const ignoringContent = sameProps(CONTENT);
export const ignoringPlacement = sameProps(PLACEMENT);
export const ignoringContentAndPlacement = sameProps([...CONTENT, ...PLACEMENT]);

/** A REQUIRED text box: one parseMaster refuses to leave empty (a choice's
 *  value; the layer name box commits on Enter instead, LayerInspector.tsx).
 *  Pushing an emptied box straight at the model threw, App
 *  caught it into the menu-bar alert, and the text sprang back with a banner
 *  that stayed up. The draft lets the box go empty while you retype, commits
 *  every keystroke that has something in it, and falls back to the last good
 *  value when focus leaves. Deleting the row is the way to get rid of it.
 *
 *  Returns the Input props to spread, so no field can adopt half the rule. */
export function useRequiredText(value: string, commit: (v: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  return {
    value: draft ?? value,
    "aria-invalid": (draft !== null && !draft.trim()) || undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setDraft(e.target.value);
      if (e.target.value.trim()) commit(e.target.value);
    },
    onBlur: () => setDraft(null),
  };
}

/** A labelled single-line text control, the Field idiom with the input on its
 *  own row (a placeholder or suffix needs the width a right-hand control has
 *  not got). */
export function InputRow(props: {
  id: string; label: string; value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={props.id} className="text-xs text-muted-foreground">{props.label}</Label>
      <Input
        id={props.id} className="h-6 text-xs" value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </div>
  );
}
