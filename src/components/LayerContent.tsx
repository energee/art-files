// LayerContent.tsx — the inspector's content slot for the selected layer: the
// rich text field (or number/code box) for text, the image well for images, the
// payload box for barcode/QR — each writing through setContent, so every
// layer's content belongs to this label.
import type { CustomFile, LoadedRaster } from "@/assets/io";
import type { Coalesce } from "@/history";
import { useTranslation } from "@/i18n";
import { formatLink, parseLink } from "@/model/format";
import { uppercaseOf, type ImageLayer, type Layer, type LayerValue } from "@/model/layers";
import type { LayerRow } from "@/model/rows";
import { FileDrop } from "./FileDrop";
import { QrDestination } from "./QrDestination";
import { ChoiceBox, TextEditor, tabOutKey } from "./TextEditor";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export function LayerContent({
  layer, rows, errors, texture, mask, customImages, onTexture, onMask, onLayerImage,
  clearTexture, clearMask, setContent, tabToLayer,
}: {
  /** The layer as its field shows it (useLayerSelection.ts's shownLayer). */
  layer: Layer;
  rows: LayerRow[];
  /** Why a layer's value is invalid, by layer id. */
  errors: Record<string, string>;
  texture: LoadedRaster | null;
  mask: LoadedRaster | null;
  customImages: Record<string, CustomFile>;
  onTexture: (f: File) => Promise<void>;
  onMask: (f: File) => Promise<void>;
  onLayerImage: (layer: ImageLayer, f: File) => Promise<void>;
  /** The well's X: empties the slot and returns its Undo. */
  clearTexture: () => () => void;
  clearMask: () => () => void;
  setContent: (layer: Layer, value: LayerValue, coalesce?: Coalesce) => void;
  /** Tab in the field: moves to the next layer's field. False when there is none. */
  tabToLayer: (from: string) => boolean;
}) {
  const { t } = useTranslation();
  // useLayerSelection.ts's focusContentField finds the field by this id.
  const id = `${layer.id}-content`;
  if (layer.kind === "text") {
    return (
      <TextEditor id={id} label={t(layer.input === "number" ? "Number" : layer.input === "code" ? "Code" : "Text")}
        lines={layer.lines} base={layer.style}
        onChange={(lines) => setContent(layer, lines, id)}
        uppercase={uppercaseOf(layer)}
        input={layer.input} min={layer.min} max={layer.max} symbology={layer.symbology}
        suffix={layer.suffix} choices={layer.choices} title={layer.title}
        onTabOut={() => tabToLayer(layer.id)} />
    );
  }
  if (layer.kind === "image") {
    if (layer.role === "background") {
      return <FileDrop label={t("Texture")} accept={{ "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"] }}
        fileName={texture?.name} previewUrl={texture?.previewUrl}
        onFile={(f) => void onTexture(f)} onClear={clearTexture} />;
    }
    if (layer.role === "mask") {
      return <FileDrop label={t("Metallic mask")} accept={{ "image/png": [".png"], "image/webp": [".webp"] }}
        fileName={mask?.name} previewUrl={mask?.previewUrl}
        onFile={(f) => void onMask(f)} onClear={clearMask} />;
    }
    const file = customImages[layer.asset];
    const printMask = layer.role === "printMask";
    return <FileDrop label={printMask ? t("Mask") : t("Image")} accept={{
      "image/svg+xml": [".svg"], "image/png": [".png"],
      ...(printMask ? { "image/webp": [".webp"] } : { "image/jpeg": [".jpg", ".jpeg"] }),
    }}
      fileName={file?.name} previewUrl={file?.previewUrl}
      onFile={(f) => onLayerImage(layer, f)}
      // In history (the well names ⌘Z): returns no undo of its own. Its own
      // step (coalesce false), so ⌘Z right after a fast drop-then-X brings
      // the art back instead of undoing the drop too.
      onClear={() => { setContent(layer, "", false); }} />;
  }
  // A code layer edits its TEMPLATE (`format`, stashed by resolveLayers when
  // the value carried {ref}s), never the expansion — typing into the
  // expansion would bake today's beer name into the master. `value` is the
  // template verbatim whenever there are no refs to expand.
  const template = layer.format ?? layer.value;
  // Leave hand-written templates (multiple refs, custom transforms) editable verbatim.
  const link = layer.kind === "qr" ? parseLink(template) : undefined;
  if (link && formatLink(link.prefix, link.id ?? "") === template) {
    return <QrDestination key={id} id={id} link={link} value={layer.value} rows={rows} error={errors[layer.id]}
      onChange={(next, typing) => setContent(layer, next, typing ? id : false)}
      onTabOut={() => tabToLayer(layer.id)} />;
  }
  return (
    <div className="space-y-1" onKeyDown={tabOutKey(() => tabToLayer(layer.id))}>
      <Label id={`${id}-label`} htmlFor={id} className="text-xs text-muted-foreground">
        {layer.kind === "barcode" ? t("Code") : t("Value")}
      </Label>
      {/* A vocabulary makes this the same picker the styled fields use —
          the barcode's tiers are filled HERE, not through TextEditor. */}
      {layer.choices?.length ? (
        <ChoiceBox id={id} className="h-7 font-mono text-xs" value={template}
          choices={layer.choices} invalid={!!errors[layer.id]}
          placeholder={layer.kind === "qr" ? "https://example.com/beer/{name|slug}" : t("digits")}
          onCommit={(v) => setContent(layer, v, id)} />
      ) : (
        <Input id={id} className="h-7 font-mono text-xs" value={template}
          placeholder={layer.kind === "qr" ? "https://example.com/beer/{name|slug}" : t("digits")}
          aria-invalid={errors[layer.id] ? true : undefined}
          onChange={(e) => setContent(layer, e.target.value, id)} />
      )}
      {errors[layer.id] && <p className="text-xs text-destructive-text">{errors[layer.id]}</p>}
      {layer.format !== undefined && (
        <p className="truncate font-mono text-[11px] text-muted-foreground" title={layer.value}>
          → {layer.value}
        </p>
      )}
    </div>
  );
}
