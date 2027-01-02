import { isPlain } from "../src/model/merge";
import { ATOMIC_KEYS } from "../src/model/editLayers";
// generate-lib.ts — DOM-free headless generate: argv, inspect, coerce, build.
// Lives under scripts/ so it is not a desktop binary input (src/ is).
import { readFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { EMBEDDABLE_RASTER, rasterKind, tintRgba } from "../src/collab";
import { defaultConfig, parseConfigFile } from "../src/defaults";
import { parseDescription } from "../src/description";
import { prepareRasterTints } from "../src/exportRasters";
import { FONT_FAMILIES, fontFamily, isImportedFontId, type FontFamily, type FontFamilyId, type ImportedFontId } from "../src/fontCatalog";
import { importedFamily } from "../src/fontkit";
import { setBleed } from "../src/layout";
import { svgAspect } from "../src/logo";
import { convertConfigV1, guideLines } from "../src/model/convert";
import { unpackLabel, unpackMaster, type MasterAssets } from "../src/model/files";
import { linesProblem, PAGE_ART_ID, patchProblem, validateLayer, type LabelFile, type Layer, type LayerKind, type LayerValue, type Master, type TextLayer, type TextLine } from "../src/model/layers";
import { starterMaster } from "../src/model/starterLayers";
import { applyDiff, exportBase, foldLabelScale, resolveLayers, titleOf, widenValue } from "../src/model/resolveLayers";
import type { PlanAssets } from "../src/plan";
import { planLayers } from "../src/planLayers";
import { buildArtPdf, buildMaskPdf, buildPrintPdf, pdfMeasureFace, type Assets, type CollabImage } from "../src/pdf/build";
import { buildPsd, type PsdAssets, type Rgba } from "../src/psd/build";
import { qrShapes } from "../src/qr";
import { createMissingGlyphCheck, describeCodepoints } from "../src/textheight";
import type { Style } from "../src/types";

export const USAGE =
  "usage: npm run generate -- [master.master] [values.json|batch.csv|-] <outDir> " +
  "[--variant id] [--asset layerId=path] [--set id=value] [--format pdf|psd|all] [--two-file] " +
  "[--preset print|print-plates|psd|all] [--input-format json|csv] [--label file.label]\n" +
  "       npm run generate -- [master.master] [values.json|batch.csv|-] --check [same flags; writes nothing]\n" +
  "       npm run generate -- [master.master] --inspect\n" +
  "       npm run generate -- --master <file> <texture|none> <mask.png|none> <outDir> [config.json] " +
  "[--collab-left=file] [--collab-center=file] [--two-file]";

/** Which plates to write. A closed union, so "nothing" is unrepresentable
 *  and a run can never exit 0 having written zero files. */
export type FormatSet = "pdf" | "psd" | "all";
const wantsPdf = (f: FormatSet) => f !== "psd";
const wantsPsd = (f: FormatSet) => f !== "pdf";

const EXPORT_PRESETS: Record<string, { format: FormatSet; twoFile: boolean }> = {
  print: { format: "pdf", twoFile: false },
  "print-plates": { format: "pdf", twoFile: true },
  psd: { format: "psd", twoFile: false },
  all: { format: "all", twoFile: false },
};

export type GenerateArgs =
  | {
      mode: "legacy";
      /** Required: the legacy argv fills the old Lolev layer ids. */
      masterPath: string;
      texturePath: string;
      maskPath: string;
      outDir: string;
      configPath?: string;
      collabLeft?: string;
      collabCenter?: string;
      twoFile: boolean;
    }
  | {
      mode: "inspect";
      masterPath?: string;
    }
  | {
      mode: "generate";
      masterPath?: string;
      /** Where the fill comes from: JSON/CSV values (path, "-" for stdin, or
       *  nothing for an empty fill) or one saved .label — never both. */
      source: { kind: "values"; path?: string; format?: "json" | "csv" } | { kind: "label"; path: string };
      /** Absent only under `check`, which writes nothing. */
      outDir?: string;
      /** Validate every job and report errors and warnings; build nothing. */
      check?: true;
      variants: string[];
      assets: Record<string, string>;
      set: Record<string, string>;
      format: FormatSet;
      twoFile: boolean;
    };

const KNOWN_FLAGS = new Set([
  "inspect", "check", "two-file", "master", "values", "label", "out", "variant", "asset", "set", "format",
  "collab-left", "collab-center", "preset", "input-format",
]);

function parseFormat(raw: string): FormatSet {
  if (raw === "all" || raw === "pdf" || raw === "psd") return raw;
  throw new Error(`--format must be pdf, psd, or all\n${USAGE}`);
}

function kv(flag: string, raw: string): [string, string] {
  const i = raw.indexOf("=");
  if (i <= 0 || i === raw.length - 1) throw new Error(`--${flag} needs id=value\n${USAGE}`);
  return [raw.slice(0, i), raw.slice(i + 1)];
}

/** Parse argv into a generate / inspect / legacy job. `--flag value` and
 *  `--flag=value` both work; `--inspect`, `--check`, and `--two-file` are bare switches.
 *  Throws USAGE on anything malformed. */
export function parseGenerateArgs(argv: string[]): GenerateArgs {
  const positional: string[] = [];
  const singles: Record<string, string> = {};
  const variants: string[] = [];
  const assets: Record<string, string> = {};
  const set: Record<string, string> = {};
  let inspect = false;
  let check = false;
  let twoFile = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { positional.push(a); continue; }
    const eq = a.indexOf("=");
    const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
    if (!KNOWN_FLAGS.has(name)) throw new Error(`unknown flag --${name}\n${USAGE}`);
    if (name === "inspect" || name === "check" || name === "two-file") {
      if (eq >= 0) throw new Error(`--${name} does not take a value\n${USAGE}`);
      if (name === "inspect") inspect = true;
      else if (name === "check") check = true;
      else twoFile = true;
      continue;
    }
    const value = eq >= 0 ? a.slice(eq + 1) : argv[++i];
    if (value === undefined || value === "" || value.startsWith("--"))
      throw new Error(`--${name} needs a value\n${USAGE}`);
    if (name === "variant") { variants.push(value); continue; }
    if (name === "asset") { const [id, path] = kv("asset", value); assets[id] = path; continue; }
    if (name === "set") { const [id, v] = kv("set", value); set[id] = v; continue; }
    if (name in singles) throw new Error(`--${name} given twice\n${USAGE}`);
    singles[name] = value;
  }

  const flagMaster = singles.master;
  const posMaster = positional.find((p) => p.endsWith(".master"));
  const masterPath = flagMaster ?? posMaster;
  const rest = positional.filter((p) => p !== masterPath);

  if (inspect) {
    if (check || twoFile || singles.values || singles.label || singles.out || rest.length
      || singles.format || singles.preset || singles["input-format"] || variants.length || Object.keys(assets).length || Object.keys(set).length
      || singles["collab-left"] || singles["collab-center"])
      throw new Error(USAGE);
    return { mode: "inspect", ...(masterPath ? { masterPath } : {}) };
  }

  // Fewer than three positionals besides the master can only be the new form
  // (`[values|-] <out>`): the legacy argv needs texture, mask and out (#105).
  const newForm = !!(check || singles.values || singles.label
    || singles.out || singles.format || singles.preset || singles["input-format"] || variants.length || Object.keys(assets).length || Object.keys(set).length
    || rest.length < 3);
  if (newForm) {
    if (singles["collab-left"] || singles["collab-center"])
      throw new Error("use --asset collabLeft=file --variant collab\n" + USAGE);
    if (singles.label && singles.values) throw new Error(`--label cannot be combined with --values\n${USAGE}`);
    const preset = singles.preset ? EXPORT_PRESETS[singles.preset] : undefined;
    if (singles.preset && !Object.hasOwn(EXPORT_PRESETS, singles.preset))
      throw new Error(`unknown --preset "${singles.preset}"; choose print, print-plates, psd, or all\n${USAGE}`);
    if (preset && (singles.format || twoFile))
      throw new Error(`--preset cannot be combined with --format or --two-file; choose a preset or explicit flags\n${USAGE}`);
    const inputFormat = singles["input-format"];
    if (inputFormat !== undefined && inputFormat !== "json" && inputFormat !== "csv")
      throw new Error(`--input-format must be json or csv\n${USAGE}`);
    if (inputFormat && singles.label)
      throw new Error(`--input-format applies to values, not --label\n${USAGE}`);
    let valuesPath = singles.values;
    let outDir = singles.out;
    const leftover = [...rest];
    // --check writes nothing, so it needs no output directory: a lone
    // positional is the values file unless --values/--label already named
    // the source. Otherwise it reads as before (values + out), so appending
    // --check to a working command line just checks it.
    const sourceNamed = valuesPath !== undefined || !!singles.label;
    if (!outDir && (!check || leftover.length > (sourceNamed ? 0 : 1))) {
      if (!leftover.length) throw new Error(USAGE);
      outDir = leftover.pop()!;
    }
    if (valuesPath === undefined && leftover.length && !singles.label)
      valuesPath = leftover.shift()!;
    if (leftover.length) throw new Error(USAGE);
    if (inputFormat && valuesPath === undefined)
      throw new Error(`--input-format needs a values file or --values -\n${USAGE}`);
    return {
      mode: "generate",
      ...(masterPath ? { masterPath } : {}),
      source: singles.label
        ? { kind: "label", path: singles.label }
        : { kind: "values", ...(valuesPath !== undefined ? { path: valuesPath } : {}),
          ...(inputFormat ? { format: inputFormat } : {}) },
      ...(outDir ? { outDir } : {}),
      variants,
      assets,
      set,
      format: preset?.format ?? (singles.format ? parseFormat(singles.format) : "all"),
      twoFile: preset?.twoFile ?? twoFile,
      ...(check ? { check: true as const } : {}),
    };
  }

  // Not the new form, so three or more positionals: the legacy argv. It fills
  // the old Lolev layer ids (background, mask, the collab slots), which the
  // shipped Starter master partly lacks, so it must name its master.
  if (!masterPath) throw new Error(`the texture/mask/config form needs --master <file>\n${USAGE}`);
  const [texturePath, maskPath, outDir, configPath] = rest;
  if (rest.length > 4) throw new Error(USAGE);
  return {
    mode: "legacy",
    masterPath, texturePath, maskPath, outDir,
    ...(configPath ? { configPath } : {}),
    ...(singles["collab-left"] ? { collabLeft: singles["collab-left"] } : {}),
    ...(singles["collab-center"] ? { collabCenter: singles["collab-center"] } : {}),
    twoFile,
  };
}

const JOB_KEYS = new Set(["values", "variants", "files", "overrides"]);



export interface JobInput {
  values: Record<string, unknown>;
  /** Physical CSV line where this record starts (including the header). */
  sourceRow?: number;
  variants?: string[];
  files?: Record<string, string>;
  overrides?: LabelFile["overrides"];
}

function asJob(v: unknown): JobInput {
  if (!isPlain(v)) throw new Error("values JSON must be an object or an array of jobs");
  const asObject = Object.keys(v).every((k) => JOB_KEYS.has(k));
  if (asObject && "values" in v) {
    const { values, variants, files, overrides } = v;
    if (!isPlain(values)) throw new Error("values JSON must be an object or an array of jobs");
    if (variants !== undefined && (!Array.isArray(variants) || !variants.every((x) => typeof x === "string")))
      throw new Error("job variants must be an array of strings");
    if (files !== undefined && (!isPlain(files) || Object.values(files).some((x) => typeof x !== "string" || !x)))
      throw new Error("job files must be a map of layer id to path");
    if (overrides !== undefined) {
      if (!isPlain(overrides)) throw new Error("job overrides must be an object");
      for (const [k, patch] of Object.entries(overrides)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype")
          throw new Error("job overrides contain a forbidden key");
        if (!isPlain(patch)) throw new Error(`job override "${k}" must be an object`);
      }
    }
    return {
      values,
      ...(variants ? { variants: variants as string[] } : {}),
      ...(files ? { files: files as Record<string, string> } : {}),
      ...(overrides ? { overrides: overrides as LabelFile["overrides"] } : {}),
    };
  }
  return { values: v };
}

/** One job from a values-map or job object; N jobs from an array. */
export function parseJobs(json: unknown): JobInput[] {
  if (Array.isArray(json)) {
    if (!json.length) throw new Error("values JSON contains no jobs");
    return json.map((job, index) => {
      try { return asJob(job); }
      catch (e) { throw new Error(`job ${index + 1}: ${e instanceof Error ? e.message : e}; use a values object or {values, variants, files, overrides}`); }
    });
  }
  return [asJob(json)];
}

/** Strict comma-separated spreadsheet records. No trimming or value inference:
 * leading zeros, blank cells, spaces and embedded newlines are all values. */
export function parseCsvJobs(text: string): JobInput[] {
  const records: { cells: string[]; row: number }[] = [];
  const src = text.replace(/^\uFEFF/, "");
  let cells: string[] = [];
  let field = "";
  let state: "start" | "plain" | "quoted" | "closed" = "start";
  let line = 1;
  let row = 1;
  let touched = false;
  const malformed = (message: string): never => {
    throw new Error(`CSV row ${line}, column ${cells.length + 1}: ${message}; export comma-separated CSV with doubled quotes inside quoted cells`);
  };
  const finishField = () => { cells.push(field); field = ""; state = "start"; };
  const finishRecord = () => {
    finishField();
    // Ignore physically empty lines, not rows containing explicit empty cells.
    if (touched) records.push({ cells, row });
    cells = [];
    touched = false;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const newline = c === "\r" || c === "\n";
    const eol = c === "\r" && src[i + 1] === "\n" ? "\r\n" : c;
    if (state === "quoted") {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else state = "closed";
      } else {
        field += newline ? eol : c;
        if (newline) { line++; if (eol === "\r\n") i++; }
      }
      continue;
    }
    if (newline) {
      finishRecord();
      line++;
      row = line;
      if (eol === "\r\n") i++;
    } else if (c === ",") {
      touched = true;
      finishField();
    } else if (c === '"') {
      if (state !== "start") malformed("unexpected quote");
      touched = true;
      state = "quoted";
    } else {
      if (state === "closed") malformed("unexpected text after closing quote");
      touched = true;
      field += c;
      state = "plain";
    }
  }
  if (state === "quoted") malformed(`unterminated quoted cell starting in record at row ${row}`);
  if (touched) finishRecord();
  const header = records.shift();
  if (!header) throw new Error("CSV has no header; add a first row of layer ids from --inspect");
  const seen = new Set<string>();
  for (const id of header.cells) {
    if (!id || id.trim() !== id || seen.has(id)) {
      let problem = `whitespace around "${id}"`;
      if (!id) problem = "empty";
      else if (seen.has(id)) problem = `duplicate "${id}"`;
      throw new Error(`CSV header row ${header.row}: ${problem} header; use unique, exact layer ids from --inspect`);
    }
    seen.add(id);
  }
  if (!records.length) throw new Error("CSV contains no jobs; add data rows after the layer-id header");
  return records.map(({ cells, row }) => {
    if (cells.length !== header.cells.length)
      throw new Error(`CSV row ${row}: expected ${header.cells.length} fields, got ${cells.length}; include every header column and quote cells containing commas or newlines`);
    return { values: Object.fromEntries(header.cells.map((id, i) => [id, cells[i]])), sourceRow: row };
  });
}

function linesFromText(src: string, base: Style): TextLine[] {
  const d = parseDescription(src, base);
  const out: TextLine[] = [];
  if (d.header) out.push({ ...d.header, header: true });
  for (const l of d.lines) out.push(l);
  return out;
}

/** Whole layers each variant adds (an id the master already has is just an
 *  override of the master layer, not an addition). */
function addedLayers(master: Master): { layer: Layer; variant: string }[] {
  const masterIds = new Set(master.layers.map((l) => l.id));
  return master.variants.flatMap((v) => Object.entries(v.layers)
    .filter(([id, p]) => !masterIds.has(id) && p.kind)
    .map(([, p]) => ({ layer: p as Layer, variant: v.id })));
}

/** Layers a CLI job may fill, exactly as resolveLayers builds them: the
 *  master's and what the enabled variants add, with those variants' diffs
 *  applied. Given the label's overrides, a label-only layer (a whole-layer
 *  override carrying `kind`, which the app prints) is fillable too. */
function fillableById(
  master: Master, enabledVariants: string[], overrides?: LabelFile["overrides"],
): Map<string, Layer> {
  const { layers } = resolveLayers(master, enabledVariants, {}, overrides, { keepDisabled: true });
  return new Map(layers.map((l) => [l.id, l] as const));
}

function coerceOne(layer: Layer, raw: unknown): { value: LayerValue } | { error: string } {
  if (layer.kind === "text") {
    // Lines get the check a .label's stored lines get (linesProblem): a
    // "#fff" is widened and a "gold" refused, so the PDF prints what the
    // preview shows.
    if (Array.isArray(raw)) {
      const problem = linesProblem(raw);
      return problem ? { error: `Text ${problem}.` } : { value: raw as TextLine[] };
    }
    if (typeof raw === "string" || typeof raw === "number") {
      const s = String(raw);
      if (layer.input === "number" || layer.input === "code") return { value: widenValue(layer, s) };
      return { value: linesFromText(s, layer.style) };
    }
    return { error: "Expected text." };
  }
  if (typeof raw !== "string")
    return { error: layer.kind === "image" ? "Expected an image." : "Expected a code value." };
  return { value: raw };
}

/** JSON layer values → LabelFile.values. Unknown ids are errors, not dormant. */
export function coerceValues(
  master: Master,
  raw: Record<string, unknown>,
  enabledVariants: string[],
  layers = fillableById(master, enabledVariants),
): { values: Record<string, LayerValue>; errors: Record<string, string> } {
  const values: Record<string, LayerValue> = {};
  const errors: Record<string, string> = {};
  for (const [id, v] of Object.entries(raw)) {
    const layer = layers.get(id);
    if (!layer) { errors[id] = `Unknown layer "${id}".`; continue; }
    const r = coerceOne(layer, v);
    if ("error" in r) errors[id] = r.error;
    else values[id] = r.value;
  }
  return { values, errors };
}

export interface InspectReport {
  id: string;
  name: string;
  fontFamily: FontFamilyId;
  variants: { id: string; name: string }[];
  layers: {
    id: string;
    name: string;
    kind: LayerKind;
    input?: TextLayer["input"];
    symbology?: string;
    placeholder?: string;
    role?: "background" | "mask" | "printMask";
    variant?: string;
  }[];
}

export interface GenerateInput {
  master: Master;
  masterAssets: MasterAssets;
  values: Record<string, LayerValue>;
  enabledVariants: string[];
  overrides?: LabelFile["overrides"];
  extraImages: Record<string, { name: string; bytes: Uint8Array }>;
  format: FormatSet;
  /** Preserve the pre-#569 art + mask PDF pair instead of a print PDF. */
  twoFile?: boolean;
  assetRoot: string;
}

function inspectRow(l: Layer, variant?: string): InspectReport["layers"][number] {
  return {
    id: l.id,
    name: l.name,
    kind: l.kind,
    ...(l.kind === "text" && l.input ? { input: l.input } : {}),
    ...(l.kind === "barcode" || (l.kind === "text" && l.symbology) ? { symbology: l.symbology } : {}),
    ...(l.kind === "text" && l.placeholder ? { placeholder: l.placeholder } : {}),
    ...(l.kind === "image" && l.role && l.role !== "art" ? { role: l.role } : {}),
    ...(variant ? { variant } : {}),
  };
}

/** The fill contract a values JSON can key: master layers, then layers each
 *  variant adds (not overrides of existing ids). */
export function inspectMaster(master: Master): InspectReport {
  const layers = [
    ...master.layers.map((l) => inspectRow(l)),
    ...addedLayers(master).map(({ layer, variant }) => inspectRow(layer, variant)),
  ];
  return {
    id: master.id,
    name: master.name,
    fontFamily: master.fontFamily ?? "poppins",
    variants: master.variants.map((v) => ({ id: v.id, name: v.name })),
    layers,
  };
}

/** Override patches must fit the layer they patch — `layers` is that layer
 *  after the enabled variants, before the label's overrides: every field the
 *  layer already has keeps its type. Catches a hand-edited `size: "big"` here,
 *  with the layer id, instead of deep inside planning with no id at all.
 *  Fields the layer lacks pass — resolveLayers merges those as-is. An
 *  attachment (editLayers' ATOMIC_KEYS: guideX, guideY, binding, y) is one
 *  setting that legitimately switches between a string or number and an
 *  object, so it skips the walk; patchProblem and validateLayer check the
 *  whole value instead. A patch
 *  carrying `kind` for an id the master lacks is a whole label-only layer.
 *  Colours get patchProblem's check, which widens a 3-digit hex in place.
 *  An imported fontFamily only has to be well-formed here. */
export function checkOverrides(
  layers: Map<string, Layer>, overrides: LabelFile["overrides"],
): string[] {
  const errors: string[] = [];
  const walk = (path: string, have: unknown, patch: unknown) => {
    if (patch === null) return; // Validate the resulting layer below: only optional fields may clear.
    if (!isPlain(patch) || !isPlain(have)) {
      if (have !== undefined && typeof have !== typeof patch)
        errors.push(`override ${path}: expected ${typeof have}, got ${typeof patch}`);
      return;
    }
    for (const [k, v] of Object.entries(patch)) walk(`${path}.${k}`, have[k], v);
  };
  for (const [id, patch] of Object.entries(overrides ?? {})) {
    const layer = layers.get(id) ?? (patch?.kind ? ({} as Layer) : undefined);
    if (!layer) { errors.push(`Unknown layer "${id}".`); continue; }
    for (const [k, v] of Object.entries(patch ?? {}))
      if (!Object.hasOwn(ATOMIC_KEYS, k)) walk(`${id}.${k}`, (layer as unknown as Record<string, unknown>)[k], v);
    // The .label rule (files.ts's parseOverrides): a short hex is widened in
    // the stored patch, not just the merged copy validateLayer sees, so the
    // PDF prints the colour the preview shows; a "gold" is refused.
    const problem = patchProblem(patch as Record<string, unknown>);
    if (problem) { errors.push(`override ${id} ${problem}`); continue; }
    // A well-formed imported family passes here; whether the master or label
    // carries it is runGenerateJob's glyph pass, which names the layer.
    const merged = applyDiff(layer, patch);
    const family = (merged as { fontFamily?: string }).fontFamily;
    const imported = family && isImportedFontId(family) ? new Set([family]) : undefined;
    try { validateLayer(merged, `override ${id}`, imported); }
    catch (err) { errors.push(String(err)); }
  }
  return errors;
}

export function assertVariants(master: Master, ids: string[]): void {
  const unknown = ids.filter((id) => !master.variants.some((v) => v.id === id));
  if (unknown.length) throw new Error(`Unknown variant "${unknown.join('", "')}".`);
}

/** Job/label variants first, then CLI `--variant` ids that are not already on.
 *  A `.label` always carries `enabledVariants` (possibly `[]`), so `??` would
 *  drop the flag; union is how `--label x.label --variant collab` turns collab on. */
function mergeVariants(job: string[] | undefined, cli: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of [...(job ?? []), ...cli]) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export interface GenerateFile { name: string; bytes: Uint8Array }

export interface GenerateResult {
  title: string;
  basename: string;
  warnings: string[];
  files: GenerateFile[];
}

const errorText = (errors: Record<string, string>): string =>
  Object.entries(errors).map(([id, e]) => `${id}: ${e}`).join("\n");

// ponytail: per-process read cache; fonts and the logo are identical across a
// batch, so a 50-job run reads each file once instead of 50 times.
const assetCache = new Map<string, Buffer>();
function readAsset(assetRoot: string, ...parts: string[]): Buffer {
  const p = join(assetRoot, ...parts);
  let b = assetCache.get(p);
  if (!b) { b = readFileSync(p); assetCache.set(p, b); }
  return b;
}

/** A family's three faces: a bundled family's read from the asset root, an
 *  imported one's from the fonts the .master/.label carry (the label's own
 *  already merged over its master's by runGenerateJob). */
function fontPack(assetRoot: string, id: FontFamilyId, imported: MasterAssets["fonts"]): Assets["fonts"] {
  if (isImportedFontId(id)) {
    const font = imported?.[id];
    if (!font) throw new Error(`imported font family ${id} is not in the master or label`);
    return { regular: font.faces.regular.bytes, semibold: font.faces.semibold.bytes, bold: font.faces.bold.bytes };
  }
  const files = FONT_FAMILIES[id].files;
  const file = (n: string) => readAsset(assetRoot, "fonts", n);
  return { regular: file(files.regular), semibold: file(files.semibold), bold: file(files.bold) };
}

/** Each carried font's menu label and PostScript names, for messages and PSD type layers. */
const importedFamilies = (imported: MasterAssets["fonts"]): Map<ImportedFontId, FontFamily> =>
  new Map(Object.entries(imported ?? {}).map(([id, font]) => [id as ImportedFontId, importedFamily(font)]));

function asImage(name: string, bytes: Uint8Array): CollabImage {
  if (/\.svg$/i.test(name)) return { kind: "svg", svg: new TextDecoder().decode(bytes) };
  // The CLI has no browser to re-encode other types (the app turns WebP etc.
  // into PNG on load), and rasterKind would send them to the PNG decoder. An
  // extensionless name still reads as PNG, as it does in the app.
  const ext = /\.([^./\\]+)$/.exec(name)?.[1];
  if (ext && !EMBEDDABLE_RASTER.test(name))
    throw new Error(`${name}: ${ext.toUpperCase()} is not supported by the CLI — convert to PNG/JPEG.`);
  return { kind: rasterKind(name), bytes };
}

function roleLayerId(master: Master, role: "background" | "mask"): string | undefined {
  return master.layers.find((l) => l.kind === "image" && l.role === role)?.id;
}

/** Resolve the same image assignments for --check and the build. Page art
 *  belongs to a slot, not a stored image value, just as in the editor. */
function resolveJob(input: GenerateInput) {
  const { master, masterAssets, enabledVariants, values, overrides, extraImages } = input;
  const resolved = resolveLayers(master, enabledVariants, values, overrides);
  const files = new Map(Object.entries(masterAssets.customImages ?? {}));
  for (const layer of resolved.layers) {
    if (layer.kind !== "image") continue;
    const { id, role } = layer;
    if (role === "background" || role === "mask") {
      const file = extraImages[id] ?? extraImages[role] ?? masterAssets[role === "background" ? "texture" : "mask"];
      layer.asset = file ? PAGE_ART_ID[role] : "";
      if (file) files.set(layer.asset, file);
    } else if (extraImages[id]) {
      layer.asset = `cli-${id}`;
      while (files.has(layer.asset)) layer.asset += "-";
      files.set(layer.asset, extraImages[id]);
    }
  }
  for (const layer of resolved.layers) {
    if (layer.kind !== "image" || !layer.asset) continue;
    const file = files.get(layer.asset);
    if (!file) resolved.errors[layer.id] = `missing image asset "${layer.asset}"`;
    else if (layer.role === "printMask" && !/\.png$/i.test(file.name))
      resolved.errors[layer.id] = "use a transparent PNG for a mask layer";
  }
  return { ...resolved, files };
}

/** Resolve a master + values into print bytes (PDF and/or PSD). */
export async function buildLabel(input: GenerateInput): Promise<GenerateResult> {
  assertVariants(input.master, input.enabledVariants);
  setBleed(input.master.physical.bleedIn);
  const resolved = resolveJob(input);
  const { warnings } = resolved;
  if (Object.keys(resolved.errors).length) throw new Error(errorText(resolved.errors));

  const title = titleOf(resolved.layers);
  const stem = exportBase(resolved.layers);
  const defaultFamily: FontFamilyId = input.master.fontFamily ?? "poppins";
  const needed = new Set<FontFamilyId>([defaultFamily]);
  for (const l of resolved.layers)
    if (l.kind === "text" && l.fontFamily) needed.add(l.fontFamily);

  const imported = input.masterAssets.fonts;
  const fonts = fontPack(input.assetRoot, defaultFamily, imported);
  // The default family is listed too, as the SAME pack: a text layer may
  // name it explicitly (plan runs are then tagged with it), and newDoc
  // reuses the base embed for an identical pack rather than embedding twice (#90).
  const fontFamilies: NonNullable<Assets["fontFamilies"]> = {};
  for (const id of needed) fontFamilies[id] = id === defaultFamily ? fonts : fontPack(input.assetRoot, id, imported);

  const images: Record<string, CollabImage> = {};
  const planCustom: NonNullable<PlanAssets["custom"]> = {};
  const psdImages: Record<string, Rgba> = {};
  let imageDoc: PDFDocument | undefined;
  for (const [id, file] of resolved.files) {
    const img = asImage(file.name, file.bytes);
    if (id === PAGE_ART_ID.mask && img.kind !== "png") throw new Error("mask: mask must be a PNG");
    if (id === PAGE_ART_ID.background && img.kind === "svg")
      throw new Error("background: background must be a PNG or JPEG");
    images[id] = img;
    if (img.kind === "svg") {
      planCustom[id] = { aspect: svgAspect(img.svg), art: img };
    } else if (img.kind === "jpg" && !wantsPsd(input.format)) {
      imageDoc ??= await PDFDocument.create();
      const jpg = await imageDoc.embedJpg(img.bytes);
      planCustom[id] = { aspect: jpg.width / jpg.height };
    } else {
      const pixels = img.kind === "png"
        ? PNG.sync.read(Buffer.from(img.bytes.buffer, img.bytes.byteOffset, img.bytes.byteLength))
        : jpeg.decode(img.bytes);
      psdImages[id] = pixels;
      planCustom[id] = { aspect: pixels.width / pixels.height };
    }
  }

  const measure = await pdfMeasureFace(fontFamilies, defaultFamily);
  const { plan, tints } = prepareRasterTints(planLayers(resolved.layers, measure, {
    guides: guideLines(input.master), custom: planCustom,
  }, { output: true }));
  for (const { source, target, fill } of tints) {
    const img = images[source];
    if (img.kind === "svg") continue;
    // Only a PDF-only JPEG can still be encoded. Keep the source intact
    // for untinted placements and for layers with another fill.
    const original = psdImages[source] ??= jpeg.decode(img.bytes);
    const png = new PNG({ width: original.width, height: original.height });
    png.data.set(original.data);
    tintRgba(png.data, fill);
    if (wantsPdf(input.format)) images[target] = { kind: "png", bytes: PNG.sync.write(png) };
    psdImages[target] = png;
  }
  const pdfAssets: Assets = { fonts, fontFamilies, title, images };
  const maskPng = psdImages[PAGE_ART_ID.mask];
  const printAssets: Assets = maskPng ? {
    ...pdfAssets,
    maskPixels: {
      data: new Uint8ClampedArray(maskPng.data.buffer, maskPng.data.byteOffset, maskPng.data.byteLength),
      width: maskPng.width,
      height: maskPng.height,
    },
  } : pdfAssets;
  const psdAssets: PsdAssets = {
    fonts, fontFamily: defaultFamily, images: psdImages, importedFamilies: importedFamilies(imported),
  };
  const psdOpts = { layers: resolved.layers };
  const builds: [string, () => Promise<Uint8Array>][] = [];
  if (wantsPdf(input.format)) {
    if (input.twoFile) builds.push(
      [`${stem}.pdf`, () => buildArtPdf(plan, pdfAssets)],
      [`${stem}-mask.pdf`, () => buildMaskPdf(plan, pdfAssets)]);
    else builds.push([`${stem}.pdf`, () => buildPrintPdf(plan, printAssets)]);
  }
  if (wantsPsd(input.format)) builds.push(
    [`${stem}.psd`, () => buildPsd(plan, psdAssets, "art", psdOpts)],
    [`${stem}-mask.psd`, () => buildPsd(plan, psdAssets, "mask", psdOpts)]);
  const files = await Promise.all(builds.map(async ([name, build]) => ({ name, bytes: await build() })));
  return { title, basename: stem, warnings, files };
}

const DEFAULT_ASSET_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "assets");

export interface GenerateIo {
  argv: string[];
  cwd: string;
  readStdin?: () => string;
  readFile: (p: string) => Uint8Array;
  readFileText: (p: string) => string;
  writeFile: (p: string, bytes: Uint8Array) => void;
  exists: (p: string) => boolean;
  mkdir: (p: string) => void;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  assetRoot?: string;
}

function parseValuesJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`invalid values JSON: ${e instanceof Error ? e.message : e}; fix the JSON syntax, or use --input-format csv for spreadsheet input`);
  }
}

function outputNames(stem: string, format: FormatSet, twoFile: boolean): string[] {
  const names: string[] = [];
  if (wantsPdf(format)) {
    names.push(`${stem}.pdf`);
    if (twoFile) names.push(`${stem}-mask.pdf`);
  }
  if (wantsPsd(format)) names.push(`${stem}.psd`, `${stem}-mask.psd`);
  return names;
}

function loadMaster(io: GenerateIo, path: string | undefined): { master: Master; assets: MasterAssets } {
  if (!path) return { master: starterMaster(), assets: {} };
  return unpackMaster(io.readFile(resolve(io.cwd, path)));
}

function readImage(io: GenerateIo, p: string): { name: string; bytes: Uint8Array } {
  const abs = resolve(io.cwd, p);
  return { name: basename(p), bytes: io.readFile(abs) };
}

/** Argv + filesystem → generate / inspect. Exit 0 ok, 1 validation, 2 usage. */
export async function runGenerate(io: GenerateIo): Promise<number> {
  let args: GenerateArgs;
  try {
    args = parseGenerateArgs(io.argv);
  } catch (e) {
    io.stderr(`${e instanceof Error ? e.message : e}\n`);
    return 2;
  }
  try {
    return await runGenerateJob(io, args);
  } catch (e) {
    io.stderr(`${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
}

async function runGenerateJob(io: GenerateIo, args: GenerateArgs): Promise<number> {
  const assetRoot = io.assetRoot ?? DEFAULT_ASSET_ROOT;
  const warn = (w: string) => io.stderr(w.endsWith("\n") ? w : `${w}\n`);
  const emit = (result: GenerateResult, outDir: string) => {
    for (const w of result.warnings) warn(w);
    for (const f of result.files) {
      const dest = join(outDir, f.name);
      io.writeFile(dest, f.bytes);
      io.stdout(`wrote ${dest} (${(f.bytes.length / 1e6).toFixed(1)}MB)\n`);
    }
    // The print PDF carries the white ink, so an older --two-file run's mask
    // beside it would reach the printer as a second plate. Never deleted.
    const pdf = `${result.basename}.pdf`;
    const mask = join(outDir, `${result.basename}-mask.pdf`);
    const names = result.files.map((f) => f.name);
    if (names.includes(pdf) && !names.includes(`${result.basename}-mask.pdf`) && io.exists(mask))
      warn(`${mask} is from an older --two-file run; ${pdf} already includes the white ink, so don't send both.`);
  };

  if (args.mode === "inspect") {
    const { master } = loadMaster(io, args.masterPath);
    io.stdout(`${JSON.stringify(inspectMaster(master), null, 2)}\n`);
    return 0;
  }

  if (args.mode === "legacy") {
    const cfg = args.configPath
      ? parseConfigFile(io.readFileText(resolve(io.cwd, args.configPath)))
      : defaultConfig();
    const extraImages: GenerateInput["extraImages"] = {};
    if (args.texturePath !== "none") extraImages.background = readImage(io, args.texturePath);
    if (args.maskPath !== "none") extraImages.mask = readImage(io, args.maskPath);
    if (args.collabLeft) extraImages.collabLeft = readImage(io, args.collabLeft);
    if (args.collabCenter) extraImages.collabCenter = readImage(io, args.collabCenter);
    const { master, assets: masterAssets } = loadMaster(io, args.masterPath);
    const converted = convertConfigV1(cfg, !!(args.collabLeft || args.collabCenter), master);
    for (const w of converted.warnings) warn(w);
    const coerced = coerceValues(master, converted.label.values, converted.label.enabledVariants);
    if (Object.keys(coerced.errors).length) throw new Error(errorText(coerced.errors));
    const result = await buildLabel({
      master,
      masterAssets,
      values: coerced.values,
      enabledVariants: converted.label.enabledVariants,
      overrides: converted.label.overrides,
      extraImages,
      format: "all",
      twoFile: args.twoFile,
      assetRoot,
    });
    const outDir = resolve(io.cwd, args.outDir);
    io.mkdir(outDir);
    emit(result, outDir);
    return 0;
  }

  const { master, assets: masterAssets } = loadMaster(io, args.masterPath);

  let jobs: JobInput[];
  const labelExtras: GenerateInput["extraImages"] = {};
  if (args.source.kind === "label") {
    const unpacked = unpackLabel(io.readFile(resolve(io.cwd, args.source.path)));
    if (!unpacked.label)
      throw new Error("this CLI opens v3 .label files; open and re-save in Captiva first");
    const lab = unpacked.label;
    if (lab.approval)
      warn("This label has an artwork approval. CLI output is not an approved reprint; use the saved proof PDFs for an exact reprint.");
    if (lab.masterId !== master.id)
      throw new Error(`label masterId "${lab.masterId}" does not match master "${master.id}"`);
    // An old label's image scale folds into w/h against its master.
    jobs = [{ values: lab.values, variants: lab.enabledVariants, overrides: foldLabelScale(lab, master).overrides }];
    if (unpacked.assets.texture) labelExtras.background = unpacked.assets.texture;
    if (unpacked.assets.mask) labelExtras.mask = unpacked.assets.mask;
    for (const [id, a] of Object.entries(unpacked.assets.customImages ?? {}))
      masterAssets.customImages = { ...masterAssets.customImages, [id]: a };
    // The label's own fonts first, then its master's (same id = same bytes).
    if (unpacked.assets.fonts) masterAssets.fonts = { ...masterAssets.fonts, ...unpacked.assets.fonts };
  } else {
    const valuesPath = args.source.path;
    const format = args.source.format ?? (valuesPath && extname(valuesPath).toLowerCase() === ".csv" ? "csv" : "json");
    let text: string | undefined;
    if (valuesPath === "-") {
      text = io.readStdin?.();
      if (text === undefined || text === "") throw new Error(`values ${format.toUpperCase()} on stdin is empty; pipe input or name a values file`);
    } else if (valuesPath) {
      text = io.readFileText(resolve(io.cwd, valuesPath));
    }
    if (text === undefined) jobs = parseJobs({});
    else if (format === "csv") jobs = parseCsvJobs(text);
    else jobs = parseJobs(parseValuesJson(text));
  }

  // Pass 1: validate every job, read every input, and claim every output
  // name before anything is built or written, so a batch fails whole.
  // `--check` stops after this pass.
  const errors: string[] = [];
  const glyphChecks = new Map<FontFamilyId, ReturnType<typeof createMissingGlyphCheck>>();
  const missingGlyphs = (layer: TextLayer, family: FontFamilyId): number[] => {
    let fn = glyphChecks.get(family);
    if (!fn) glyphChecks.set(family, fn = createMissingGlyphCheck(fontPack(assetRoot, family, masterAssets.fonts)));
    return fn(layer);
  };
  let families: Map<ImportedFontId, FontFamily> | undefined; // built on the first error that names one
  const familyLabel = (id: FontFamilyId) => fontFamily(id, families ??= importedFamilies(masterAssets.fonts)).label;
  const dests = new Map<string, string>();
  const prepared = jobs.map((job, index) => {
    const context = `job ${index + 1}${job.sourceRow ? ` (CSV row ${job.sourceRow})` : ""}`;
    const errorsForJob: string[] = [];
    const fail = (e: unknown) => { errorsForJob.push(e instanceof Error ? e.message : String(e)); };
    const report = () => {
      for (const error of errorsForJob) {
        let remedy = "Correct this layer's value/override using its --inspect type (barcodes need valid digits and checksum).";
        if (/duplicate output/.test(error))
          remedy = "Give each job a distinct name/title; check --set overlays.";
        else if (/[Uu]nknown.*(?:layer|variant)/.test(error))
          remedy = "Use --inspect for valid layer/variant ids; enable the layer's variant if needed.";
        else if (/font|cannot print/.test(error))
          remedy = "Choose a font containing these characters and save it in the master/label.";
        else if (/image|ENOENT|file|PNG|JPEG/.test(error))
          remedy = "Check asset paths relative to your working directory; use supported PNG/JPEG/SVG artwork.";
        else if (/QR/.test(error))
          remedy = "Shorten the QR value or choose a lower error correction level.";
        errors.push(`${context}: ${error}\n  Remedy: ${remedy}`);
      }
    };
    const variants = mergeVariants(job.variants, args.variants);
    try { assertVariants(master, variants); }
    catch (e) { fail(e); report(); return null; }
    const base = fillableById(master, variants);
    const fillable = fillableById(master, variants, job.overrides);
    const activeEntries = <T>(entries: Record<string, T> = {}): Record<string, T> =>
      Object.fromEntries(Object.entries(entries).filter(([id]) => {
        if (args.source.kind !== "label" || fillable.has(id)) return true;
        warn(`Dormant layer "${id}" skipped.`);
        return false;
      }));
    const overrides = activeEntries(job.overrides);
    const coerced = coerceValues(master, { ...activeEntries(job.values), ...args.set }, variants, fillable);
    if (Object.keys(coerced.errors).length) fail(errorText(coerced.errors));
    errorsForJob.push(...checkOverrides(base, overrides));
    const files = { ...job.files, ...args.assets };
    const extraImages: GenerateInput["extraImages"] = { ...labelExtras };
    for (const [id, path] of Object.entries(files)) {
      if (id === "background" || id === "mask") {
        if (!roleLayerId(master, id)) { fail(`master "${master.id}" has no ${id} layer to take "${path}"`); continue; }
      } else if (!fillable.has(id)) { fail(`Unknown layer "${id}".`); continue; }
      else if (fillable.get(id)?.kind !== "image") { fail(`${id}: expected an image layer.`); continue; }
      try { extraImages[id] = readImage(io, path); } catch (e) { fail(e); }
    }
    const input = {
      master, masterAssets, values: coerced.values, enabledVariants: variants,
      overrides, extraImages, format: args.format, twoFile: args.twoFile, assetRoot,
    };
    const resolved = resolveJob(input);
    if (Object.keys(resolved.errors).length) fail(errorText(resolved.errors));
    // Without --check, buildLabel reports these warnings as it builds.
    if (args.check) for (const w of resolved.warnings) warn(`${context}: ${w}`);
    // Reject unencodable QR values, missing glyphs and unavailable fonts
    // before building, naming the layer rather than failing mid-batch.
    for (const l of resolved.layers) {
      if (l.kind === "qr") {
        // Use the print encoder and resolved options, including UTF-8 capacity.
        try { qrShapes(l.value, { style: l.qrStyle, ecLevel: l.ecLevel, rotation: l.rotation }); }
        catch (e) { fail(`${l.id}: ${e instanceof Error ? e.message : e}`); }
        continue;
      }
      if (l.kind !== "text") continue;
      const family = l.fontFamily ?? master.fontFamily ?? "poppins";
      let missing: number[];
      try { missing = missingGlyphs(l, family); }
      catch (e) { fail(`${l.id}: ${e instanceof Error ? e.message : e}`); continue; }
      if (missing.length) fail(`${l.id}: cannot print ${describeCodepoints(missing)} in ${familyLabel(family)}`);
    }
    const stem = exportBase(resolved.layers);
    for (const name of outputNames(stem, args.format, args.twoFile)) {
      const owner = dests.get(name);
      if (owner) fail(`duplicate output file "${name}" (already claimed by ${owner})`);
      else dests.set(name, context);
    }
    report();
    return input;
  });
  if (errors.length) throw new Error(errors.join("\n"));
  if (args.check) {
    io.stdout(`check: ${jobs.length} job${jobs.length === 1 ? "" : "s"} OK\n`);
    return 0;
  }

  // Pass 2: build every job in memory, then write. A decode or build failure
  // in job N leaves nothing of jobs 1..N-1 on disk. (ponytail: whole batch
  // buffered; stage to a temp dir instead if batches outgrow RAM.)
  const results: GenerateResult[] = [];
  for (const [index, p] of prepared.entries()) {
    if (!p) continue;
    try { results.push(await buildLabel(p)); }
    catch (e) {
      const row = jobs[index].sourceRow;
      throw new Error(`job ${index + 1}${row ? ` (CSV row ${row})` : ""}: ${e instanceof Error ? e.message : e}\n  Remedy: check this job's artwork encoding and export settings; no batch outputs were written.`);
    }
  }
  // parseGenerateArgs guarantees an outDir whenever check is off.
  const outDir = resolve(io.cwd, args.outDir!);
  io.mkdir(outDir);
  for (const r of results) emit(r, outDir);
  return 0;
}
