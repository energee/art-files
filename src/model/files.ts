import { FONT_FAMILIES, isImportedFontId } from "../fontCatalog";
// src/model/files.ts — v3 .master and v3/v4 .label file containers. Same ZIP layout
// as before: master.json or label.json plus the asset role directories
// labelfile.ts's packAssets/extractAssets own (texture/<name>, mask/<name>,
// custom/<assetId>/<name>, fonts/<hex>/...), so the two containers cannot drift. Opening
// refuses a v1 master.json (Label Lab 0.1.116 is the last build that
// converts one), hands a v2 label.json back as `v2` because it needs the
// master to convert, returns a v1 config.json raw for parseConfigFile +
// convertConfigV1. Approved labels write v4; other files still write v3.
// The legacy '{' sniff for JSON-only .master files
// stays. Replaces the v1 .master packer and the v2 half of src/labelfile.ts.
import { strFromU8, strToU8, zipSync, type Zippable } from "fflate";
import type { LabelFile, Master, PrintApproval } from "./layers";
import { linesProblem, parseMaster, patchProblem, validateLayer, type Layer, type LayerValue } from "./layers";
import { t } from "@/i18n";
import { applyDiff } from "./resolveLayers";
import type { LabelFileV2 } from "./types";
import { parseLabelFile } from "./labelfile";
import { unpackArchive, extractAssets, legacyJsonText, packAssets, type LabelAssets } from "../labelfile";

/** The template assets a master carries: the master-owned subset of the
 *  .label roles, plus the fonts its layers import. A label's own embedded art
 *  always wins over the master's. */
export type MasterAssets = Pick<LabelAssets, "texture" | "mask" | "customImages" | "fonts">;

export const MASTER_EXT = ".master";

const MASTER_FORMAT_VERSION = 3;
/** v4 prevents pre-approval readers from silently dropping approval on Save.
 * The editor still uses the v3 layer model; only the wire format changes. */
export const APPROVED_LABEL_FORMAT_VERSION = 4;

/** A file saved by a later Captiva must not be read as an older format:
 *  converting it as legacy, then saving, would silently downgrade it (#429). */
function rejectNewerFormat(version: unknown, kind: string, supportedVersion: number): void {
  if (typeof version === "number" && version > supportedVersion)
    throw new Error(t("This {{kind}} was made by a newer version of Captiva (format {{version}}). Update Captiva to open it.", { kind, version }));
}

// --- .master --------------------------------------------------------------

export function serializeMaster(m: Master): string {
  return JSON.stringify(m, null, 2);
}

/** A master.json → v3. A v1 file is refused with the release that still
 *  converts it, as is a newer format; anything else must already be v3 and
 *  goes through parseMaster's own loud fail(). `importedFonts` are the
 *  imported font ids the .master carries. */
export function parseMasterJson(json: unknown, importedFonts?: ReadonlySet<string>): Master {
  const version = (json as { formatVersion?: unknown } | null)?.formatVersion;
  if (version === 1)
    throw new Error(t("This master is from Label Lab 0.1.36 or earlier. Open it in Label Lab 0.1.116 and save it to update it."));
  rejectNewerFormat(version, "master", MASTER_FORMAT_VERSION);
  return parseMaster(json, importedFonts);
}

/** The display name a master forked by Save Master As… takes: the file the
 *  user just named it, minus directories and extension. Without it the library
 *  would list two masters with the same name — there is no master-name field
 *  anywhere in the UI to tell them apart afterwards. Empty for a path with no
 *  usable basename, which the caller reads as "keep the name you had".
 *  Accepts a POSIX path, a Windows path, or a bare file name. */
export function masterNameFromFile(file: string): string {
  return file.split(/[/\\]/).pop()?.replace(/\.[^.]+$/, "").trim() ?? "";
}

export function packMaster(m: Master, assets: MasterAssets): Uint8Array {
  const zip: Zippable = { "master.json": strToU8(serializeMaster(m)) };
  packAssets(zip, assets);
  return zipSync(zip);
}

/** The metadata boundary shared by Open, health inspection and repair.
 * Call only after unpackArchive has validated the archive's integrity. */
export function masterJsonEntry(entries: Record<string, Uint8Array>): Uint8Array {
  const entry = entries["master.json"];
  if (entry) return entry;
  if (entries["label.json"] || entries["config.json"])
    throw new Error(t("This is a label document. Use Open Label to open it, or choose a .master file for Open Master."));
  throw new Error(t("This ZIP has no master document (master.json). Choose a .master file saved by Captiva. If this was your master, restore a complete copy or backup."));
}

export function unpackMaster(bytes: Uint8Array): { master: Master; assets: MasterAssets } {
  const legacy = legacyJsonText(bytes); // a legacy JSON-only master, no assets
  if (legacy !== undefined) return { master: parseMasterJson(JSON.parse(legacy)), assets: {} };
  const entries = unpackArchive(bytes);
  const entry = masterJsonEntry(entries);
  // Assets first: a layer may name an imported font only this file carries.
  const assets = extractAssets(entries);
  return { master: parseMasterJson(JSON.parse(strFromU8(entry)), new Set(Object.keys(assets.fonts ?? {}))), assets };
}

// --- .label ---------------------------------------------------------------

export function serializeLabel(l: LabelFile): string {
  return JSON.stringify(l.approval === undefined ? l : { ...l, formatVersion: APPROVED_LABEL_FORMAT_VERSION }, null, 2);
}

function badLabel(message: string): never { throw new Error(t("Invalid label file: {{message}}", { message })); }

/** A JSON object (not null, not an array). */
export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Only the strings of an untrusted array; anything else becomes []. */
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);

/** What is wrong with one stored value, or undefined. A value is a string or
 *  text lines — the two shapes resolveLayers' putValue can place (#392) —
 *  and each line needs string text and a printable fill and ink plate (a
 *  3-digit hex is widened in place; see layers.ts's styleProblem). */
function valueProblem(val: unknown): string | undefined {
  if (typeof val === "string") return undefined;
  return Array.isArray(val) ? linesProblem(val) : t("is not text or a string");
}

function parseValues(v: unknown): Record<string, LayerValue> {
  if (!isRecord(v)) return {};
  for (const [id, val] of Object.entries(v)) {
    const problem = valueProblem(val);
    if (problem) badLabel(t("value for \"{{id}}\" {{problem}}", { id, problem }));
  }
  return v as Record<string, LayerValue>;
}

/** Override keys the renderer does geometry with: a finite number, or null
 *  (applyDiff's "delete this key"). `scale` is read from older files only,
 *  then folded into w/h when the label opens (resolveLayers.ts foldLabelScale). */
const NUMERIC_KEYS = ["x", "size", "leading", "headerScale", "width", "min", "max", "w", "h", "scale", "moduleW"];

/** Overrides by layer id (#392). A patch carrying `kind` is a whole added
 *  layer: it must name its own id, and the layer resolveLayers builds from it
 *  (applyDiff, so a null-cleared optional field is simply absent) must pass
 *  validateLayer like a master's. Any other patch is a partial diff, so only
 *  its geometry and font are checked. A fontFamily must be bundled or a
 *  well-formed imported id: whether the label or its master carries that
 *  font is checked by openProject once the master is resolved (the label
 *  alone can't see its master's fonts). */
function parseOverrides(v: unknown): LabelFile["overrides"] {
  if (v == null) return undefined;
  if (!isRecord(v)) badLabel(t("overrides is not an object"));
  for (const [id, p] of Object.entries(v)) {
    if (!isRecord(p)) badLabel(t("override \"{{id}}\" is not an object", { id }));
    const family = p.fontFamily;
    if (family != null && (typeof family !== "string" || !(Object.hasOwn(FONT_FAMILIES, family) || isImportedFontId(family))))
      throw new Error(t("Unknown label font family: {{family}}", { family }));
    const problem = patchProblem(p);
    if (problem) badLabel(t("override \"{{id}}\" {{problem}}", { id, problem }));
    if (p.kind !== undefined) {
      if (p.id !== id) badLabel(t("added layer \"{{id}}\" has a mismatched id", { id }));
      // fontFamily was checked above; carrying it is openProject's check.
      try { validateLayer(applyDiff({} as Layer, { ...p, fontFamily: undefined } as never), "label override"); }
      catch (err) {
        const prefix = t("Invalid master file: {{message}}", { message: "" });
        const message = (err as Error).message;
        badLabel(message.startsWith(prefix) ? message.slice(prefix.length) : message);
      }
      continue;
    }
    for (const k of NUMERIC_KEYS)
      if (p[k] != null && !Number.isFinite(p[k])) badLabel(t("override \"{{id}}\" has invalid {{key}}", { id, key: k }));
    const y = p.y;
    if (y != null && !Number.isFinite(y) && !(isRecord(y) && typeof y.below === "string" && Number.isFinite(y.gap)))
      badLabel(t("override \"{{id}}\" has invalid y", { id }));
  }
  return v as LabelFile["overrides"];
}

/** The bench of values and variants a rebind set aside. A bad benched value is
 *  dropped, not fatal: nothing draws it, and refusing the whole label over it
 *  would lose everything else (the v2 parser in labelfile.ts is as lenient). */
function parseDormant(v: unknown): LabelFile["dormant"] {
  if (!v || typeof v !== "object") return undefined;
  const d = v as Record<string, unknown>;
  const values = isRecord(d.values)
    ? Object.fromEntries(Object.entries(d.values).filter(([, val]) => !valueProblem(val))) : {};
  return {
    values: values as Record<string, LayerValue>,
    variants: strings(d.variants),
    ...(Array.isArray(d.variantOrder) && d.variantOrder.every((id) => typeof id === "string")
      ? { variantOrder: d.variantOrder as string[] } : {}),
  };
}

function parseApproval(value: unknown): PrintApproval {
  const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  if (isRecord(value)) {
    const { approvedAt, artwork, dpi, bleedIn, cmyk, profile, pair } = value;
    if (typeof approvedAt === "number" && Number.isSafeInteger(approvedAt) && approvedAt > 0 && approvedAt <= 8.64e15
      && digest(artwork) && typeof dpi === "number" && Number.isFinite(dpi) && dpi > 0
      && typeof bleedIn === "number" && Number.isFinite(bleedIn) && bleedIn >= 0
      && typeof pair === "boolean" && typeof cmyk === "boolean" && (profile === undefined || (cmyk && digest(profile)))) {
      return { approvedAt, artwork, dpi, bleedIn, cmyk, pair, ...(profile && { profile }) };
    }
  }
  badLabel(t("The artwork approval record is invalid."));
}

/** A label.json of any generation: v3/v4 parse to the v3 editor model,
 *  retaining approvals already saved in v3; v2 comes back tagged
 *  (convertLabelV2 needs the master); only a missing formatVersion (the v1
 *  `{version: 1}` config) or 1 is tagged legacy for parseConfigFile +
 *  convertConfigV1. A newer or unrecognized formatVersion throws (#429). */
export function parseLabel(json: unknown): LabelFile | { v2: LabelFileV2 } | { legacy: unknown } {
  if (!json || typeof json !== "object") throw new Error(t("Not a label file."));
  const o = json as Record<string, unknown>;
  if (o.formatVersion === 2) return { v2: parseLabelFile(json) as LabelFileV2 };
  if (o.formatVersion === undefined || o.formatVersion === 1) return { legacy: json };
  rejectNewerFormat(o.formatVersion, "label", APPROVED_LABEL_FORMAT_VERSION);
  if (o.formatVersion !== 3 && o.formatVersion !== APPROVED_LABEL_FORMAT_VERSION)
    throw new Error(t("Unsupported label formatVersion: {{version}}", { version: JSON.stringify(o.formatVersion) }));
  if (typeof o.masterId !== "string" || !o.masterId) throw new Error(t("Label file is missing its masterId."));
  const dormant = parseDormant(o.dormant);
  const overrides = parseOverrides(o.overrides);
  return {
    formatVersion: 3,
    masterId: o.masterId,
    ...(o.approval === undefined ? {} : { approval: parseApproval(o.approval) }),
    ...(typeof o.masterHint === "string" ? { masterHint: o.masterHint } : {}),
    enabledVariants: strings(o.enabledVariants),
    values: parseValues(o.values),
    ...(overrides ? { overrides } : {}),
    ...(dormant ? { dormant } : {}),
  };
}

export function packLabel(l: LabelFile, assets: LabelAssets): Uint8Array {
  const zip: Zippable = { "label.json": strToU8(serializeLabel(l)) };
  packAssets(zip, assets);
  return zipSync(zip);
}

/** The .label with `art`'s assets and `label`'s label.json: a crash-recovery
 *  snapshot put back together (recovery.ts). Both are .label ZIPs. */
export function joinLabel(art: Uint8Array, label: Uint8Array): Uint8Array {
  return zipSync({ ...unpackArchive(art), ...unpackArchive(label) }, { level: 0 });
}

/** Unpack a .label ZIP of any generation: exactly one of `label` (v3/v4),
 *  `v2` (label.json v2) or `legacy` (the raw config.json v1 string, or a
 *  label.json with no formatVersion or formatVersion 1), plus whatever assets
 *  it holds. A newer or unrecognized label.json formatVersion throws. */
export function unpackLabel(bytes: Uint8Array): {
  label?: LabelFile; v2?: LabelFileV2; legacy?: string; assets: LabelAssets;
} {
  const entries = unpackArchive(bytes);
  const configEntry = entries["config.json"];
  const labelEntry = entries["label.json"];
  // Check the document kind before assets, so a wrong ZIP gives opening
  // advice rather than an unrelated asset error (same order as unpackMaster).
  if (!configEntry && !labelEntry) {
    if (entries["master.json"])
      throw new Error(t("This is a master document. Use Open Master to open it, or choose a .label file for Open Label."));
    throw new Error(t("This ZIP has no label document (label.json/config.json). Choose a .label file saved by Captiva. If this was your label, restore a complete copy or backup."));
  }
  const assets = extractAssets(entries);
  if (!labelEntry) return { legacy: strFromU8(configEntry), assets };
  const text = strFromU8(labelEntry);
  const parsed = parseLabel(JSON.parse(text));
  if ("v2" in parsed) return { v2: parsed.v2, assets };
  if ("legacy" in parsed) return { legacy: text, assets };
  return { label: parsed, assets };
}
