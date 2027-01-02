import { strFromU8 } from "fflate";
import { FONT_FAMILIES, isImportedFontId } from "@/fontCatalog";
import { importedFontId } from "@/fontImport";
import { openFont } from "@/fontkit";
import { t } from "@/i18n";
import { extractAssets, legacyJsonText, unpackArchive } from "@/labelfile";
import { errMsg } from "@/lib/utils";
import { isRecord, masterJsonEntry, parseMasterJson, type MasterAssets } from "@/model/files";
import { deepMerge } from "@/model/merge";

export type MasterHealthCategory = "artwork" | "data" | "fonts";
interface MasterHealthFinding { category: MasterHealthCategory; detail: string }
export interface MasterHealthReport {
  location: string;
  id?: string;
  checked: MasterHealthCategory[];
  findings: MasterHealthFinding[];
}

/** Inspect the original object, even when the ordinary loader rejects it. Each
 * category is independent; missing fonts must not hide broken bindings or art. */
export async function inspectMasterHealth(json: unknown, assets: MasterAssets, location: string): Promise<MasterHealthReport> {
  const report: MasterHealthReport = { location, checked: ["data"], findings: [] };
  const add = (category: MasterHealthCategory, detail: string) => report.findings.push({ category, detail });
  if (!isRecord(json)) {
    try { parseMasterJson(json); } catch (error) { add("data", errMsg(error)); }
    return report;
  }
  if (typeof json.id === "string" && json.id) report.id = json.id;
  if (isRecord(json.physical)) {
    for (const field of ["labelWidthIn", "labelHeightIn", "bleedIn", "canDiameterIn"]) {
      const value = json.physical[field];
      if (typeof value === "number" && (!Number.isFinite(value) || (field === "bleedIn" ? value < 0 : value <= 0)))
        add("data", t("Invalid master data: {{field}}.", { field: `physical.${field}` }));
    }
  }
  if (json.fontFamily !== undefined && typeof json.fontFamily !== "string")
    add("data", t("Invalid master data: {{field}}.", { field: "fontFamily" }));
  const families = new Map<string, Set<string>>();
  function font(family: unknown, context: string) {
    if (typeof family !== "string") return;
    const contexts = families.get(family) ?? new Set<string>();
    contexts.add(context);
    families.set(family, contexts);
  }
  font(json.fontFamily ?? "poppins", t("Master default"));
  function layer(value: unknown, context: string) {
    if (!isRecord(value)) return;
    const label = t("{{context}}, layer {{layer}}", { context, layer: value.name || value.id || "?" });
    font(value.fontFamily, label);
    // Empty fields are intentional slots, not missing artwork. Check disabled
    // layers too: switching a layer or variant on must not reveal missing art.
    if (value.kind !== "image" || typeof value.asset !== "string" || !value.asset) return;
    let asset;
    if (value.role === "background") asset = assets.texture;
    else if (value.role === "mask") asset = assets.mask;
    else {
      if (value.asset === "texture") asset = assets.texture;
      else if (value.asset === "mask") asset = assets.mask;
      if (!asset && Object.hasOwn(assets.customImages ?? {}, value.asset)) asset = assets.customImages?.[value.asset];
    }
    if (!asset?.bytes.length) add("artwork", t("{{context}}: missing artwork {{asset}}. Restore the image or clear this slot.", { context: label, asset: value.asset }));
  }
  const layers = Array.isArray(json.layers) ? json.layers.filter(isRecord) : [];
  for (const value of layers) layer(value, t("Base master"));
  if (Array.isArray(json.variants)) {
    for (const variant of json.variants) {
      if (!isRecord(variant) || !isRecord(variant.layers)) continue;
      for (const [id, patch] of Object.entries(variant.layers)) {
        if (!isRecord(patch)) continue;
        const base = layers.find((value) => value.id === id);
        layer(base ? deepMerge(base, patch) : { ...patch, id }, t("Variant {{variant}}", { variant: variant.name || variant.id || "?" }));
      }
    }
  }
  report.checked.push("artwork", "fonts");
  // Accept declared family IDs during structural validation so its first error
  // is about data/bindings, not a missing font already reported separately.
  try { parseMasterJson(structuredClone(json), new Set(families.keys())); }
  catch (error) { add("data", errMsg(error)); }
  for (const [family, contexts] of families) {
    if (Object.hasOwn(FONT_FAMILIES, family)) continue;
    if (!isImportedFontId(family) || !assets.fonts || !Object.hasOwn(assets.fonts, family)) {
      add("fonts", t("{{context}}: font {{font}} is unavailable. Import it into the master or choose a bundled font.", { context: [...contexts].join("; "), font: family }));
      continue;
    }
    const font = assets.fonts[family];
    try {
      for (const face of Object.values(font.faces)) openFont(face.bytes);
      if (await importedFontId(font) !== family) throw new Error(t("This file's font {{family}} is damaged.", { family: font.family }));
    } catch (error) { add("fonts", t("Font {{font}}: {{error}}", { font: font.family, error: errMsg(error) })); }
  }
  return report;
}

/** Read-only diagnostic parsing uses the same bounded archive reader and asset
 * rules as Open. Keep the original parse error, not a generic unavailable row. */
export async function inspectMasterHealthBytes(bytes: Uint8Array, location: string): Promise<MasterHealthReport> {
  let json: unknown;
  let imageAssets: MasterAssets = {};
  let fontAssets: MasterAssets = {};
  const failures: MasterHealthFinding[] = [];
  const unchecked = new Set<MasterHealthCategory>();
  try {
    const legacy = legacyJsonText(bytes);
    if (legacy !== undefined) json = JSON.parse(legacy);
    else {
      const entries = unpackArchive(bytes);
      json = JSON.parse(strFromU8(masterJsonEntry(entries)));
      // A broken font container does not make valid artwork unknowable, or vice versa.
      for (const category of ["artwork", "fonts"] as const) {
        const slots = Object.fromEntries(Object.entries(entries).filter(([path]) => path.startsWith("fonts/") === (category === "fonts")));
        try {
          const assets = extractAssets(slots);
          if (category === "artwork") imageAssets = assets;
          else fontAssets = assets;
        } catch (error) {
          failures.push({ category, detail: errMsg(error) });
          unchecked.add(category);
        }
      }
    }
  } catch (error) {
    return { location, checked: [], findings: [{ category: "data", detail: errMsg(error) }] };
  }
  const report = await inspectMasterHealth(json, { ...imageAssets, ...fontAssets }, location);
  report.checked = report.checked.filter((category) => !unchecked.has(category));
  report.findings = [...failures, ...report.findings.filter((finding) => !unchecked.has(finding.category))];
  return report;
}

/** Inputs must represent distinct files, not rows keyed by master ID. A caller
 * deduplicates native paths/browser handles before reading them. */
export function duplicateMasterHealthIds(reports: readonly MasterHealthReport[]): { id: string; locations: string[] }[] {
  const byId = new Map<string, string[]>();
  for (const report of reports) {
    if (!report.id) continue;
    const locations = byId.get(report.id) ?? [];
    locations.push(report.location);
    byId.set(report.id, locations);
  }
  return [...byId].filter(([, locations]) => locations.length > 1).map(([id, locations]) => ({ id, locations }));
}
