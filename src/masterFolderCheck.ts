import { assetToFile, readCustomImage } from "@/assets/io";
import { describePrintPreflightIssue } from "@/components/PrintPreflight";
import { isImportedFontId, usedFontFamilies, type FontFamilyId } from "@/fontCatalog";
import { importedFontId, readImportedFont } from "@/fontImport";
import { loadFonts } from "@/fonts";
import { t } from "@/i18n";
import type { LabelAsset } from "@/labelfile";
import { errMsg } from "@/lib/utils";
import { readUsageFile, scanUsageFolder } from "@/masterUsageFiles";
import { guideLines } from "@/model/convert";
import { unpackLabel, type MasterAssets } from "@/model/files";
import { PAGE_ART_ID, validateLayer, type LabelFile, type Master } from "@/model/layers";
import { affectedLabels } from "@/model/masterImpact";
import { mergeMasterAssets } from "@/model/mergeMasterAssets";
import { rebindLabel } from "@/model/rebindLayers";
import { foldLabelScale } from "@/model/resolveLayers";
import { layerRows, rowDraws, withPageArt } from "@/model/rows";
import type { UsageScan } from "@/model/masterUsage";
import type { PlanAssets } from "@/plan";
import { planOutput } from "@/printPlan";
import { printPreflight } from "@/printPreflight";
import { typographyPreflight } from "@/typographyPreflight";

export interface FolderProposal { before: Master; master: Master; beforeAssets: MasterAssets; assets: MasterAssets }
export interface FolderLabelResult {
  path: string;
  affected: boolean | null;
  unchecked: boolean;
  issues: { severity: "error" | "advisory"; message: string }[];
  compare?: () => Promise<Uint8Array>;
}
export interface FolderCheckResult { scan: UsageScan; labels: FolderLabelResult[]; complete: boolean; unrelated: number }
export interface FolderCheckProgress { phase: "inventory" | "validation"; count: number; total?: number; path?: string }

/** Same output plan as export, with file-owned fonts and art only. No font
 * registration, active document, library, recents or permanent geometry writes. */
export async function inspectProposedLabel(label: LabelFile, local: MasterAssets, proposal: FolderProposal, signal: AbortSignal): Promise<Pick<FolderLabelResult, "affected" | "unchecked" | "issues">> {
  signal.throwIfAborted();
  const { master } = proposal;
  const issues: FolderLabelResult["issues"] = [];
  const entry = { key: "folder", title: "", filePath: null, source: "open" as const, label, assets: local };
  const affected = affectedLabels(proposal.before, master, [entry], proposal.beforeAssets, proposal.assets).length > 0;
  const original = foldLabelScale(label, master);
  const rebound = rebindLabel(original, undefined, master);
  const dropped = [...rebound.dropped.values.filter(id => Object.hasOwn(original.values, id)), ...rebound.dropped.variants.filter(id => original.enabledVariants.includes(id))];
  if (dropped.length) issues.push({ severity: "advisory", message: t("This master no longer contains these saved fields or variants: {{ids}}", { ids: dropped.join(", ") }) });
  const resolved = layerRows(master, rebound.label);
  issues.push(...Object.entries(resolved.errors).map(([id, message]) => ({ severity: "error" as const, message: `${id}: ${message}` })));
  issues.push(...resolved.warnings.map(message => ({ severity: "advisory" as const, message })));
  const merged = mergeMasterAssets(proposal.assets, local);
  const layers = withPageArt(resolved.rows.filter(rowDraws).map(row => row.layer), !!merged.texture, !!merged.mask);
  const names = new Map(layers.map(layer => [layer.id, layer.name]));
  const imported = merged.fonts ?? {};
  const fontIds = new Set(Object.keys(imported));
  for (const layer of layers) {
    try { validateLayer(structuredClone(layer), "label", fontIds); }
    catch (cause) { issues.push({ severity: "error", message: `${layer.name}: ${errMsg(cause)}` }); }
  }
  const assets: PlanAssets = { guides: guideLines(master), custom: {} };
  const sources: Record<string, LabelAsset | undefined> = { ...merged.customImages,
    [PAGE_ART_ID.background]: merged.texture, [PAGE_ART_ID.mask]: merged.mask };
  let unchecked = false;
  for (const id of new Set(layers.flatMap(layer => layer.kind === "image" && layer.asset ? [layer.asset] : []))) {
    signal.throwIfAborted();
    const source = sources[id];
    if (!source) continue; // The shared print preflight reports missing artwork.
    try {
      if (/\.svg$/i.test(source.name)) {
        const decoded = await readCustomImage(assetToFile(source));
        assets.custom![id] = { aspect: decoded.aspect, art: decoded.image.kind === "svg" ? decoded.image : undefined };
      } else {
        const bitmap = await createImageBitmap(assetToFile(source));
        try { assets.custom![id] = { aspect: bitmap.width / bitmap.height, art: { kind: "raster", w: bitmap.width, h: bitmap.height } }; }
        finally { bitmap.close(); }
      }
    } catch (cause) {
      unchecked = true;
      issues.push({ severity: "error", message: `${id}: ${errMsg(cause)}` });
    }
  }
  const family = master.fontFamily ?? "poppins";
  try {
    const output = await planOutput({ bleedIn: master.physical.bleedIn, dpi: 600 }, assets, family, layers, async (id: FontFamilyId) => {
      signal.throwIfAborted();
      if (!isImportedFontId(id)) return loadFonts(id);
      const font = imported[id];
      if (!font) throw new Error(t("Font {{id}} is invalid. Import it again or choose another font.", { id }));
      const checked = await readImportedFont([...new Set(Object.values(font.faces))]);
      if (checked.font.family !== font.family || await importedFontId(font) !== id)
        throw new Error(t("This file's font {{family}} is damaged.", { family: font.family }));
      return { regular: font.faces.regular.bytes, semibold: font.faces.semibold.bytes, bold: font.faces.bold.bytes };
    });
    signal.throwIfAborted();
    const checks = [...printPreflight({ layers, items: output.items, assets, bleedIn: master.physical.bleedIn }),
      ...typographyPreflight(layers, family, new Map(usedFontFamilies(family, layers).map(id => [id, output.packs[id]])))];
    issues.push(...checks.map(issue => ({ severity: issue.severity, message: `${names.get(issue.layerIds[0]) ?? issue.layerIds[0] ?? ""}: ${describePrintPreflightIssue(issue)}` })));
  } catch (cause) {
    signal.throwIfAborted();
    unchecked = true;
    issues.push({ severity: "error", message: errMsg(cause) });
  }
  signal.throwIfAborted();
  return { affected, unchecked, issues };
}

/** Inventory is capped by the shared read-only folder scanner. Each matching
 * label is reread once, fingerprint checked, decoded and released in sequence. */
export async function checkMasterFolder(folder: string | readonly File[], proposal: FolderProposal, signal: AbortSignal, progress: (value: FolderCheckProgress) => void): Promise<FolderCheckResult> {
  const scan = await scanUsageFolder(folder, signal, count => progress({ phase: "inventory", count }));
  const candidates = scan.files.filter(file => file.kind === "label" && (file.error || file.id === proposal.master.id));
  const labels: FolderLabelResult[] = [];
  const budget = { remaining: 512 * 1024 * 1024 };
  for (const file of candidates) {
    signal.throwIfAborted();
    progress({ phase: "validation", count: labels.length, total: candidates.length, path: file.path });
    try {
      if (file.error) throw new Error(file.error);
      const bytes = await readUsageFile(scan, file.path, signal, budget);
      const unpacked = unpackLabel(bytes);
      if (!unpacked.label || unpacked.assets.collabLeft || unpacked.assets.collabCenter)
        throw new Error(t("Open and save a copy of this older label before comparing it."));
      if (unpacked.label.masterId !== proposal.master.id) throw new Error(t("This label was made with a different master"));
      labels.push({ path: file.path, ...await inspectProposedLabel(unpacked.label, unpacked.assets, proposal, signal),
        compare: () => readUsageFile(scan, file.path, new AbortController().signal) });
    } catch (cause) {
      signal.throwIfAborted();
      labels.push({ path: file.path, affected: null, unchecked: true, issues: [{ severity: "error", message: errMsg(cause) }] });
    }
    progress({ phase: "validation", count: labels.length, total: candidates.length });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  signal.throwIfAborted();
  return { scan, labels, complete: scan.complete && labels.every(label => !label.unchecked),
    unrelated: scan.files.filter(file => file.kind === "label" && !file.error && file.id !== proposal.master.id).length };
}
