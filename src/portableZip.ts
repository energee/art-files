import { Unzip, UnzipInflate } from "fflate";
import { t } from "@/i18n";
import { updateZipCrc } from "./zipCrc";

const FILE_CAP = 128 * 1024 * 1024;
export const PORTABLE_PROJECT_CAP = 256 * 1024 * 1024;
const ENTRY_CAP = 10000;
export const PROOF_METADATA_CAP = 64 * 1024;

type Entry = { name: string; offset: number; start: number; compressed: number; size: number; crc: number; flags: number; method: number };
type Kind = "project" | "master" | "label" | "proof";

function allowedPath(name: string, kind: Kind): boolean {
  if (kind === "proof") return name === "approval.json" || name === "print-specs.txt" || name === "approved.pdf" || name === "approved-mask.pdf";
  if (!name || /[\\:\x00-\x1f\x7f]/.test(name) || name.startsWith("/")) return false;
  const parts = name.replace(/\/$/, "").split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part === "__proto__")) return false;
  if (kind === "project") return /^[^/]+\.(?:label|master)$/i.test(name);
  if (name === `${kind}.json`) return true;
  if (name.endsWith("/")) return /^(?:(?:texture|mask)|custom(?:\/[^/]+)?|fonts(?:\/[0-9a-f]{32}(?:\/(?:regular|semibold|bold))?)?)\/$/.test(name);
  return /^(?:(?:texture|mask)\/[^/]+|custom\/[^/]+\/[^/]+|fonts\/[0-9a-f]{32}\/(?:family\.txt|(?:regular|semibold|bold)\/[^/]+))$/.test(name);
}

/** Inspect both the directory and local records before inflation. No paths
 * leave memory, and no unlisted/duplicate entries, links or ZIP64 are accepted.
 * The shared budget counts the actual uncompressed assets across both files. */
export function readPortableZip(bytes: Uint8Array, kind: Kind, budget = { used: 0 }): Record<string, Uint8Array> {
  function invalid(): never {
    throw new Error(kind === "proof"
      ? t("The approved proof ZIP is malformed or unsafe.")
      : t("The portable project ZIP is malformed or unsafe."));
  }
  function tooLarge(): never {
    throw new Error(kind === "proof"
      ? t("Choose an approved proof ZIP up to 256 MiB, with PDFs up to 128 MiB each.")
      : t("The portable project ZIP exceeds the 256 MiB project limit."));
  }
  if (bytes.length > PORTABLE_PROJECT_CAP) tooLarge();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fits = (at: number, size: number) => at >= 0 && at + size <= bytes.length;
  const u16 = (at: number) => fits(at, 2) ? view.getUint16(at, true) : invalid();
  const u32 = (at: number) => fits(at, 4) ? view.getUint32(at, true) : invalid();
  const text = (at: number, size: number) => {
    if (!fits(at, size)) invalid();
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(at, at + size)); }
    catch { return invalid(); }
  };
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 65535);
  for (; end >= earliest; end--)
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
  if (end < earliest || u16(end + 4) || u16(end + 6)) invalid();
  const count = u16(end + 10);
  const directory = u32(end + 16);
  if (!count || count > ENTRY_CAP || count !== u16(end + 8) || directory + u32(end + 12) !== end) invalid();
  if (kind === "project" && count !== 2) invalid();
  if (kind === "proof" && (count < 2 || count > 4)) invalid();
  const entryCap = kind === "project" ? PORTABLE_PROJECT_CAP : FILE_CAP;
  const entries = new Map<string, Entry>();
  let at = directory;
  let declared = 0;
  for (let i = 0; i < count; i++) {
    if (!fits(at, 46) || u32(at) !== 0x02014b50) invalid();
    const length = u16(at + 28);
    const name = text(at + 46, length);
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const size = u32(at + 24);
    const compressed = u32(at + 20);
    const offset = u32(at + 42);
    const mode = u32(at + 38) >>> 16 & 0xf000;
    if (!allowedPath(name, kind) || entries.has(name) || flags & ~0x080e || flags & 1
      || (method !== 0 && method !== 8) || u16(at + 34)
      || (mode !== 0 && mode !== (name.endsWith("/") ? 0x4000 : 0x8000))
      || compressed === 0xffffffff || size === 0xffffffff || offset === 0xffffffff
      || (name.endsWith("/") && size !== 0)) invalid();
    declared += size;
    if (size > entryCap || declared + budget.used > PORTABLE_PROJECT_CAP) tooLarge();
    if (kind === "proof" && !name.endsWith(".pdf") && size > PROOF_METADATA_CAP) tooLarge();
    entries.set(name, { name, flags, method, size, compressed, offset, start: 0, crc: u32(at + 16) });
    at += 46 + length + u16(at + 30) + u16(at + 32);
    if (at > end) invalid();
  }
  if (at !== end) invalid();
  if (kind === "proof" && (!entries.has("approval.json") || !entries.has("approved.pdf"))) invalid();
  let next = 0;
  for (const entry of [...entries.values()].sort((a, b) => a.offset - b.offset)) {
    const { offset, name, flags, method, compressed, size, crc } = entry;
    if (offset !== next || u32(offset) !== 0x04034b50 || u16(offset + 6) !== flags || u16(offset + 8) !== method) invalid();
    const length = u16(offset + 26);
    if (text(offset + 30, length) !== name) invalid();
    entry.start = offset + 30 + length + u16(offset + 28);
    next = entry.start + compressed;
    if (next > directory) invalid();
    if (flags & 8) {
      if (u32(next) === 0x08074b50) next += 4;
      if (u32(next) !== crc || u32(next + 4) !== compressed || u32(next + 8) !== size) invalid();
      next += 12;
    } else if (u32(offset + 14) !== crc || u32(offset + 18) !== compressed || u32(offset + 22) !== size) invalid();
  }
  if (next !== directory) invalid();

  const files: Record<string, Uint8Array> = Object.create(null);
  const unzip = new Unzip(file => {
    const entry = entries.get(file.name) ?? invalid();
    let size = 0;
    let crc = 0;
    const chunks: Uint8Array[] = [];
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      size += chunk.length;
      budget.used += chunk.length;
      if (size > entry.size || budget.used > PORTABLE_PROJECT_CAP) tooLarge();
      crc = updateZipCrc(crc, chunk);
      if (entry.method !== 0) chunks.push(chunk);
      if (!final) return;
      if (size !== entry.size || crc !== entry.crc) invalid();
      if (file.name.endsWith("/")) return;
      if (entry.method === 0) files[file.name] = bytes.subarray(entry.start, entry.start + entry.size);
      else if (chunks.length === 1) files[file.name] = chunks[0];
      else {
        const joined = new Uint8Array(size);
        let position = 0;
        for (const chunk of chunks) { joined.set(chunk, position); position += chunk.length; }
        files[file.name] = joined;
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let position = 0; position < bytes.length; position += 65536)
    unzip.push(bytes.subarray(position, position + 65536), position + 65536 >= bytes.length);
  if (Object.keys(files).length !== [...entries.keys()].filter(name => !name.endsWith("/")).length) invalid();
  return files;
}
