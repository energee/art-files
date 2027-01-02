import { strFromU8 } from "fflate";
import { isImportedFontId } from "@/fontCatalog";
import { t } from "@/i18n";
import { legacyJsonText, unpackArchive } from "@/labelfile";
import { errMsg } from "@/lib/utils";
import { isSaveArtifact } from "@/saveArtifacts";
import { isRecord, parseLabel, parseMasterJson } from "./files";

export type UsageKind = "master" | "label";
export type UsageStatus = "resolved" | "missing" | "unknown" | "stale" | "redirected" | "ambiguous" | "invalid";
export interface UsageFile {
  /** Always relative to the explicitly selected folder. */
  path: string;
  kind: UsageKind;
  id?: string;
  name?: string;
  hint?: string;
  error?: string;
}
export interface UsageScan {
  root: string;
  native: boolean;
  files: UsageFile[];
  /** False after skipped links, inaccessible directories or scan limits. */
  complete: boolean;
  issues: { path: string; detail: string }[];
}
interface UsageDependency {
  label: UsageFile;
  status: UsageStatus;
  masters: UsageFile[];
  hintedPath?: string;
  hintedMaster?: UsageFile;
}
interface UsageGroup {
  id: string;
  masters: UsageFile[];
  labels: UsageDependency[];
}

export function usageKind(path: string): UsageKind | undefined {
  if (isSaveArtifact(path)) return;
  if (/\.master$/i.test(path)) return "master";
  if (/\.label$/i.test(path)) return "label";
}

/** Metadata only: never inflate artwork or fonts and never keep archive bytes.
 * The ordinary parsers validate document structure; this is not an artwork or
 * font-health check. IDs remain useful for duplicate detection on invalid data. */
export function inspectUsageBytes(bytes: Uint8Array, path: string, kind: UsageKind): UsageFile {
  const file: UsageFile = { path, kind };
  try {
    const legacy = kind === "master" ? legacyJsonText(bytes) : undefined;
    let text = legacy;
    if (text === undefined) {
      const seen = new Set<string>();
      const entries = unpackArchive(bytes, (name) => {
        if (!/^(master|label|config)\.json$/.test(name)) return false;
        if (seen.has(name)) throw new Error(t("Usage archive contains duplicate metadata entries."));
        seen.add(name);
        return true;
      });
      const entry = entries[`${kind}.json`];
      if (!entry) throw new Error(t("Usage metadata is missing or unsupported."));
      text = strFromU8(entry);
    }
    const json: unknown = JSON.parse(text);
    if (isRecord(json)) {
      const id = kind === "master" ? json.id : json.masterId;
      if (typeof id === "string" && id) file.id = id;
      if (kind === "label" && typeof json.masterHint === "string") file.hint = json.masterHint;
    }
    if (kind === "master") {
      // Accept well-formed imported font declarations without loading their
      // bytes. Missing/invalid fonts belong in Master health, not usage.
      const fonts = new Set<string>();
      const font = (value: unknown) => {
        if (isRecord(value) && typeof value.fontFamily === "string" && isImportedFontId(value.fontFamily)) fonts.add(value.fontFamily);
      };
      font(json);
      if (isRecord(json)) {
        if (Array.isArray(json.layers)) json.layers.forEach(font);
        if (Array.isArray(json.variants)) for (const variant of json.variants) {
          if (isRecord(variant) && isRecord(variant.layers)) Object.values(variant.layers).forEach(font);
        }
      }
      file.name = parseMasterJson(json, fonts).name;
    } else {
      const label = parseLabel(json);
      if ("legacy" in label) throw new Error(t("Usage metadata is missing or unsupported."));
      const data = "v2" in label ? label.v2 : label;
      file.id = data.masterId;
      file.hint = data.masterHint;
    }
  } catch (error) {
    file.error = errMsg(error);
  }
  return file;
}

/** Strict relative inventory paths. Directory-input paths cannot escape their
 * selection or introduce aliases through dot segments, separators or drives. */
export function safeUsagePath(path: string): boolean {
  return !!path && !path.includes("\\") && !/[\0:]/.test(path) && !path.startsWith("/")
    && path.split("/").every((part) => !!part && part !== "." && part !== "..");
}

function collapse(path: string): string | undefined {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

/** Returns only a lookup key, never a path to read. Absolute hints are usable
 * only on desktop and only when lexically contained in the selected root. */
export function usageHintPath(labelPath: string, hint: string | undefined, scan: Pick<UsageScan, "root" | "native">): string | undefined {
  if (!hint || /[\0]/.test(hint)) return;
  const path = hint.replace(/\\/g, "/");
  if (!/\.master$/i.test(path)) return;
  if (/^(?:[a-z]:\/|\/)/i.test(path)) {
    if (!scan.native) return;
    const windows = /^[a-z]:\//i.test(path) || path.startsWith("//");
    const nativeRoot = scan.root.replace(/\\/g, "/");
    if (windows !== (/^[a-z]:\//i.test(nativeRoot) || nativeRoot.startsWith("//"))) return;
    const root = collapse(nativeRoot);
    const absolute = collapse(path);
    if (root === undefined || absolute === undefined) return;
    const key = windows ? absolute.toLowerCase() : absolute;
    const prefix = windows ? root.toLowerCase() : root;
    if (prefix && !key.startsWith(`${prefix}/`)) return;
    return absolute.slice(root.length + (root ? 1 : 0));
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(path)) return;
  return collapse(`${labelPath.slice(0, labelPath.lastIndexOf("/") + 1)}${path}`);
}

export function analyzeMasterUsage(scan: UsageScan): { groups: UsageGroup[]; invalid: UsageFile[] } {
  const groups = new Map<string, UsageGroup>();
  const group = (id: string) => {
    let result = groups.get(id);
    if (!result) { result = { id, masters: [], labels: [] }; groups.set(id, result); }
    return result;
  };
  const windows = scan.native && /^(?:[a-z]:|[/\\]{2})/i.test(scan.root);
  const pathKey = (path: string) => windows ? path.toLowerCase() : path;
  const byPath = new Map<string, UsageFile[]>();
  for (const file of scan.files) {
    if (file.kind !== "master") continue;
    if (file.id) group(file.id).masters.push(file);
    const key = pathKey(file.path);
    const files = byPath.get(key) ?? [];
    files.push(file); byPath.set(key, files);
  }
  const invalid = scan.files.filter((file) => file.error !== undefined);
  for (const label of scan.files) {
    if (label.kind !== "label" || !label.id || label.error) continue;
    const target = group(label.id);
    const hintedPath = usageHintPath(label.path, label.hint, scan);
    const hinted = hintedPath === undefined ? [] : byPath.get(pathKey(hintedPath)) ?? [];
    let status: UsageStatus;
    if (target.masters.length > 1 || hinted.length > 1) status = "ambiguous";
    else if (hinted[0]?.id && hinted[0].id !== label.id) status = "redirected";
    else if (target.masters[0]?.error || hinted[0]?.error) status = "invalid";
    else if (target.masters.length) {
      status = label.hint && (hintedPath === undefined || pathKey(hintedPath) !== pathKey(target.masters[0].path)) ? "stale" : "resolved";
    } else status = hintedPath !== undefined && scan.complete ? "missing" : "unknown";
    target.labels.push({ label, status, masters: target.masters, hintedPath, hintedMaster: hinted[0] });
  }
  return { groups: [...groups.values()].sort((a, b) => a.id.localeCompare(b.id)), invalid };
}
