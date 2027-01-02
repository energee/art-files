import type { LabelFile, Layer, Master } from "@/model/layers";
import { clearLabelOverride, clearOverride, clearValue, type Doc } from "@/model/edit";
import { inheritedLayer, leafPaths, resettableLabelPaths } from "@/model/editLayers";
import { deepEqual, getPath, setPath, unsafePath } from "@/model/merge";
import { valuePath } from "@/model/resolveLayers";

export type InspectorResetSource = "variant" | "label" | "value";
interface PropertySource {
  kind: "master" | "variant" | "label" | "value";
  variantId?: string;
  name?: string;
  resettable: boolean;
  value?: unknown;
  local?: boolean;
}
interface InspectorProperty {
  path: string;
  label: string;
  sources: PropertySource[];
}

// Match the inspector's control labels, rather than exposing storage paths.
const LABELS: Record<string, string> = {
  name: "Layer name", title: "Field title", enabled: "Enabled", locked: "Locked",
  x: "X", y: "Y", anchor: "Horizontal edge", vAnchor: "Vertical edge",
  guideX: "Vertical guide", guideY: "Horizontal guide", binding: "Binding", rotation: "Rotation",
  fontFamily: "Font", lines: "Text", size: "Size", leading: "Line spacing", headerScale: "Heading scale",
  align: "Align", width: "Wrap width", input: "Input", min: "Minimum", max: "Maximum",
  symbology: "Symbology", suffix: "Suffix", placeholder: "Placeholder", choices: "Choices",
  uppercase: "Uppercase (legacy)", "faces.base": "Regular weight", "faces.bold": "Bold weight",
  asset: "Image", w: "Width", h: "Height", fit: "Fit", tintRaster: "Tint raster",
  role: "Layer role", maskEffect: "Effect", invertMask: "Invert mask", value: "Value",
  moduleW: "Module width", qrStyle: "QR style", ecLevel: "Error correction",
  showDigits: "Show digits", solidBackground: "Solid background",
  "style.fill": "Fill", "style.layer": "Fill plate", "style.stroke": "Stroke Color",
  "style.strokeLayer": "Stroke plate", "style.strokeWidth": "Stroke Width",
  "style.letterSpacing": "Letter spacing", "style.uppercase": "Uppercase",
};

/** Only called while the source disclosure is open. Walk this layer's records,
 * not the document's resolved display list, and never clone content during drags. */
export function inspectorProperties(master: Master, label: LabelFile, layer: Layer): InspectorProperty[] {
  const properties = new Map<string, InspectorProperty>();
  let name: unknown;
  let placeholder: unknown;
  let kind: unknown;
  const add = (entry: unknown, source: PropertySource, resetPaths?: ReadonlySet<string>) => {
    const paths = new Set<string>();
    leafPaths(entry, "", paths);
    for (const path of paths) {
      if (unsafePath(path) || path === "id" || path === "kind" || path === "format"
        || getPath(entry, path) === undefined) continue;
      let property = properties.get(path);
      if (!property) {
        property = { path, label: LABELS[path] ?? path.split(".").join(" "), sources: [] };
        properties.set(path, property);
      }
      property.sources.push({
        ...source, value: getPath(entry, path),
        ...(resetPaths && !resetPaths.has(path) && { resettable: false }),
      });
    }
    // mergeLayer makes a matching placeholder follow a rename. Attribute that
    // derived value to the rename, but never reset a different property for it.
    const nextName = getPath(entry, "name");
    const nextPlaceholder = getPath(entry, "placeholder");
    if (nextName && nextPlaceholder === undefined && kind === "text" && name && placeholder === name) {
      properties.get("placeholder")?.sources.push({ ...source, value: nextName, resettable: false });
      placeholder = nextName;
    } else if (nextPlaceholder !== undefined) placeholder = nextPlaceholder;
    if (nextName !== undefined) name = nextName;
    kind = getPath(entry, "kind") ?? kind;
  };
  const base = master.layers.find((l) => l.id === layer.id);
  if (base) add(base, { kind: "master", resettable: false });
  if (base?.kind === "text" && !properties.has("fontFamily")) {
    add({ fontFamily: master.fontFamily ?? "poppins" }, { kind: "master", resettable: false });
  }
  for (const id of label.enabledVariants) {
    const variant = master.variants.find((v) => v.id === id);
    const entry = variant?.layers[layer.id];
    // Unknown enabled ids are intentionally ignored, just as in resolveLayers.
    if (!variant || !entry || (!properties.size && !entry.kind)) continue;
    add(entry, { kind: "variant", variantId: id, name: variant.name, resettable: !!base });
  }
  const own = label.overrides?.[layer.id];
  if (own && (properties.size || own.kind)) {
    const inherited = !!properties.size && (!own.kind || own.kind === kind);
    if (own.kind) {
      // Complete layers replace the whole definition, including omitted keys.
      for (const path of properties.keys()) if (!inherited || getPath(own, path) === undefined) properties.delete(path);
      name = placeholder = undefined;
    }
    add(own, { kind: "label", resettable: inherited, ...(!inherited && { local: true }) },
      own.kind && inherited ? resettableLabelPaths(master, label, layer.id) : undefined);
  }
  if (Object.hasOwn(label.values, layer.id) && properties.size) {
    const path = valuePath(layer);
    add({ [path]: label.values[layer.id] }, { kind: "value", resettable: true });
  }
  if (layer.kind === "text" && properties.size && !properties.has("fontFamily")) {
    properties.set("fontFamily", {
      path: "fontFamily", label: "Font",
      sources: [{ kind: "master", resettable: false, value: master.fontFamily ?? "poppins" }],
    });
  }
  return [...properties.values()];
}

/** A reset touches one layer, one property and one source. Recheck the current
 * document because a popover or badge can outlive a variant or local layer. */
export function resetInspectorProperty(
  doc: Doc, id: string, path: string, source: InspectorResetSource, variantId?: string,
): Doc {
  if (unsafePath(path) || path === "id" || path === "kind") return doc;
  const own = doc.label.overrides?.[id];
  if (source === "value") {
    const layer = own?.kind ? own : inheritedLayer(doc.master, doc.label, id);
    if (!layer?.kind || path !== valuePath(layer as Layer) || !Object.hasOwn(doc.label.values, id)) return doc;
    return { ...doc, label: clearValue(doc.label, id) };
  }
  if (source === "label") {
    const current = getPath(own, path);
    if (!own || current === undefined) return doc;
    const inherited = inheritedLayer(doc.master, doc.label, id);
    if (!inherited) return doc;
    if (own.kind) {
      // A complete snapshot cannot inherit by omission. Copy back only the
      // requested property; deleting a required field makes the label unreadable.
      const value = getPath(inherited, path);
      if (own.kind !== inherited.kind || deepEqual(current ?? undefined, value)) return doc;
      if (value !== undefined) {
        const restored = structuredClone(own);
        setPath(restored, path, value);
        return { ...doc, label: { ...doc.label, overrides: { ...doc.label.overrides, [id]: restored } } };
      }
    }
    return { ...doc, label: clearLabelOverride(doc.label, id, path) };
  }
  const base = doc.master.layers.find((l) => l.id === id);
  const variants = doc.label.enabledVariants.flatMap((key) => {
    const variant = doc.master.variants.find((v) => v.id === key);
    return variant ? [variant] : [];
  });
  let variant = variantId ? variants.find((v) => v.id === variantId) : undefined;
  if (!variantId) {
    for (let i = variants.length - 1; i >= 0; i--) {
      if (getPath(variants[i].layers[id], path) !== undefined) {
        variant = variants[i];
        break;
      }
    }
  }
  // Every variant-local record must remain a complete layer on its own.
  if (!base || !variant || getPath(variant.layers[id], path) === undefined) return doc;
  return { ...doc, master: clearOverride(doc.master, variant.id, id, path) };
}
