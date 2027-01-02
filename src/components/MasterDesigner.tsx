import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, EyeOff, Plus, Redo2, Save, Undo2 } from "lucide-react";
import { fontFamilyOf } from "@/fontCatalog";
import { importedFamilies, importedFontBundle } from "@/fonts";
import { useTranslation } from "@/i18n";
import { commitFieldDraft, isTypingTarget } from "@/keys";
import {
  addLayer, addVariant, bindingPatch, clearOverride, masterFontIds, moveLayers, overrideBadges, patchLayer,
  patchLayerIn, removeLayer, renameVariant, unbindPatch,
} from "@/model/edit";
import { attachInPlacePatch, detachPatch } from "@/model/guideAnchor";
import { guideLines } from "@/model/convert";
import type { MasterAssets } from "@/model/files";
import { parseMaster, uppercaseOf, type AddLayerKind, type LabelFile, type Layer } from "@/model/layers";
import { formatPatch } from "@/model/multiEdit";
import { resolveLayers } from "@/model/resolveLayers";
import type { LengthUnit } from "@/rulers";
import { newLabel, type useDocumentEdits } from "@/useDocumentEdits";
import { LayerInspector } from "./LayerInspector";
import { InputRow, useRequiredText, type Patch } from "./LayerInspectorControls";
import { MasterDesignCanvas, useMasterDesignScene } from "./MasterDesignCanvas";
import { TextEditor } from "./TextEditor";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

function DefaultContent({ layer, assets, patch }: { layer: Layer; assets: MasterAssets; patch: (change: Patch) => void }) {
  const { t } = useTranslation();
  const id = `default-${layer.id}`;
  if (layer.kind === "text") return <TextEditor id={id} label={t("Default text")} lines={layer.lines} base={layer.style}
    uppercase={uppercaseOf(layer)} input={layer.input} min={layer.min} max={layer.max} symbology={layer.symbology}
    choices={layer.choices} suffix={layer.suffix} onChange={(lines) => patch({ lines })} />;
  if (layer.kind !== "image") return <InputRow id={id} label={t("Default value")} value={layer.format ?? layer.value}
    onChange={value => patch({ value })} />;
  const page = layer.role === "background" || layer.role === "mask";
  const file = page ? (layer.role === "background" ? assets.texture : assets.mask) : assets.customImages?.[layer.asset];
  const images = Object.entries(assets.customImages ?? {});
  return <div className="space-y-2 text-xs text-muted-foreground">
    {!page && images.length ? <Select value={layer.asset} onValueChange={asset => { if (asset !== null) patch({ asset }); }}>
      <SelectTrigger size="sm" className="w-full" aria-label={t("Image")}><SelectValue>{file?.name ?? t("No file")}</SelectValue></SelectTrigger>
      <SelectContent><SelectItem value="">{t("No file")}</SelectItem>
        {images.map(([key, image]) => <SelectItem value={key} key={key}>{image.name}</SelectItem>)}
      </SelectContent>
    </Select> : <p className="truncate">{file?.name ?? t("No file")}</p>}
    <p>{t("To share new artwork, add it to the label and select it in Save Master.")}</p>
  </div>;
}

interface DesignerProps {
  edits: ReturnType<typeof useDocumentEdits>;
  initial: { layer?: string; version: string | null };
  assets: MasterAssets;
  unit: LengthUnit;
  changed: boolean;
  onClose: () => void;
  onReview: (defaults: LabelFile) => void;
}

/** The preview and inspector use a pristine fill, never the open label's
 * overrides, files or selected variants. Only the shared draft is written. */
export function MasterDesigner({ edits, initial, assets, unit, changed, onClose, onReview }: DesignerProps) {
  const { t } = useTranslation();
  const { doc: { master, label }, designMaster } = edits;
  const [selected, select] = useState(initial.layer);
  const [version, setVersion] = useState(initial.version);
  const [mode, setMode] = useState<"label" | "mask">("label");
  const [more, setMore] = useState({ typography: false, position: false });
  const [guidesOpen, setGuidesOpen] = useState(false);
  const variant = master.variants.find(v => v.id === version);
  const target = variant?.id;
  const defaults = useMemo(() => ({ ...newLabel(master), enabledVariants: target ? [target] : [] }), [master, target]);
  const { layers, errors } = useMemo(() => resolveLayers(master, defaults.enabledVariants, {}, undefined, { keepDisabled: true }),
    [master, defaults]);
  const layer = layers.find(l => l.id === selected) ?? layers.find(l => l.kind === "text") ?? layers[0];
  const snapshot = useMemo(() => ({ master, label: defaults,
    assets: { ...assets, fonts: importedFontBundle(masterFontIds(master)) } }), [master, assets, defaults]);
  const scene = useMasterDesignScene(snapshot, mode);
  const box = layer && scene.layout?.boxes.get(layer.id);
  // Resolved variants append their additions after every base layer.
  const index = layers.indexOf(layer);
  const firstOwn = variant ? master.layers.length : 0;
  const inherited = index >= 0 && index < firstOwn;
  const badges = layer && overrideBadges(master, defaults, layer.id);
  const canRemove = !!layer && !inherited && !Object.hasOwn(label.values, layer.id) && !label.overrides?.[layer.id];
  const title = useRequiredText(variant?.name ?? master.name, (name) => designMaster(
    m => target ? renameVariant(m, target, name) : { ...m, name }, `design-title:${target ?? ""}`));
  function patch(id: string, change: Patch, step: string | false = false) {
    const fonts = new Set(importedFamilies().keys());
    designMaster(m => target ? patchLayerIn(m, target, id, change, fonts) : patchLayer(m, id, change, fonts), step);
  }
  function add(kind: AddLayerKind) {
    const added = addLayer(master, kind, { variant: target });
    if (designMaster(() => added.master)) select(added.id);
  }
  function reset(path?: string) {
    if (target && inherited) designMaster(m => parseMaster(clearOverride(m, target, layer.id, path), masterFontIds(m)));
  }
  // Do not let the designer's Undo cross into a private edit or master switch.
  const undo = edits.past.at(-1)?.label === label ? edits.undo : undefined;
  const redo = edits.future[0]?.label === label ? edits.redo : undefined;
  const review = () => { commitFieldDraft(); onReview(defaults); };
  return <Dialog open disablePointerDismissal onOpenChange={(open, details) => {
    if (open) return;
    if (details.reason === "escape-key" && (details.event.defaultPrevented || isTypingTarget(details.event.target))) details.cancel();
    else onClose();
  }}>
    <DialogContent showCloseButton={false} className="flex h-[94dvh] w-[96vw] max-w-none flex-col gap-3 overflow-hidden p-3 sm:max-w-[90rem] sm:p-4"
      onKeyDown={event => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.nativeEvent.isComposing || event.defaultPrevented) return;
        const key = event.key.toLowerCase();
        if (key === "s") { event.preventDefault(); if (changed) review(); }
        if (key === "z" && !isTypingTarget(event.target)) { event.preventDefault(); (event.shiftKey ? redo : undo)?.(); }
      }}>
      <div className="flex items-start justify-between gap-2">
        <DialogHeader className="min-w-0 gap-1 text-left">
          <DialogTitle>{t("Master design")}</DialogTitle>
          <DialogDescription className="text-xs">{t("Only shared defaults are shown. Changes stay in this draft until you save the master.")}</DialogDescription>
        </DialogHeader>
        <div className="flex shrink-0 gap-1">
          <Button size="icon-sm" variant="outline" aria-label={t("Undo")} disabled={!undo} onClick={undo}><Undo2 /></Button>
          <Button size="icon-sm" variant="outline" aria-label={t("Redo")} disabled={!redo} onClick={redo}><Redo2 /></Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto md:grid md:grid-cols-[minmax(0,1fr)_minmax(19rem,22rem)] md:overflow-hidden">
        <div className="flex min-w-0 flex-col gap-2 md:min-h-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <Select value={target ?? ""} onValueChange={id => { setVersion(id || null); setGuidesOpen(false); }}>
              <SelectTrigger size="sm" aria-label={t("Master version")} className="min-w-0 max-w-full"><SelectValue>{variant?.name ?? t("Base master")}</SelectValue></SelectTrigger>
              <SelectContent><SelectItem value="">{t("Base master")}</SelectItem>
                {master.variants.map(v => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" size="icon-sm" aria-label={t("New Variant")} title={t("New Variant")} onClick={() => {
              const added = addVariant(master);
              if (designMaster(() => added.master)) setVersion(added.id);
            }}><Plus /></Button>
            <Input aria-label={variant ? t("Variant name") : t("Master name")} className="h-8 min-w-24 flex-1 text-xs" {...title} />
            <ToggleGroup variant="outline" size="sm" value={[mode]} aria-label={t("Master preview")}
              onValueChange={([next]) => { if (next === "label" || next === "mask") setMode(next); }}>
              <ToggleGroupItem value="label">{t("Label")}</ToggleGroupItem><ToggleGroupItem value="mask">{t("Mask")}</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="grid h-[32dvh] min-h-40 md:h-auto md:flex-1">
            <MasterDesignCanvas scene={scene} layers={layers} selected={layer?.id} onSelect={select} onMove={patch} />
          </div>
        </div>
        <div className="flex min-w-0 flex-col rounded-lg border bg-sidebar md:min-h-0">
          <div className="flex items-center gap-1 border-b p-2">
            {layer && <Select value={layer.id} onValueChange={id => { if (id) { select(id); setGuidesOpen(false); } }}>
              <SelectTrigger size="sm" aria-label={t("Master layer")} className="min-w-0 flex-1"><SelectValue>{layer.name}</SelectValue></SelectTrigger>
              <SelectContent>{layers.map(l => <SelectItem key={l.id} value={l.id}>{!l.enabled && <EyeOff />}{l.name}</SelectItem>)}</SelectContent>
            </Select>}
            <DropdownMenu><DropdownMenuTrigger render={<Button variant="outline" size="icon-sm" aria-label={t("Add layer")} title={t("Add layer")} />}><Plus /></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {([["text", t("Text")], ["image", t("Image")], ["mask", t("Mask")], ["barcode", t("Barcode")], ["qr", t("QR")]] as const)
                  .map(([kind, name]) => <DropdownMenuItem key={kind} onClick={() => add(kind)}>{name}</DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
            {([-1, 1] as const).map(delta => {
              const name = delta < 0 ? t("Move layer up") : t("Move layer down");
              return <Button key={delta} size="icon-sm" variant="ghost" title={name} aria-label={name}
                disabled={index < firstOwn || index + delta < firstOwn || index + delta >= layers.length}
                onClick={() => designMaster(m => moveLayers(m, [layer.id], layer.id, delta))}>{delta < 0 ? <ArrowUp /> : <ArrowDown />}</Button>;
            })}
          </div>
          {layer ? <div key={`${target ?? ""}:${layer.id}`} className="md:min-h-0 md:overflow-y-auto">
            {badges.variant.size > 0 && <Button variant="link" size="sm" onClick={() => reset()}>{t("Reset to Master")}</Button>}
            {guidesOpen && box && <div className="flex flex-wrap gap-1 border-b p-2">
              {(["left", "center", "right", "top", "middle", "bottom"] as const).map(line => <Button variant="outline" key={line} size="xs"
                onClick={() => {
                  const guide = line === "left" || line === "center" || line === "right"
                    ? { axis: "x", line, edge: line } as const : { axis: "y", line, edge: line } as const;
                  patch(layer.id, attachInPlacePatch(layer, guide, box, guideLines(master)));
                  setGuidesOpen(false);
                }}>{t(line[0].toUpperCase() + line.slice(1))}</Button>)}
            </div>}
            <LayerInspector layer={layer} readOnlyName unit={unit} more={more}
              onMore={key => setMore(old => ({ ...old, [key]: !old[key] }))}
              layerNames={layers.filter(l => l.enabled).map(({ id, name }) => ({ id, name }))}
              fontFamily={fontFamilyOf(master, importedFamilies())} overridden={badges} onReset={path => reset(path)}
              onChange={change => patch(layer.id, change)} onFormat={(key, mode) => {
                const entry = formatPatch(layer, [], key, mode)[0];
                if (entry) patch(layer.id, entry[1]);
              }}
              onPickGuide={box && (() => setGuidesOpen(open => !open))}
              onResetGuide={axis => patch(layer.id, { [axis]: 0 })}
              onDetachGuide={box && (axis => patch(layer.id, detachPatch(layer, axis, box)))}
              onBind={box && ((to, side) => patch(layer.id, bindingPatch(layer, to, side, box)))}
              onUnbind={box && (() => patch(layer.id, unbindPatch(layer, box)))}
              onRemove={canRemove ? () => designMaster(m => parseMaster(removeLayer(m, layer.id, scene.layout?.boxes), masterFontIds(m))) : undefined}
              rasterArt={layer.kind === "image" && !!assets.customImages?.[layer.asset] && !/\.svg$/i.test(assets.customImages[layer.asset].name)}
              content={<>
                <DefaultContent layer={layer} assets={assets} patch={change => patch(layer.id, change, `design:${target ?? ""}:${layer.id}`)} />
                {errors[layer.id] && <p role="alert" className="text-xs text-destructive-text">{errors[layer.id]}</p>}
              </>} />
          </div> : <p className="p-3 text-xs">{t("No layers.")}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onClose}>{t("Back to label")}</Button>
        <Button size="sm" disabled={!changed} onClick={review}><Save data-icon="inline-start" />{t("Save Master…")}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
