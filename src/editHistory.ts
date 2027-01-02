import { t } from "@/i18n";
import type { Doc } from "@/model/edit";
import { layerRows } from "@/model/rows";

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Describe the actual retained transition, not individual keystrokes that were
 * folded into it. Resolve only while the history view is mounted. */
export function describeEdit(before: Doc, after: Doc): string {
  if (before.master.id !== after.master.id) return t("Switched master to {{name}}", { name: after.master.name });
  const changes: string[] = [];
  if (before.master.name !== after.master.name) changes.push(t("Renamed master to {{name}}", { name: after.master.name }));
  if (!same(before.master.physical, after.master.physical)) changes.push(t("Changed label dimensions"));
  if (!same(before.master.guides, after.master.guides)) changes.push(t("Changed guides"));
  if (before.master.fontFamily !== after.master.fontFamily) changes.push(t("Changed master typeface"));
  if (!same(before.label.enabledVariants, after.label.enabledVariants)) {
    const variant = after.master.variants.find(v => v.id === after.label.enabledVariants.at(-1));
    changes.push(t("Selected version: {{name}}", { name: variant?.name ?? after.master.name }));
  }
  if (!same(before.master.variants, after.master.variants)) changes.push(t("Changed variants"));
  if (before.label.masterHint !== after.label.masterHint) changes.push(t("Changed master file link"));
  if (!same(before.label.approval, after.label.approval)) changes.push(t("Changed artwork approval"));
  const previous = new Map(layerRows(before.master, before.label).rows.map(({ layer }) => [layer.id, layer]));
  const next = new Map(layerRows(after.master, after.label).rows.map(({ layer }) => [layer.id, layer]));
  const layerChanges: string[] = [];
  for (const [id, layer] of next) {
    const old = previous.get(id);
    const name = layer.name;
    if (!old) {
      layerChanges.push(t("Added layer: {{name}}", { name }));
      continue;
    }
    const a = old as unknown as Record<string, unknown>;
    const b = layer as unknown as Record<string, unknown>;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter(key => !same(a[key], b[key])));
    if (!same(before.label.values[id], after.label.values[id])) keys.add("value");
    if (!keys.size) continue;
    const details: string[] = [];
    const take = (fields: string[], label: string) => {
      if (fields.some(key => keys.has(key))) details.push(label);
      for (const key of fields) keys.delete(key);
    };
    take(["name", "title"], t("Layer name"));
    if (keys.has("text") || keys.has("lines") || keys.has("value") || keys.has("asset")) {
      let content = after.label.values[id];
      if (content === undefined) {
        if (layer.kind === "text") content = layer.lines;
        else if (layer.kind !== "image") content = layer.value;
      }
      const text = Array.isArray(content) ? content.map(line => line.text).join(" ") : content;
      const snippet = text && text.length > 72 ? `${text.slice(0, 72)}…` : text;
      take(["text", "lines", "value", "asset"], snippet
        ? t("Content: {{value}}", { value: snippet }) : t("Layer content"));
    }
    take(["enabled"], layer.enabled ? t("Enabled") : t("Disabled"));
    take(["locked"], layer.locked ? t("Locked") : t("Unlocked"));
    take(["x", "y", "anchor", "vAnchor", "guideX", "guideY"], t("Position"));
    take(["binding"], t("Binding"));
    take(["w", "h", "size", "moduleW"], t("Size"));
    if (keys.size) details.push(t("Appearance"));
    layerChanges.push(t("{{name}}: {{changes}}", { name, changes: details.join(", ") }));
  }
  for (const [id, layer] of previous) {
    if (!next.has(id)) layerChanges.push(t("Removed layer: {{name}}", { name: layer.name }));
  }
  if (!same([...previous.keys()], [...next.keys()]) && previous.size === next.size
    && [...previous.keys()].every(id => next.has(id))) changes.push(t("Changed layer order"));
  if (layerChanges.length > 3) changes.push(t("Layer changes ({{total}}): {{changes}}", {
    total: layerChanges.length, changes: layerChanges.slice(0, 3).join("; "),
  }));
  else changes.push(...layerChanges);
  if (!changes.length) changes.push(t("Changed label settings"));
  return changes.join("; ");
}
