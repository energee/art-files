// LayerInspectorSections.tsx — the inspector's per-kind sections: Position
// (guides, binding, rotation), the text/image/barcode/QR geometry and
// typography. The ink controls live in InspectorInk. Each writes only
// through `set` with a minimal patch (LayerInspector.tsx's header). Split out
// of LayerInspector.tsx (#433). Each is memoized on the part of the layer it
// reads, so typing or dragging re-renders only the sections it changes (#715).
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "@/i18n";
import { Anchor, ChevronDownIcon, Link2, Link2Off, RotateCcw, XIcon } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { bindingOf, uppercaseOf } from "@/model/layers";
import { layerTarget, type GuideTarget } from "@/model/guideAnchor";
import { SHIPPED_BLEED_IN } from "@/layout";
import { lengthLabel, type LengthUnit } from "@/rulers";
import type {
  BindingSide, BarcodeLayer, ImageLayer, Layer, QrLayer, Symbology, TextLayer,
} from "@/model/layers";
import { DEFAULT_EC_LEVEL } from "@/qr";
import { minModuleWarning } from "@/model/fields";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Command, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Toggle } from "@/components/ui/toggle";
import { BadgeSlot, ScrubField } from "./ScrubField";
import { CharacterHeight } from "./CharacterHeight";
import { FONT_FAMILIES, fontFamily, fontFamilyOf, type FontFamilyId, type ImportedFontId } from "@/fontCatalog";
import { importedFamilies, labelFontCss, loadLabelFaces, registerImportedFont } from "@/fonts";
import { readImportedFont } from "@/fontImport";
import type { ImportedFont } from "@/labelfile";
import { importSystemFamily, listSystemFonts, type SystemFamily } from "@/systemFonts";
import { fileAsset, openThrough, readTarget } from "@/files";
import { fontFilter, fontTypes } from "@/filePickers";
import { notify } from "@/notify";
import { cn, errMsg } from "@/lib/utils";
import { COARSE, useMedia } from "@/usePhoneLayout";
import {
  BlankableField, DimensionField, Field, FieldPair, Heading, PT, Segmented, SelectField, SwitchRow,
  ignoringContent, ignoringContentAndPlacement, useInspectorOptions, type Ctx,
} from "./LayerInspectorControls";

export const Position = memo(function Position(props: Ctx & {
  layer: Layer; layerNames: readonly { id: string; name: string }[]; onUnbind: () => void; onBind?: (to: string, side: BindingSide) => void;
  onPickGuide?: () => void;
  onDetachGuide?: (axis: "x" | "y") => void;
  /** Several layers are selected: a binding is one layer's, so its rows and
   *  the Bind button are hidden. */
  multi?: boolean;
}) {
  const { layer, set, badge } = props;
  const { t } = useTranslation();
  const xTarget = layerTarget(layer, "x");
  const yTarget = layerTarget(layer, "y");
  const id = layer.id;
  const y = layer.y;
  const binding = bindingOf(layer);
  const horizontal = binding?.side === "left" || binding?.side === "right";
  const others = props.layerNames.filter((n) => n.id !== id);
  const nameOf = (lid: string) => props.layerNames.find((n) => n.id === lid)?.name ?? lid;
  // A binding owns one axis; the other takes the row alone.
  const showX = !horizontal;
  const showY = (!binding || horizontal) && typeof y === "number";
  const pair = (a: ReactNode, b: ReactNode) =>
    a && b ? <FieldPair>{a}{b}</FieldPair> : a || b;
  const xField = showX && (
    <DimensionField badge={badge(["x"], "X")}
      id={`${id}-x`} label={xTarget ? t("X offset") : "X"} unit={props.unit} value={layer.x}
      min={-2000} max={2000} {...PT} compact
      onChange={(x) => set({ x })}
    />
  );
  const yField = showY && (
    <DimensionField badge={badge(["y"], "Y")}
      id={`${id}-y`} label={yTarget ? t("Y offset") : "Y"} unit={props.unit} value={y}
      min={-2000} max={2000} {...PT} compact
      onChange={(v) => set({ y: v })}
    />
  );
  const compact = props.floating;
  const actionSize = compact ? "icon-lg" : "sm";
  const actionClass = compact ? "size-[30px] touch:size-tap" : "min-w-fit flex-1";
  const actionLabel = (label: string) => <span className={compact ? "sr-only" : undefined}>{label}</span>;
  const xBadge = showX && badge(["guideX", "anchor"], t("Horizontal guide"));
  const yBadge = showY && badge(["guideY", "vAnchor"], t("Vertical guide"));
  // Image layers are the one kind no backend rotates: raster art places as
  // a bare rect with no transform, so honoring it would mean adding one to
  // all three backends. Hide the control rather than ship a toggle that
  // silently does nothing.
  const rotation = layer.kind !== "image" && (
    <div className="group/reset flex flex-1 items-center gap-1.5 [&>span:empty]:hidden">
      <BadgeSlot badge={badge(["rotation"], t("Rotation"))} />
      <Toggle
        size={compact ? "icon" : "sm"} variant="format" className={cn("border border-input", actionClass)}
        pressed={layer.rotation === 90}
        onPressedChange={(on) => set({ rotation: on ? 90 : 0 })}
        aria-label={t("Rotate 90°")}
        title={t("Rotate 90° counter-clockwise (reads bottom to top)")}
      >
        <RotateCcw aria-hidden="true" /> {actionLabel(t("Rotate 90°"))}
      </Toggle>
    </div>
  );
  const bind = !binding && !props.multi && (
    <DropdownMenu>
      <DropdownMenuTrigger render={
        <Button variant="outline" size={actionSize} className={actionClass} aria-label={t("Bind to layer…")} title={t("Bind to layer…")}
          disabled={!props.onBind || others.length === 0}>
          <Link2 aria-hidden="true" /> {actionLabel(t("Bind to layer…"))}
        </Button>
      } />
      <DropdownMenuContent align="start">
        {others.map((n) => (
          <DropdownMenuSub key={n.id}>
            <DropdownMenuSubTrigger aria-label={t("Bind to {{name}}", { name: n.name })}>{n.name}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {(["top", "left", "right", "bottom"] as const).map((side) => (
                <DropdownMenuItem key={side} aria-label={t("Bind to {{side}} of {{name}}", { side: t(side), name: n.name })}
                  className="text-xs" onClick={() => props.onBind?.(n.id, side)}>
                  {t(side)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <div className="flex flex-col gap-2">
      {!props.floating && <Heading>{t("Position")}</Heading>}
      <div className={compact ? "flex flex-wrap items-center gap-2" : "contents"}>
        <div className={compact ? "min-w-0 flex-1 basis-72 touch:basis-full" : "contents"}>
          {pair(xField, yField)}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="group/reset flex flex-1 items-center gap-1.5 [&>span:empty]:hidden">
            <Button size={actionSize} className={actionClass} title={t("Anchor to guide")} disabled={!props.onPickGuide} onClick={props.onPickGuide}>
              <Anchor aria-hidden="true" /> {actionLabel(t("Anchor to guide"))}
            </Button>
            <BadgeSlot badge={<>{!xTarget && xBadge}{!yTarget && yBadge}</>} />
          </div>
          {rotation}
          {bind}
        </div>
      </div>
      {showX && xTarget && <GuideRelationship target={xTarget} unit={props.unit} badge={xBadge}
        offset={layer.x} onResetOffset={() => set({ x: 0 })} onDetach={props.onDetachGuide} />}
      {showY && typeof y === "number" && yTarget && <GuideRelationship target={yTarget} unit={props.unit} badge={yBadge}
        offset={y} onResetOffset={() => set({ y: 0 })} onDetach={props.onDetachGuide} />}
      {binding && !props.multi && (
        <>
          <Field label={t("Bound to")} badge={badge(["binding", "y"], t("Binding"))}>
            <span className="flex items-center gap-1 text-xs font-medium">
              <Link2 className="size-3 text-muted-foreground" aria-hidden="true" />{nameOf(binding.to)}
            </span>
          </Field>
          <Field label={t("Side")}>
            <Select value={binding.side} onValueChange={(side) => {
              if (side === "top" || side === "left" || side === "right" || side === "bottom") props.onBind?.(binding.to, side);
            }}>
              <SelectTrigger size="sm" aria-label={t("Binding side")} className="h-6 text-xs"><SelectValue>{t(binding.side[0].toUpperCase() + binding.side.slice(1))}</SelectValue></SelectTrigger>
              <SelectContent>
                {(["top", "left", "right", "bottom"] as const).map((side) =>
                  <SelectItem key={side} value={side}>{t(side[0].toUpperCase() + side.slice(1))}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <DimensionField badge={badge(["binding", "y"], t("Gap"))} id={`${id}-gap`} label={t("Gap")} unit={props.unit} value={binding.gap}
            min={-500} max={500} {...PT}
            onChange={(gap) => layer.binding
              ? set({ binding: { ...binding, gap } })
              : set({ y: { below: binding.to, gap } })} />
          <Button variant="outline" size="xs" className="w-full" aria-label={t("Unbind")} onClick={props.onUnbind}>
            <Link2Off data-icon="inline-start" aria-hidden="true" /> {t("Unbind")}
          </Button>
        </>
      )}
    </div>
  );
}, ignoringContent);

const GUIDE_EDGE_NAMES = {
  left: "Left edge", center: "Horizontal center", right: "Right edge",
  top: "Top edge", middle: "Vertical center", bottom: "Bottom edge",
} as const;
const GUIDE_LINE_NAMES = {
  left: "Left guide", center: "Center guide", right: "Right guide",
  top: "Top guide", middle: "Middle guide", bottom: "Bottom guide",
} as const;

/** The guide relationship is separate from the offset and its source resets. */
function GuideRelationship(props: {
  target: GuideTarget; unit: LengthUnit; badge: ReactNode; offset: number;
  onResetOffset: () => void; onDetach?: (axis: "x" | "y") => void;
}) {
  const { t } = useTranslation();
  const { target } = props;
  const axis = target.axis.toUpperCase();
  const guide = typeof target.line === "string" ? t(GUIDE_LINE_NAMES[target.line]) : t(
    target.axis === "x" ? "Vertical guide at {{position}}" : "Horizontal guide at {{position}}",
    { position: lengthLabel(target.line.point - SHIPPED_BLEED_IN * 72, props.unit) },
  );
  const relationship = t("{{axis}}: {{edge}} to {{guide}}", {
    axis, edge: t(GUIDE_EDGE_NAMES[target.edge]), guide,
  });
  const reset = t("Reset {{axis}} offset to zero", { axis });
  const detach = t("Detach {{axis}} from guide", { axis });
  return (
    <div className="group/reset flex items-center gap-1.5">
      <span className="min-w-0 flex-1 text-xs text-pretty text-muted-foreground">{relationship}</span>
      <BadgeSlot badge={props.badge} />
      <Button variant="ghost" size="xs" aria-label={reset} title={reset}
        disabled={props.offset === 0} onClick={props.onResetOffset}>
        {t("Reset")}
      </Button>
      <Button variant="ghost" size="icon-xs" aria-label={detach} title={detach}
        disabled={!props.onDetach} onClick={() => props.onDetach?.(target.axis)}>
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

type TextProps = Ctx & { layer: TextLayer; fontFamily?: string };

/** Typography's rows around CharacterHeight, the one row that follows the
 *  text being typed: it stays out of the memoized halves so they can skip. */
export function TextGeometry(props: TextProps & { showHeadingScale: boolean }) {
  const { layer, set } = props;
  const setSize = useCallback((size: number) => set({ size }), [set]);
  return (
    <div className="space-y-1.5">
      {!props.floating && <TextFace {...props} />}
      <CharacterHeight key={layer.fontFamily ?? props.fontFamily} layer={layer}
        family={fontFamilyOf({ fontFamily: layer.fontFamily ?? props.fontFamily }, importedFamilies())}
        onChange={setSize} />
      <TextSetting {...props} />
    </div>
  );
}

/** One toast for Import Font…'s refusals, so a retry replaces the last. */
const FONT_IMPORT_TOAST = "font-import-error";

/** The Font list matches what you type against each row's shown name only
 *  (its keywords), never its value (a family id). */
const matchName = (_value: string, search: string, keywords?: string[]) =>
  keywords?.some((k) => k.toLowerCase().includes(search.trim().toLowerCase())) ? 1 : 0;

/** The Font control: a searchable list opened from the Font field. Rows:
 *  Default (the master's family), the bundled families, every imported
 *  family registered this session (the registry is shared by tabs; a save
 *  carries only the fonts its layers use), Import Font…, and on desktop a
 *  System Fonts group of installed families, listed when the list first
 *  opens. Picking a system family imports it into the file like Import Font…. */
export function InspectorFontPicker(props: Pick<TextProps, "layer" | "set" | "fontFamily"> & {
  quick?: boolean; inlineEditor?: boolean; onPickerClose?: () => void;
}) {
  const { layer, set } = props;
  const { t } = useTranslation();
  const coarse = useMedia(COARSE);
  const fontInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const desktop = isTauri();
  const [system, setSystem] = useState<SystemFamily[]>([]);
  // Registered imported families, so an imported font shows its own name.
  const imported = importedFamilies();
  const inheritedFamily = fontFamilyOf(props, imported);
  const selectedFamily = fontFamilyOf({ fontFamily: layer.fontFamily ?? props.fontFamily }, imported);
  const inheritedName = fontFamily(inheritedFamily, imported).label;
  const defaultFont = t("Default ({{font}})", { font: inheritedName });
  const current = layer.fontFamily ?? "inherit";
  let shownName = props.quick ? inheritedName : defaultFont;
  if (layer.fontFamily) shownName = fontFamily(layer.fontFamily, imported).label;

  // The installed families, scanned once a session (systemFonts.ts). Until
  // they arrive the group is simply absent; a failed scan leaves it absent
  // and the next open tries again.
  useEffect(() => {
    if (!open || !desktop) return;
    let live = true;
    listSystemFonts().then((families) => { if (live) setSystem(families); }, () => {});
    return () => { live = false; };
  }, [open, desktop]);

  // Each row draws its name in its own font: register the bundled and
  // imported faces when the list opens (a family a layer already uses is
  // registered; the rest load here, once a session). Until a face arrives
  // its row shows in the interface font.
  useEffect(() => {
    if (!open) return;
    for (const family of [...Object.keys(FONT_FAMILIES), ...importedFamilies().keys()])
      loadLabelFaces(family as FontFamilyId).catch(() => {});
  }, [open]);

  /** Register a read font and set it as one patch (with several layers
   *  selected, the parent writes it to each text layer in one undo step).
   *  Any refusal is an error toast; the layer keeps its font. */
  const refuse = (err: unknown) =>
    notify.error(t("Could not import font: {{error}}", { error: errMsg(err) }), { id: FONT_IMPORT_TOAST });
  async function applyFont(read: Promise<{ id: ImportedFontId; font: ImportedFont }>) {
    try {
      const { id: fontId, font } = await read;
      await registerImportedFont(fontId, font);
      set({ fontFamily: fontId });
    } catch (err) {
      refuse(err);
    }
  }
  /** Import Font…: the native dialog on desktop, the browser's picker, or
   *  the hidden input where the browser has none. A cancel does nothing. */
  async function pickFont() {
    try {
      const targets = await openThrough({ filter: fontFilter(), types: fontTypes(), multiple: true });
      if (targets === undefined) fontInput.current?.click();
      else if (targets) await applyFont(Promise.all(targets.map(readTarget)).then(readImportedFont));
    } catch (err) {
      refuse(err); // the picker itself failed
    }
  }
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) props.onPickerClose?.();
  };
  /** One row; picking it closes the list, then runs `pick`. `font` is the
   *  CSS font-family its name is drawn in, when it names a font. */
  const row = (value: string, label: string, pick: () => void, font?: string) => (
    <CommandItem key={value} value={value} keywords={[label]} data-checked={value === current}
      onSelect={() => {
        changeOpen(false);
        // A multi-selection may need the primary layer's font on its peers.
        if (!props.inlineEditor || value !== current) pick();
      }}>
      {/* The row's line keeps the interface font's height; the name sits on
          its baseline with no line height of its own, so a font declaring a
          huge ascent (STIX Size: 2.6 em) can't push it out of the row. */}
      <span className="truncate" title={label}>
        {font ? <span style={{ fontFamily: font, lineHeight: 0 }}>{label}</span> : label}
      </span>
    </CommandItem>
  );
  const setFont = (value: FontFamilyId | undefined) => () => set({ fontFamily: value });
  return (
    <>
        <Popover open={open} onOpenChange={changeOpen}>
          <PopoverTrigger render={
            <Button type="button" variant={props.quick ? "ghost" : "outline"} size="sm"
              id={props.quick && !props.inlineEditor ? `quick-${layer.id}-font` : undefined}
              aria-label={props.quick ? t("Quick {{control}}", { control: t("Font") }) : t("Font")}
              className={cn("h-7 justify-between px-2.5", props.quick ? "min-w-16 max-w-40 flex-1" : "w-40 text-xs font-normal")} />
          }>
            <span data-slot="font-value" className="truncate"
              style={props.quick ? { fontFamily: labelFontCss(selectedFamily) } : undefined}>
              {shownName}
            </span>
            <ChevronDownIcon data-icon="inline-end" aria-hidden="true" />
          </PopoverTrigger>
          {/* Sized to the longest name, at least the field's width; a name
              past max-w-80 truncates and keeps its full text as a title.
              A touch open leaves focus alone, so no keyboard covers the list. */}
          <PopoverContent align="start" initialFocus={(openType) => openType !== "touch"}
            data-slot={props.inlineEditor ? "inline-font-list" : "popover-content"}
            finalFocus={props.onPickerClose ? false : undefined}
            className="w-auto min-w-(--anchor-width) max-w-80 gap-0 p-0">
            <Command filter={matchName}>
              <CommandInput placeholder={t("Search fonts")} />
              <CommandList>
                <CommandGroup>
                  {row("inherit", defaultFont, setFont(undefined), labelFontCss(inheritedFamily))}
                  {Object.entries(FONT_FAMILIES).map(([value, font]) =>
                    row(value, font.label, setFont(value as FontFamilyId), labelFontCss(value as FontFamilyId)))}
                  {[...imported].map(([value, font]) => row(value, font.label, setFont(value), labelFontCss(value)))}
                </CommandGroup>
                <CommandSeparator />
                <CommandGroup>
                  {row("import-font", t("Import Font…"), () => void pickFont())}
                </CommandGroup>
                {desktop && system.length > 0 && (
                  <>
                    <CommandSeparator />
                    <CommandGroup heading={t("System Fonts")}>
                      {/* An installed font draws by its own name; the
                          interface font stands in if the webview has none. */}
                      {system.map((family) => row(`system:${family.family}`, family.family,
                        () => void applyFont(importSystemFamily(family)), `${JSON.stringify(family.family)}, system-ui, sans-serif`))}
                    </CommandGroup>
                  </>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {/* Import Font…'s fallback where the browser has no open picker. No
            `accept` on a touch screen, where a phone's picker can grey out a
            font it has no type for; readImportedFont refuses a wrong file. */}
        <input ref={fontInput} type="file" multiple accept={coarse ? undefined : ".ttf,.otf"} hidden
          onChange={(e) => {
            const files = [...e.target.files ?? []];
            e.target.value = "";
            if (files.length) void applyFont(Promise.all(files.map(fileAsset)).then(readImportedFont));
          }} />
    </>
  );
}

const TextFace = memo(function TextFace(props: TextProps) {
  const { layer, set, badge } = props;
  const { t } = useTranslation();
  return (
    <>
      <Heading>{t("Typography")}</Heading>
      <Field label={t("Font")} badge={badge(["fontFamily"], t("Font"))}>
        <InspectorFontPicker layer={layer} set={set} fontFamily={props.fontFamily} />
      </Field>
      <ScrubField badge={badge(["size"], t("Size"))}
        id={`${layer.id}-size`} label={t("Size")} unit="pt" unitTitle={t("Type size is always points")} value={layer.size}
        min={1} max={300} {...PT}
        onChange={(size) => set({ size })}
      />
    </>
  );
}, ignoringContentAndPlacement);

const TextSetting = memo(function TextSetting(props: TextProps & { showHeadingScale: boolean }) {
  const { layer, set, badge } = props;
  const { t } = useTranslation();
  const { aligns } = useInspectorOptions();
  const id = layer.id;
  return (
    <>
      {!props.floating && (
        <Segmented label={t("Align")} value={layer.align} options={aligns}
          badge={badge(["align"], t("Align"))} onChange={(align) => set({ align })} />
      )}
      <FieldPair>
        <BlankableField
          id={`${id}-width`} label={t("Wrap width")} unit={props.unit} key={props.unit} placeholder={t("none")}
          value={layer.width} min={1} max={2000} {...PT}
          badge={badge(["width"], t("Wrap width"))}
          onChange={(width) => set({ width })}
        />
        <ScrubField badge={badge(["leading"], t("Leading"))}
          id={`${id}-leading`} label={t("Line spacing")} unit="×"
          value={layer.leading ?? 1.2} min={0.5} max={4} step={0.01} dragStep={0.05}
          onChange={(leading) => set({ leading })}
        />
      </FieldPair>
      <FieldPair>
        <ScrubField badge={badge(["style.letterSpacing"], t("Letter Spacing"))}
          id={`${id}-tracking`} label={t("Letter spacing")} unit="pt"
          unitTitle={t("Letter spacing is always points")}
          value={layer.style.letterSpacing ?? 0} min={-2} max={20} step={0.01} dragStep={0.1}
          onChange={(letterSpacing) => set({ style: { letterSpacing } })}
        />
        {/* Display only: keep the typed case for references such as {name|slug}. */}
        <SwitchRow
          label={t("Uppercase")} checked={uppercaseOf(layer)}
          badge={badge(["style.uppercase", "uppercase"], t("Uppercase"))}
          onChange={(uppercase) => set({ style: { uppercase } })}
        />
      </FieldPair>
      {props.showHeadingScale && (
        <ScrubField badge={badge(["headerScale"], t("Header scale"))}
          id={`${id}-header-scale`} label={t("Heading scale")} unit="×"
          value={layer.headerScale ?? 1} min={0.5} max={4} step={0.01} dragStep={0.05}
          onChange={(headerScale) => set({ headerScale })}
        />
      )}
    </>
  );
}, ignoringContentAndPlacement);

/** Mask operations stay visible even when the floating properties panel is closed. */
export const PrintMaskControls = memo(function PrintMaskControls(props: Ctx & { layer: ImageLayer }) {
  const { layer, set, badge } = props;
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5">
      <SelectField id={`${layer.id}-mask-effect`} label={t("Effect")} stacked
        badge={badge(["maskEffect"], t("Effect"))} value={layer.maskEffect ?? "metallic"}
        items={[
          { value: "metallic" as const, label: t("Reveal metallic") },
          { value: "white" as const, label: t("Add white ink") },
        ]}
        onChange={(maskEffect) => set({ maskEffect })} />
      <SwitchRow label={t("Invert mask")} checked={!!layer.invertMask}
        badge={badge(["invertMask"], t("Invert mask"))}
        onChange={(invertMask) => set({ invertMask })} />
    </div>
  );
}, ignoringContentAndPlacement);

export const ImageGeometry = memo(function ImageGeometry(props: Ctx & { layer: ImageLayer; rasterArt?: boolean }) {
  const { layer, set, badge } = props;
  const { t } = useTranslation();
  const { fits } = useInspectorOptions();
  const id = layer.id;
  const page = layer.role === "background" || layer.role === "mask";
  const fit = (
    <SelectField id={`${id}-fit`} label={t("Fit")} ariaLabel={t("Fit")} badge={badge(["fit"], t("Fit"))}
        items={fits} value={layer.fit ?? "contain"} onChange={(v) => set({ fit: v as ImageLayer["fit"] })} />
  );
  // The page art (texture, metallic mask) always covers the whole page, so it
  // has no geometry to edit — not even Fit.
  if (page) return null;
  return (
    <div className="space-y-1.5">
      {!props.floating && <Heading>{layer.role === "printMask" ? t("Mask") : t("Image")}</Heading>}
      <FieldPair>
        <DimensionField badge={badge(["w"], t("Width"))}
          id={`${id}-w`} label={t("Width")} unit={props.unit} value={layer.w}
          min={1} max={2000} {...PT}
          onChange={(w) => set({ w })}
        />
        <BlankableField
          id={`${id}-h`} label={t("Height")} unit={props.unit} key={props.unit} placeholder={t("auto")}
          value={layer.h} min={1} max={2000} {...PT}
          badge={badge(["h"], t("Height"))}
          onChange={(h) => set({ h })}
        />
      </FieldPair>
      {!props.floating && layer.role !== "printMask" && fit}
      {/* Raster only: an SVG already takes the fill, so the switch would do
          nothing there. */}
      {props.rasterArt && layer.role !== "printMask" && (
        <SwitchRow
          label={t("Tint raster")} checked={!!layer.tintRaster}
          badge={badge(["tintRaster"], t("Tint raster"))}
          onChange={(tintRaster) => set({ tintRaster })}
        />
      )}
    </div>
  );
}, ignoringContentAndPlacement);

export const BarcodeGeometry = memo(function BarcodeGeometry(props: Ctx & { layer: BarcodeLayer }) {
  const { layer, set, badge } = props;
  const { t } = useTranslation();
  const { symbologies } = useInspectorOptions();
  const id = layer.id;
  const warning = minModuleWarning(layer.symbology, layer.moduleW);
  return (
    <div className="space-y-1.5">
      {!props.floating && <Heading>{t("Barcode")}</Heading>}
      <SelectField id={`${id}-symbology`} label={t("Symbology")} ariaLabel={t("Symbology")} badge={badge(["symbology"], t("Symbology"))}
        items={symbologies} value={layer.symbology} onChange={(v) => set({ symbology: v as Symbology })} />
      {/* min > 0: a typed zero would collapse the symbol to nothing rather
          than reading as "very narrow". */}
      {!props.floating && <DimensionField badge={badge(["moduleW"], t("Module width"))}
        id={`${id}-modulew`} label={t("Module width")} unit={props.unit} value={layer.moduleW}
        min={0.01} max={10} step={0.01} dragStep={0.05}
        onChange={(moduleW) => set({ moduleW })} />}
      {warning && <p className="text-[11px] text-warning-text">{warning}</p>}
      <DimensionField badge={badge(["h"], t("Height"))}
        id={`${id}-h`} label={t("Height")} unit={props.unit} value={layer.h}
        min={1} max={300} {...PT}
        onChange={(h) => set({ h })}
      />
      <SwitchRow
        label={t("Show digits")} checked={layer.showDigits ?? true}
        badge={badge(["showDigits"], t("Show digits"))}
        onChange={(showDigits) => set({ showDigits })}
      />
    </div>
  );
}, ignoringContentAndPlacement);

export const QrGeometry = memo(function QrGeometry(props: Ctx & { layer: QrLayer }) {
  const { layer, set, badge } = props;
  const { t } = useTranslation();
  const { qrStyles, ecLevels } = useInspectorOptions();
  const id = layer.id;
  return (
    <div className="space-y-1.5">
      {!props.floating && <>
        <Heading>{t("QR")}</Heading>
        <DimensionField badge={badge(["size"], t("Size"))}
          id={`${id}-size`} label={t("Size")} unit={props.unit} value={layer.size}
          min={1} max={300} {...PT} onChange={(size) => set({ size })} />
        <SelectField id={`${id}-qr-style`} label={t("Style")} ariaLabel={t("QR style")} badge={badge(["qrStyle"], t("QR style"))}
          items={qrStyles} value={layer.qrStyle} onChange={(v) => set({ qrStyle: v as QrLayer["qrStyle"] })} />
      </>}
      {/* Match the renderer’s default (DEFAULT_EC_LEVEL) when the optional level is absent. */}
      <SelectField id={`${id}-ec`} label={t("Error correction")} ariaLabel={t("Error correction")} badge={badge(["ecLevel"], t("Error correction"))}
        items={ecLevels} value={layer.ecLevel ?? DEFAULT_EC_LEVEL} onChange={(v) => set({ ecLevel: v as QrLayer["ecLevel"] })} />
    </div>
  );
}, ignoringContentAndPlacement);

