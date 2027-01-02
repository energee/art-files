import { strFromU8 } from "fflate";
import type { MasterAssets } from "./files";
import { extractAssets, unpackArchive } from "../labelfile";

/** Content signatures from ZIP metadata, not decoded artwork. Keys omit filenames. */
export type AssetManifest = ReadonlyMap<string, string>;

const FACES = ["regular", "semibold", "bold"] as const;
const MAX_FILE = 128 * 1024 * 1024;
const MAX_TOTAL = 256 * 1024 * 1024;
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  crcTable[n] = c;
}

/** Repacking an identical SVG produces a new byte array. Approval and
 * overwrite decisions require exact content, not identity or a ZIP checksum. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function assetBytes(assets: MasterAssets): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>();
  for (const [id, asset] of Object.entries(assets.customImages ?? {})) {
    result.set(`custom:${id}`, asset.bytes);
    result.set(`image:${id}`, asset.bytes);
  }
  if (assets.texture) {
    result.set("image:texture", assets.texture.bytes);
    result.set("page:texture", assets.texture.bytes);
  }
  if (assets.mask) {
    result.set("image:mask", assets.mask.bytes);
    result.set("page:mask", assets.mask.bytes);
  }
  for (const [id, font] of Object.entries(assets.fonts ?? {}))
    for (const face of FACES) result.set(`font:${id}/${face}`, font.faces[face].bytes);
  return result;
}

export function assetManifest(assets: MasterAssets, cache = new WeakMap<Uint8Array, string>()): AssetManifest {
  const result = new Map<string, string>();
  for (const [key, bytes] of assetBytes(assets)) {
    let signature = cache.get(bytes);
    if (signature === undefined) {
      let crc = -1;
      for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
      signature = `${bytes.length}:${(crc ^ -1) >>> 0}`;
      cache.set(bytes, signature);
    }
    result.set(key, signature);
  }
  return result;
}

export function sameAssetManifest(a: AssetManifest, b: AssetManifest): boolean {
  if (a.size !== b.size) return false;
  for (const [key, signature] of a) if (b.get(key) !== signature) return false;
  return true;
}

/** Only metadata inflates. extractAssets validates slot uniqueness and complete
 * font families using empty image/face placeholders, never artwork buffers. */
export function inspectLabelArchive(bytes: Uint8Array): { label?: Uint8Array; manifest: AssetManifest } {
  if (bytes.length > MAX_TOTAL) throw new Error("Archive exceeds the size limit");
  const paths = new Set<string>();
  const entries = unpackArchive(bytes, (name) => {
    paths.add(name);
    return name === "label.json" || /^fonts\/[^/]+\/family\.txt$/.test(name);
  });
  const empty = new Uint8Array();
  const slots: Record<string, Uint8Array> = {};
  for (const name of paths) slots[name] = entries[name] ?? empty;
  const assets = extractAssets(slots);
  const signatures = zipSignatures(bytes, paths);
  const manifest = new Map<string, string>();
  for (const path of paths) {
    const parts = path.split("/");
    if (parts.length === 3 && parts[0] === "custom") manifest.set(`custom:${parts[1]}`, signatures.get(path)!);
    let key: string | undefined;
    if (parts.length === 2 && (parts[0] === "texture" || parts[0] === "mask")) key = `image:${parts[0]}`;
    if (parts.length === 3 && parts[0] === "custom"
      && !(parts[1] === "texture" && assets.texture) && !(parts[1] === "mask" && assets.mask))
      key = `image:${parts[1]}`;
    if (parts.length === 4 && parts[0] === "fonts") key = `font:imported:${parts[1]}/${parts[2]}`;
    if (key) {
      const signature = signatures.get(path)!;
      manifest.set(key, signature);
      if (parts[0] === "texture" || parts[0] === "mask") manifest.set(`page:${parts[0]}`, signature);
    }
  }
  return { label: entries["label.json"], manifest };
}

/** Bounded central-directory inspection. Do not trust offsets, counts, sizes,
 * duplicate names, multi-disk/ZIP64 records, or names absent from local headers. */
function zipSignatures(bytes: Uint8Array, paths: ReadonlySet<string>): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => { throw new Error("Invalid archive directory"); };
  let end = bytes.length - 22;
  const first = Math.max(0, bytes.length - 65557);
  for (; end >= first; end--) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
  }
  if (end < first) return invalid();
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  let at = view.getUint32(end + 16, true);
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true)
    || view.getUint16(end + 8, true) !== count || count === 65535 || at + size !== end) return invalid();
  const result = new Map<string, string>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) return invalid();
    const nameSize = view.getUint16(at + 28, true);
    const next = at + 46 + nameSize + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (next > end) return invalid();
    const flags = view.getUint16(at + 8, true);
    const name = strFromU8(bytes.subarray(at + 46, at + 46 + nameSize), !(flags & 2048));
    if (paths.has(name)) {
      const originalSize = view.getUint32(at + 24, true);
      const compressedSize = view.getUint32(at + 20, true);
      const offset = view.getUint32(at + 42, true);
      total += originalSize;
      if (result.has(name) || (flags & 1)
        || view.getUint16(at + 34, true) || originalSize > MAX_FILE || total > MAX_TOTAL
        || offset + 30 > end || view.getUint32(offset, true) !== 0x04034b50
        || view.getUint16(offset + 6, true) !== flags) return invalid();
      if (!(flags & 8) && (view.getUint32(offset + 14, true) !== view.getUint32(at + 16, true)
        || view.getUint32(offset + 18, true) !== compressedSize
        || view.getUint32(offset + 22, true) !== originalSize)) return invalid();
      const localNameSize = view.getUint16(offset + 26, true);
      const data = offset + 30 + localNameSize + view.getUint16(offset + 28, true);
      if (data + compressedSize > end
        || strFromU8(bytes.subarray(offset + 30, offset + 30 + localNameSize), !(flags & 2048)) !== name) return invalid();
      result.set(name, `${originalSize}:${view.getUint32(at + 16, true)}`);
    }
    at = next;
  }
  if (at !== end || [...paths].some((path) => !result.has(path))) return invalid();
  return result;
}
