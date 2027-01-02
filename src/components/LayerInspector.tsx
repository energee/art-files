// LayerInspector.tsx — the floating inspector (phone: sheet) for a resolved layer
// (spec: docs/superpowers/specs/2026-09-04-master-as-layers-design.md, "UI"
// and "Relative position"). Layer actions include inline rename
// (commits on Enter or blur, Escape cancels, like the Layers
// row's), Show (the list's eye), Lock (not on page art) and Remove buttons
// that act on the whole selection, close and expandable template settings.
// The sliders button groups those actions with the layer's properties.
// Position and the two ink pickers open separately.
//
// With several layers selected (`others`) it still shows `layer`, the
// last-picked one, but only the controls the selection shares: the header
// reads "3 layers" in place of the rename box; the content editor, binding
// rows and template field settings (one layer's each) are hidden; and the
// kind section shows only when every selected layer is that kind. The parent
// sends each patch to every selected layer that has the control
// (model/multiEdit.ts). A control the layers differ on gets a mark beside it
// that sets the shown value on all of them.
//
// Every control is controlled from `layer` and writes ONLY through
// `onChange` with a minimal DeepPartial<Layer> patch ({ x }, { y: 12 },
// { style: { fill } }); the parent decides whether that lands on the master,
// a variant diff, or a label override, and marks the paths a variant/label
// override wins on in `overridden` so the matching control can show a reset
// badge. Two patches need parent-side care:
//   - a cleared optional field (text `width`, image `h`) emits the key with
//     `undefined`. deepMerge skips undefined, so the parent's write must
//     DELETE the key when it sees one, or the field can never be cleared.
//   - "Unbind" does not emit a patch: the parent computes the bound layer's
//     current resolved top and writes it as `y` (onUnbind), since only the
//     planner knows where the layer above ends.
//
// Replaces StyleProperties.tsx's Inspector, which edited LabelConfig fields
// through elements.ts. Per the spec's Removed section there is no stack
// nudge, no collab slot nudge, no "Make fillable" button and no presets:
// every layer has a position, `below` covers the flow, and every layer is
// fillable. The text/image/code content editor is the parent's (`content`),
// so this file never builds a text editor of its own.
//
// The sections live in sibling files by family (#433): shared controls, unit
// conversion and the override Badge in LayerInspectorControls.tsx; Position
// and per-kind geometry in LayerInspectorSections.tsx; fill, stroke and plate
// in InspectorInk.tsx; the template
// field settings (fill contract, vocabulary) in LayerInspectorTemplate.tsx.
// Those sections are memoized (#715), so this file hands them stable
// callbacks; the header and `content` here still render with every edit.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Copy, EqualNot, Eye, EyeOff, Lock, LockOpen, Move, SlidersHorizontal, Trash2, Type, XIcon,
} from "lucide-react";
import { isMixed, pickPaths, type Peer } from "@/model/multiEdit";
import { minModuleWarning } from "@/model/fields";
import type { BindingSide, Layer } from "@/model/layers";
import type { OverrideBadges as Overridden } from "@/model/edit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetClose } from "@/components/ui/sheet";
import { Toggle } from "@/components/ui/toggle";
import { InspectorInk } from "./InspectorInk";
import { cn } from "@/lib/utils";
import { InspectorQuickTools } from "./InspectorQuickTools";
import { FloatingInspectorGrip, type InspectorAnchor } from "./FloatingInspectorGrip";
import {
  Badge, type Ctx, type Patch,
} from "./LayerInspectorControls";
import type { LengthUnit } from "@/rulers";
import {
  BarcodeGeometry, ImageGeometry, Position, PrintMaskControls, QrGeometry, TextGeometry,
} from "./LayerInspectorSections";
import { FillContract, Vocabulary } from "./LayerInspectorTemplate";
import { useTranslation } from "@/i18n";
import { useStableCallback } from "@/useStableCallback";
import { LayerInspectorSources, type InspectorDocument } from "./LayerInspectorSources";
import type { InspectorResetSource } from "./inspectorProperties";
import { InspectorAlignment, type InspectorAlignmentProps } from "./InspectorAlignment";

/** Position's badge path groups, for page art that hides Position but may
 *  still carry an override from before (see `stalePosition`). */
const STALE_POSITION = [
  [["x"], "X"], [["y"], "Y"], [["guideX", "anchor"], "Vertical guide"],
  [["guideY", "vAnchor"], "Horizontal guide"], [["binding"], "Binding"],
] as const;

/** Every section's More rows hidden: the default without view prefs. */
const COLLAPSED: Ctx["more"] = { typography: false, position: false };

export type InspectorSection = "properties" | "position";

export function LayerInspector(props: {
  anchor?: InspectorAnchor;
  /** Keep the same task open across selections, not the previous layer's drafts. */
  section?: InspectorSection | null;
  onSection?: (section: InspectorSection | null) => void;
  /** The app's length unit (rulers.ts) for X, Y, gap, width, height, wrap
   *  width, module width, QR size and stroke width; set from the ruler corner or View →
   *  Units, never here. Absent = points. */
  unit?: LengthUnit;
  /** The resolved layer being edited. */
  layer: Layer;
  /** Renaming an existing layer is a label-only action. */
  readOnlyName?: boolean;
  /** Every layer's id and name, for the "Bind to layer…" picker (the layer
   *  itself is filtered out here regardless). */
  layerNames: { id: string; name: string }[];
  /** Dotted paths, relative to the layer ("x", "style.fill", "binding"), that
   *  a variant/label override currently wins on → a reset badge beside the
   *  control that writes that path. Show and Lock in the header carry only a
   *  mixed mark, no badge: toggling either back to the master's value drops
   *  the label's override and an enabled variant's (patchLayers). */
  overridden: Overridden;
  /** Every edit is one minimal partial patch; the parent decides where it
   *  lands. See the file header for the two patches that need care. */
  onChange: (patch: Patch) => void;
  onReset: (path: string, source: InspectorResetSource, variantId?: string) => void;
  /** Source records are read only while Property sources is open. */
  inspection?: InspectorDocument;
  /** A Fill/Stroke HEX/CMYK format switch; the parent converts each
   *  selected layer's own colour (model/multiEdit.ts formatPatch). */
  onFormat?: Ctx["setFormat"];
  /** Unbind: the parent freezes the resolved coordinates before clearing the binding. */
  onUnbind?: () => void; onBind?: (to: string, side: BindingSide) => void;
  /** Measured, anchor-preserving alignment in one selection-wide undo step. */
  alignment?: InspectorAlignmentProps;
  /** Opens the visual guide picker; reset zeroes the offset and detach
   *  freezes the resolved position, each on the selected layers anchored on
   *  that axis only. */
  onPickGuide?: () => void;
  onResetGuide?: (axis: "x" | "y") => void;
  /** The guide row's ≠: anchor every selected layer to this layer's guide
   *  on `axis` without moving it. */
  onMatchGuide?: (axis: "x" | "y") => void;
  onDetachGuide?: (axis: "x" | "y") => void;
  /** The kind's content editor (rich text, image drop, code value), built by
   *  the parent and rendered under the header. */
  content?: ReactNode;
  /** The type icon opens text or a number on the sheet. False if it isn't visible. */
  onEditText?: () => boolean;
  /** Why the label's value for this layer is invalid (App's errors), shown
   *  beside the type icon while the field it would show is on the label. */
  error?: string;
  pastDie?: boolean;
  /** The master's typeface, display only. */
  fontFamily?: string;
  /** An image layer holding raster art (PNG/JPEG): it always prints on
   *  white ink, so Style offers no plate toggle, and only raster art offers
   *  Tint raster (an SVG already takes the fill). */
  rasterArt?: boolean;
  /** The header's Remove button: removes the layer and the rest of the
   *  selection. Absent = no button. */
  onRemove?: () => void;
  /** Duplicates this independently positioned mask, reusing its image asset. */
  onDuplicateMask?: () => void;
  /** Shows the header's visible close button. It is a SheetClose, so it
   *  needs the parent Sheet (whose close-press clears the selection, as
   *  Escape does) and returns focus on a keyboard close like Escape. */
  showCloseButton?: boolean;
  /** The other selected layers. With any, the sheet shows only the controls
   *  the selection shares (see the file header). Absent = one layer. */
  others?: readonly Peer[];
  /** The name of the switched-OFF variant that adds this layer. Such a layer
   *  does not draw and edits to it are dropped (editLabel's patchLayers), so
   *  the header's power reads off — matching the Layers row — and turning
   *  it on enables the variant. */
  offVariant?: string;
  /** Which sections show their More rows (view prefs, useViewPrefs.ts).
   *  Absent = all collapsed. */
  more?: Ctx["more"];
  /** Toggles a section's More rows; the parent saves it. Absent = no-op. */
  onMore?: Ctx["onMore"];
}) {
  const { layer } = props;
  const { t } = useTranslation();
  // One identity each, so the sections' memo holds, while a call runs this
  // instance's latest closure. App keys the inspector by layer, so these can
  // never reach the next selection's layer, even from a late blur.
  const set = useStableCallback(props.onChange);
  const onReset = useStableCallback(props.onReset);
  const setFormat = useStableCallback((key: "fill" | "stroke", mode: "hex" | "cmyk") => props.onFormat?.(key, mode));
  const onUnbind = useStableCallback(() => props.onUnbind?.());
  const onBind = useStableCallback((to: string, side: BindingSide) => props.onBind?.(to, side));
  const onPickGuide = useStableCallback(() => props.onPickGuide?.());
  const onResetGuide = useStableCallback((axis: "x" | "y") => props.onResetGuide?.(axis));
  const onMatchGuide = useStableCallback((axis: "x" | "y") => props.onMatchGuide?.(axis));
  const onDetachGuide = useStableCallback((axis: "x" | "y") => props.onDetachGuide?.(axis));
  const onMore = useStableCallback((section: Parameters<Ctx["onMore"]>[0]) => props.onMore?.(section));
  // App builds new Sets with every edit; only new contents should reach `badge`.
  const overriddenKey = JSON.stringify([
    [...props.overridden.variant], [...props.overridden.label], props.overridden.variantName, props.overridden.variantSources,
  ]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- overriddenKey is props.overridden's contents
  const sets = useMemo(() => props.overridden, [overriddenKey]);
  // The selection as the mixed marks read it, new only when a selected
  // layer changes; null with one layer, so `badge` keeps its identity there.
  const multi = !!props.others?.length;
  const peersKey = multi ? JSON.stringify([layer, props.others]) : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps -- peersKey is layer and props.others by value
  const peers = useMemo(() => (multi ? { layer, others: props.others! } : null), [peersKey]);
  // A guide's ≠ goes to the parent, which re-anchors each layer in place:
  // copying the guide alone would read each layer's x/y against a new line.
  const mixedMark = useCallback((paths: readonly string[], label: string) =>
    peers && isMixed(peers.layer, peers.others, paths) && (
      <MixedMark label={label} onMatch={() => {
        if (paths.includes("guideX")) onMatchGuide("x");
        else if (paths.includes("guideY")) onMatchGuide("y");
        else set(pickPaths(peers.layer, paths));
      }} />
    ), [peers, set, onMatchGuide]);
  const badge = useCallback((paths: readonly string[], label: string) => (
    <>
      {mixedMark(paths, label)}
      <Badge paths={paths} overridden={sets} label={label} onReset={onReset} />
    </>
  ), [sets, onReset, mixedMark]);
  const overridden = useCallback((paths: readonly string[]) =>
    paths.some((p) => sets.variant.has(p) || sets.label.has(p)), [sets]);
  const floating = !!props.anchor;
  const ctx: Ctx = {
    set, setFormat: props.onFormat && setFormat, badge, mixed: mixedMark, unit: props.unit ?? "pt", overridden, floating,
    more: props.more ?? COLLAPSED, onMore,
  };
  // The name box commits like the Layers row's rename (LayerList's
  // commitRename): on Enter or blur, trimmed, and only when non-empty and
  // changed — one patch, so one undo step. Escape puts the name back. A name
  // is required (parseMaster fails on an empty one), so an emptied box is
  // flagged and leaving it restores the name.
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const nameError = nameDraft !== null && !nameDraft.trim();
  const commitName = () => {
    const next = nameDraft?.trim();
    if (next && next !== layer.name) set({ name: next });
    setNameDraft(null);
  };
  // The inspector is keyed by layer. If the sheet can't show the text,
  // keep its alternative field mounted for this selection while typing.
  const [editHere, setEditHere] = useState(false);
  const editOnLabel = !multi && !editHere && props.onEditText;
  const contentId = `${layer.id}-content`;
  useEffect(() => {
    if (editHere) document.getElementById(contentId)?.focus();
  }, [editHere, contentId]);
  const editLabel = editOnLabel ? t("Edit {{name}} text", { name: (layer.title ?? layer.name).toLowerCase() }) : undefined;
  const page = layer.kind === "image" && (layer.role === "background" || layer.role === "mask");
  const printMask = layer.kind === "image" && layer.role === "printMask";
  const hasMaskPeer = !!props.others?.some((o) => o.layer.kind === "image" && o.layer.role === "printMask");
  const maskControls = printMask && !props.others?.some((o) => o.layer.kind !== "image" || o.layer.role !== "printMask");
  const hasInk = !page && !printMask && !hasMaskPeer;
  const enabled = layer.enabled && props.offVariant === undefined;
  const sameKind = !props.others?.some((o) => o.layer.kind !== layer.kind);
  // Page art hides Position, so a position override left on it needs its own reset.
  const stalePosition = page && STALE_POSITION.some(([paths]) => overridden(paths));
  const properties = !floating || props.section === "properties";
  const canPosition = !page || (multi && !!props.alignment?.count);
  const position = canPosition && (!floating || props.section === "position");
  const hasGeometry = sameKind && !page;
  const hasTemplate = !multi && (layer.kind === "text" || layer.kind === "barcode");
  const selectionName = multi ? t("{{count}} layer", { count: props.others!.length + 1 }) : layer.name;
  const propertiesLabel = `${selectionName}: ${t("Layer properties")}`;
  const content = props.content !== undefined && !multi && !editOnLabel;
  const showBody = maskControls || properties || position || stalePosition || content || !!props.offVariant || (!multi && props.pastDie);
  const editButton = editOnLabel && (
    <Button id={contentId} variant="ghost" size={floating ? "icon-lg" : "icon-sm"} className={cn(!floating && "touch:mr-auto")}
      aria-label={editLabel} aria-describedby={props.error ? `${contentId}-error` : undefined} title={editLabel} onClick={() => {
        if (editOnLabel()) return;
        if (floating && position) props.onSection?.(null);
        setEditHere(true);
      }}>
      <Type aria-hidden="true" />
    </Button>
  );

  // Status for what the toolbar holds, which the hidden panel can't show:
  // the T button's value (the field itself is on the label) and the
  // toolbar's Module width. A line of its own under the controls; inline-size
  // containment keeps a long message from widening the toolbar.
  const valueError = editOnLabel && props.error && (
    <p id={`${contentId}-error`} role="alert" className="basis-full px-1 text-xs text-destructive-text contain-inline-size">{props.error}</p>
  );
  const moduleWarning = floating && hasGeometry && layer.kind === "barcode" && minModuleWarning(layer.symbology, layer.moduleW);

  // The section toggles are disclosures: aria-expanded carries their state,
  // so aria-pressed is dropped and the pressed look keys off data-pressed.
  const disclosure = "data-pressed:bg-foreground/15 data-pressed:inset-ring data-pressed:inset-ring-foreground/40 data-pressed:hover:bg-foreground/15";
  const toolbar = props.anchor && (
    <div data-slot="inspector-tools"
      className="pointer-events-auto flex shrink-0 flex-wrap items-center gap-1 rounded-xl border bg-popover p-1.5 shadow-lg">
      <FloatingInspectorGrip anchor={props.anchor} />
      {editButton}
      {hasGeometry && <InspectorQuickTools layer={layer} fontFamily={props.fontFamily} {...ctx} />}
      {hasInk && <InspectorInk layer={layer} rasterArt={props.rasterArt} {...ctx} />}
      <div className="ml-auto flex min-w-0 items-center gap-1 border-l pl-1.5">
        {canPosition && (
          <Toggle variant="format" size="icon" aria-label={t("Position")} title={t("Position")} className={disclosure}
            aria-expanded={position} aria-pressed={undefined} aria-controls={`${layer.id}-position`} pressed={position}
            onPressedChange={(open) => props.onSection?.(open ? "position" : null)}>
            <Move aria-hidden="true" />
          </Toggle>
        )}
        <Toggle variant="format" size={multi ? "sm" : "icon"} aria-label={propertiesLabel} title={propertiesLabel}
          // Multi keeps sm's padding for its count, at Position's 30px and 16px icon.
          className={cn(disclosure, multi && "h-[30px] touch:min-h-tap [&_svg:not([class*='size-'])]:size-[16px]")}
          aria-expanded={properties} aria-pressed={undefined} pressed={properties}
          aria-controls={[
            `${layer.id}-actions`, hasGeometry && `${layer.id}-properties`, hasTemplate && `${layer.id}-template`,
          ].filter(Boolean).join(" ")}
          onPressedChange={(open) => props.onSection?.(open ? "properties" : null)}>
          <SlidersHorizontal data-icon={multi ? "inline-start" : undefined} aria-hidden="true" />
          {multi && <span className="max-w-32 truncate">{selectionName}</span>}
        </Toggle>
      </div>
      {valueError}
      {moduleWarning && <p className="basis-full px-1 text-[11px] text-warning-text contain-inline-size">{moduleWarning}</p>}
    </div>
  );

  // Keep the fields mounted across layout switches so half-typed drafts survive.
  const body = (
    <div hidden={!showBody} className={cn("flex min-w-0 flex-col gap-2 px-4 py-3", floating &&
      "pointer-events-auto min-h-0 max-h-[min(50dvh,var(--inspector-body-height,50dvh))] w-[min(340px,var(--inspector-max-width,90vw))] self-end overflow-y-auto overscroll-contain rounded-xl border bg-popover shadow-lg",
      floating && position && "w-[min(400px,var(--inspector-max-width,90vw))] px-3 py-1.5")}>
      <div id={`${layer.id}-actions`} role="group" aria-label={t("Layer actions")}
        hidden={!properties} className="group/reset flex flex-wrap items-center gap-2">
        {!floating && editButton}
        {multi || props.readOnlyName ? (
          <h2 id={`${layer.id}-name`} className="flex-1 truncate text-xs font-medium">
            {selectionName}
          </h2>
        ) : <Input
          // Also names the inspector dialog (App.tsx, #616).
          id={`${layer.id}-name`}
          aria-label={t("Layer name")}
          className="h-7 min-w-24 flex-1 text-xs font-medium touch:order-last touch:basis-full"
          value={nameDraft ?? layer.name}
          data-draft={nameDraft !== null ? "" : undefined}
          aria-invalid={nameError || undefined}
          aria-describedby={nameError ? `${layer.id}-name-error` : undefined}
          onFocus={() => props.onSection?.("properties")}
          onChange={(e) => setNameDraft(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" || e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (e.key === "Enter") commitName();
              else setNameDraft(null);
            }
          }}
        />}
        {!multi && !props.readOnlyName && badge(["name"], "Layer name")}
        {/* The selection's actions, with the Layers row's icons: they stay
            reachable with the sidebar hidden (⌘B). Page art has no lock — it
            can't be dragged, so locking it would do nothing. */}
        <Button variant="ghost" size="icon-sm" aria-label={t("Enabled")} aria-pressed={enabled}
          title={enabled ? t("Hide from preview and exports") : t("Show in preview and exports")}
          onClick={() => set({ enabled: !enabled })}>
          {enabled ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
        </Button>
        {mixedMark(["enabled"], "Enabled")}
        {!page && <>
          {/* The lock is canvas-only (editGestures): typed X/Y still move it. */}
          <Button variant="ghost" size="icon-sm" aria-label={t("Locked")} aria-pressed={!!layer.locked}
            title={t("Locked on canvas: drag, resize and nudge are off. Typed values still apply.")} onClick={() => set({ locked: !layer.locked })}>
            {layer.locked ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}
          </Button>
          {mixedMark(["locked"], "Locked")}
        </>}
        {printMask && !multi && props.onDuplicateMask && (
          <Button variant="ghost" size="icon-sm" aria-label={t("Duplicate mask")} title={t("Duplicate mask")}
            onClick={props.onDuplicateMask}>
            <Copy aria-hidden="true" />
          </Button>
        )}
        {props.onRemove && (
          <Button variant="ghost" size="icon-sm" aria-label={t("Remove layer")} title={t("Remove layer")}
            className="hover:text-destructive-text" onClick={props.onRemove}>
            <Trash2 aria-hidden="true" />
          </Button>
        )}
        {props.showCloseButton && (
          <SheetClose render={<Button variant="ghost" size="icon-sm" aria-label={t("Close inspector")} />}>
            <XIcon className="size-4.5" aria-hidden="true" />
          </SheetClose>
        )}
      </div>
      {nameError && <p id={`${layer.id}-name-error`} role="alert" hidden={!properties} className="text-xs text-destructive-text">
        {t("Layer name cannot be empty.")}
      </p>}
      {props.inspection && props.offVariant === undefined && (
        <div hidden={!properties} className="pt-1">
          <LayerInspectorSources document={props.inspection} layer={layer} unit={ctx.unit}
            layerNames={props.layerNames} onReset={onReset} />
        </div>
      )}
      {!floating && valueError}
      {multi && <p hidden={!properties} className="pt-1 text-xs text-muted-foreground">
        {t("Only shared properties are shown. Select one layer to edit its content and template settings.")}
      </p>}
      {!multi && !enabled && props.offVariant === undefined && (
        <div hidden={!properties} className="flex flex-wrap items-center gap-1 pt-1">
          <p className="text-xs text-muted-foreground">{t("This layer is hidden from preview and exports.")}</p>
          <Button variant="link" size="sm" onClick={() => set({ enabled: true })}>{t("Show in preview and exports")}</Button>
        </div>
      )}
      {props.offVariant !== undefined && (
        <p className="text-[11px] text-muted-foreground">
          {t("From {{variant}}. Turn on this variant to edit the layer.", { variant: props.offVariant })}
        </p>
      )}

      {content && <div hidden={floating && position} className={cn(properties && "pt-2")}>{props.content}</div>}

      {!multi && props.pastDie && (
        <div className="flex flex-wrap items-center gap-1 pt-1">
          <p className="text-xs text-destructive-text">{t("Runs past the label edge")}</p>
          {!page && (floating && props.onSection
            ? <Button variant="link" size="sm" onClick={() => props.onSection?.("position")}>{t("Position")}</Button>
            : <p className="text-xs text-muted-foreground">{t("Use Position to move the layer inside the label.")}</p>)}
        </div>
      )}
      {maskControls && layer.kind === "image" && <PrintMaskControls layer={layer} {...ctx} />}
      {hasGeometry && (
        <div id={`${layer.id}-properties`} hidden={!properties} className={cn(floating && "mt-2 border-t pt-2")}>
          {layer.kind === "text" && <TextGeometry layer={layer} showLayout={properties && !multi} fontFamily={props.fontFamily} {...ctx}
            showHeadingScale={multi || layer.headerScale !== undefined || overridden(["headerScale"]) || layer.lines.some((line) => line.header)} />}
          {layer.kind === "image" && <ImageGeometry layer={layer} rasterArt={props.rasterArt && !hasMaskPeer} {...ctx} />}
          {layer.kind === "barcode" && <BarcodeGeometry layer={layer} {...ctx} />}
          {layer.kind === "qr" && <QrGeometry layer={layer} {...ctx} />}
        </div>
      )}
      {stalePosition && (
        <div className="group/reset flex items-center justify-between gap-2 pt-2">
          <p className="text-[11px] text-muted-foreground">{t("Unused position override")}</p>
          <span className="flex items-center">
            {STALE_POSITION.map(([paths, label]) =>
              <Badge key={label} paths={paths} overridden={props.overridden} label={label} onReset={props.onReset} />)}
          </span>
        </div>
      )}
      {canPosition && (
        <div id={`${layer.id}-position`} hidden={!position}>
          {!page && <Position layer={layer} layerNames={props.layerNames} onUnbind={props.onUnbind && onUnbind} onBind={props.onBind && onBind}
            onPickGuide={props.onPickGuide && onPickGuide} onResetGuide={props.onResetGuide && onResetGuide} onDetachGuide={props.onDetachGuide && onDetachGuide} multi={multi} {...ctx} />}
          {props.alignment && <InspectorAlignment {...props.alignment} />}
        </div>
      )}
      {!floating && hasInk && <InspectorInk layer={layer} rasterArt={props.rasterArt} {...ctx} />}
      {hasTemplate && (
        <details id={`${layer.id}-template`} hidden={!properties} className={floating ? "mt-2" : "mt-7"}>
          <summary className="cursor-pointer rounded py-1 text-xs font-medium touch:min-h-tap touch:py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40">
            {t("Template field settings")}
          </summary>
          <div className="flex flex-col gap-3 pt-2">
            {layer.kind === "text" ? <FillContract layer={layer} {...ctx} /> : <Vocabulary layer={layer} {...ctx} />}
          </div>
        </details>
      )}
    </div>
  );

  return (
    <div className={cn(floating && "flex min-h-0 flex-col gap-2 group-data-[placement=above]/inspector:flex-col-reverse")}>
      {toolbar}
      {body}
    </div>
  );
}

/** Beside a control the selected layers differ on (model/multiEdit.ts's
 *  isMixed): a click sets the shown value on all of them. Sits in the badge
 *  slot, so every control gets it without a prop of its own. */
function MixedMark(props: { label: string; onMatch: () => void }) {
  const { t } = useTranslation();
  const title = t("Selected layers differ. Click to set {{label}} on all of them.", { label: t(props.label) });
  return (
    <button
      type="button" data-mixed="" title={title} aria-label={title} onClick={props.onMatch}
      className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent touch:size-tap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <EqualNot aria-hidden="true" className="size-3" />
    </button>
  );
}
