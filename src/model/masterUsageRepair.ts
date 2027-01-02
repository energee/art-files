import { strFromU8, strToU8, Unzip, UnzipInflate, zipSync } from "fflate";
import { t } from "@/i18n";
import { APPROVED_LABEL_FORMAT_VERSION, isRecord, parseLabel } from "./files";

/** Preserve every archive entry, including unknown future data. Change only
 * masterHint and the approval version guard; do not use a lossy model packer. */
export function repairUsageLabel(bytes: Uint8Array, masterId: string, oldHint: string, newHint: string): Uint8Array {
  const entries: Record<string, Uint8Array> = Object.create(null);
  const seen = new Set<string>();
  let total = 0;
  const malformed = () => new Error(t("The label archive cannot be repaired without losing data."));
  const unzip = new Unzip((file) => {
    if (seen.has(file.name) || seen.size >= 10000 || /[\\\0]/.test(file.name)
      || file.name.startsWith("/") || file.name.split("/").some((part) => part === ".." || part === ".")) throw malformed();
    seen.add(file.name);
    if ((file.originalSize ?? 0) > 128 * 1024 * 1024) throw malformed();
    const chunks: Uint8Array[] = [];
    let size = 0;
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      size += chunk.length; total += chunk.length;
      if (size > 128 * 1024 * 1024 || total > 256 * 1024 * 1024
        || (file.originalSize !== undefined && size > file.originalSize)) throw malformed();
      chunks.push(chunk);
      if (final) {
        const data = chunks.length === 1 ? chunks[0] : new Uint8Array(size);
        if (chunks.length !== 1) {
          let offset = 0;
          for (const part of chunks) { data.set(part, offset); offset += part.length; }
        }
        entries[file.name] = data;
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let at = 0; at < bytes.length; at += 65536) unzip.push(bytes.subarray(at, at + 65536), at + 65536 >= bytes.length);
  if (!entries["label.json"]) throw malformed();
  const json: unknown = JSON.parse(strFromU8(entries["label.json"]));
  if (!isRecord(json) || json.masterId !== masterId || json.masterHint !== oldHint) throw malformed();
  const parsed = parseLabel(json);
  if ("legacy" in parsed) throw malformed();
  total -= entries["label.json"].length;
  entries["label.json"] = strToU8(JSON.stringify({
    ...json, masterHint: newHint,
    ...("approval" in parsed ? { formatVersion: APPROVED_LABEL_FORMAT_VERSION } : {}),
  }, null, 2));
  total += entries["label.json"].length;
  if (entries["label.json"].length > 128 * 1024 * 1024 || total > 256 * 1024 * 1024) throw malformed();
  const repaired = zipSync(entries, { level: 0 });
  if (repaired.length > 256 * 1024 * 1024) throw malformed();
  return repaired;
}
