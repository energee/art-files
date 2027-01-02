// labelfile.ts — pack/unpack the .label project file: a ZIP holding
// config.json (the legacy v1 config, read by parseConfigFile) or label.json
// (the LabelFileV2 JSON, v2)
// plus the original source images under role directories (texture/<name>,
// mask/<name>, and — READ-ONLY LEGACY — collab-left/<name>,
// collab-center/<name>), per-id custom images (custom/<assetId>/<name>) and
// imported fonts (fonts/<hex>/family.txt plus fonts/<hex>/<face>/<name>).
// Images and font files are stored uncompressed (level 0): PNG/JPG bytes are
// already compressed, and storing them untouched keeps the file lossless and
// byte-identical on round-trip.
import { strFromU8, strToU8, Unzip, UnzipInflate, type Zippable } from "fflate";
import { t } from "@/i18n";
import { updateZipCrc } from "./zipCrc";
import type { Face } from "./plan";
import type { ImportedFontId } from "./fontCatalog";

/** The project file's suffix — owned here with the format itself, so the
 *  pickers, the hidden input, and the download names can't drift apart. */
export const LABEL_EXT = ".label";
/** Whether a file name or path is a .label, ignoring case: the shell's one
 *  test for a dropped file and an OS-delivered path alike. */
export const isLabelName = (name: string) => name.toLowerCase().endsWith(LABEL_EXT);

/** One packed asset: its file name and raw bytes. */
export type LabelAsset = { name: string; bytes: Uint8Array };
/** A custom-layer image asset — an alias of LabelAsset, named separately
 *  since it's stored one per assetId rather than one per fixed role. */
type CustomImageAsset = LabelAsset;
/** One imported font file (TTF/OTF) — an alias of LabelAsset. */
export type FontAsset = LabelAsset;
/** A font family imported into a file: its display name and the file each
 *  label face draws with (one file may fill several faces). Built by
 *  readImportedFont in fontImport.ts. */
export type ImportedFont = { family: string; faces: Record<Face, FontAsset> };
export type LabelAssets = {
  texture?: LabelAsset;
  mask?: LabelAsset;
  /** LEGACY, read-only. The collab logos were fixed one-per-project roles
   *  until they became ordinary image FIELDS on the Collab variant; their
   *  bytes now ride in `customImages` under a minted asset id like any other
   *  per-id image. Unpack still reads these two so a file saved before that
   *  change opens with its art (App.tsx mints an id for each on open); pack
   *  skips them even when set (WRITTEN_ROLES). */
  collabLeft?: LabelAsset;
  collabCenter?: LabelAsset;
  /** Master-variant custom image layers' bytes, keyed by CustomImageLayer's
   *  `asset` (the id minted at drop). Stored under `custom/<assetId>/<name>`
   *  — a directory per id, since each custom layer owns exactly one file and
   *  the id (not the filename) is the stable key. */
  customImages?: Record<string, CustomImageAsset>;
  /** Font families imported into the file, keyed by their content id.
   *  Stored under `fonts/<hex>/` (the id minus `imported:`, so ZIP paths
   *  carry no colon): `family.txt` holds the display name, and each face
   *  directory (`regular/`, `semibold/`, `bold/`) holds exactly one file. A
   *  file filling several faces is written once per face. */
  fonts?: Record<ImportedFontId, ImportedFont>;
};

/** The fixed one-per-project asset roles — everything in LabelAssets except
 *  customImages, which is dynamically keyed and packed/unpacked separately. */
type FixedAssetRole = "texture" | "mask" | "collabLeft" | "collabCenter";

/** The fixed roles packAssets still writes. The collab roles are READ-ONLY
 *  legacy (see LabelAssets.collabLeft): extractAssets reads them, pack skips
 *  them even when present, so no new file carries them (#430). */
const WRITTEN_ROLES: readonly FixedAssetRole[] = ["texture", "mask"];

/** ZIP directory name for each fixed asset role. The original filename lives
 *  as the entry's basename, so a re-save round-trips it for free. */
const ROLE_DIRS: Record<FixedAssetRole, string> = {
  texture: "texture",
  mask: "mask",
  collabLeft: "collab-left",
  collabCenter: "collab-center",
};

/** ZIP directory custom image assets live under: `custom/<assetId>/<name>`. */
const CUSTOM_DIR = "custom";

/** ZIP directory imported fonts live under: `fonts/<hex>/family.txt` and
 *  `fonts/<hex>/<face>/<name>`. */
const FONTS_DIR = "fonts";
const FAMILY_FILE = "family.txt";
const IMPORTED_PREFIX = "imported:";
const FACES: readonly Face[] = ["regular", "semibold", "bold"];

/** Write the asset roles, per-id custom images and imported fonts into `zip`
 *  — the ONE spelling of the container's asset convention (role dirs,
 *  custom/<id>/, fonts/<hex>/, level-0 image and font entries, the size
 *  limits), shared by both .label packers and .master's packMaster
 *  (model/files.ts), so the two containers cannot drift. */
export function packAssets(zip: Zippable, assets: LabelAssets): void {
  for (const role of WRITTEN_ROLES) {
    const a = assets[role];
    if (a) zip[`${ROLE_DIRS[role]}/${a.name}`] = [a.bytes, { level: 0 }];
  }
  for (const [id, a] of Object.entries(assets.customImages ?? {}))
    zip[`${CUSTOM_DIR}/${id}/${a.name}`] = [a.bytes, { level: 0 }];
  for (const [id, font] of Object.entries(assets.fonts ?? {}) as [ImportedFontId, ImportedFont][]) {
    const dir = `${FONTS_DIR}/${id.slice(IMPORTED_PREFIX.length)}`;
    zip[`${dir}/${FAMILY_FILE}`] = strToU8(font.family);
    for (const face of FACES)
      zip[`${dir}/${face}/${font.faces[face].name}`] = [font.faces[face].bytes, { level: 0 }];
  }
  // The limits unpackArchive enforces on open, checked on save too, so a
  // save never writes a file its own app refuses to reopen.
  let total = 0;
  for (const [name, entry] of Object.entries(zip)) {
    // Every entry here is a file (bytes, or [bytes, options]), never a nested directory.
    const size = ((Array.isArray(entry) ? entry[0] : entry) as Uint8Array).length;
    total += size;
    if (size > FILE_CAP || total > TOTAL_CAP) throw tooLarge(name);
  }
}

/** OS metadata a re-zip can drop beside an asset: Finder's `.DS_Store` and
 *  `._*` forks, Explorer's `Thumbs.db` and `desktop.ini`. Never an asset, and
 *  never a second file in a one-file slot (#430). */
const osJunk = (part: string) =>
  part === ".DS_Store" || part.startsWith("._") || /^(?:thumbs\.db|desktop\.ini)$/i.test(part);

/** Only real files in the container layout, excluding OS metadata. */
const assetEntry = (path: string) =>
  /^(?:(?:texture|mask|collab-left|collab-center)\/[^/]+|custom\/[^/]+\/[^/]+|fonts\/[^/]+\/(?:family\.txt|(?:regular|semibold|bold)\/[^/]+))$/.test(path)
  && path.split("/").every((part) => part !== "." && part !== ".." && !osJunk(part));

const FILE_CAP = 128 * 1024 * 1024;
const TOTAL_CAP = 256 * 1024 * 1024;
const duplicateAsset = (dir: string, a: string, b: string) =>
  new Error(t("Archive is malformed: {{directory}} holds two images ({{first}} and {{second}}), but each image slot holds exactly one. Remove one and re-zip.", { directory: `"${dir}"`, first: `"${a}"`, second: `"${b}"` }));
const incompleteFont = (dir: string) =>
  new Error(t("Archive is malformed: {{directory}} must hold family.txt and one font file in each of regular/, semibold/ and bold/.", { directory: `"${dir}"` }));
const tooLarge = (name: string) =>
  new Error(t("Archive is too large: {{name}} exceeds the 128 MiB file or 256 MiB total limit.", { name: `"${name}"` }));

/** A picked .label or .master's bytes, refusing a file too big to be either
 *  before any of it is read. A phone's chooser lists every file (no `accept`
 *  on touch), so a video is a tap away, and reading gigabytes would freeze or
 *  kill the tab. A real archive's compressed size cannot usefully exceed the
 *  total limit. */
export async function readArchiveFile(file: File): Promise<Uint8Array> {
  if (file.size > TOTAL_CAP) throw tooLarge(file.name);
  return new Uint8Array(await file.arrayBuffer());
}

/** Streams the archive through fflate's Unzip in 64 KiB slices, counting the
 *  bytes each entry REALLY inflates to: a central directory can understate an
 *  entry's size, so the declared size alone bounds neither memory nor the
 *  work of inflating. Unknown files never inflate. The limits allow large
 *  print assets without an unbounded ZIP; packAssets enforces the same ones
 *  on save, so the app never writes a file it would refuse to reopen. */
export function unpackArchive(bytes: Uint8Array, include?: (name: string) => boolean): Record<string, Uint8Array> {
  rejectArtworkFile(bytes);
  const wanted = (name: string) =>
    (/^(?:master|label|config)\.json$/.test(name) || assetEntry(name)) && (!include || include(name));
  // Streaming Unzip deliberately accepts missing ZIP footers and does not
  // verify checksums. Validate the directory before accepting any contents.
  const expected = archiveDirectory(bytes, wanted);
  const files: Record<string, Uint8Array> = {};
  const started = new Set<string>();
  let total = 0;
  let readError: Error | undefined;
  const unzip = new Unzip((file) => {
    const entry = expected.get(file.name);
    if (!entry) return;
    if (started.has(file.name)) throw corruptArchive();
    started.add(file.name);
    const chunks: Uint8Array[] = [];
    let size = 0;
    let checksum = 0;
    file.ondata = (err, chunk, final) => {
      if (err) throw err;
      size += chunk.length;
      total += chunk.length;
      if (size > FILE_CAP || total > TOTAL_CAP || (file.originalSize !== undefined && size > file.originalSize)) {
        readError = tooLarge(file.name);
        throw readError;
      }
      checksum = updateZipCrc(checksum, chunk);
      chunks.push(chunk);
      if (final) {
        if (size !== entry.size || checksum !== entry.crc) throw corruptArchive();
        files[file.name] = chunks.length === 1 ? chunks[0] : concat(chunks, size);
      }
    };
    if (entry.size > FILE_CAP || (file.originalSize ?? 0) > FILE_CAP) {
      readError = tooLarge(file.name);
      throw readError;
    }
    file.start();
  });
  unzip.register(UnzipInflate);
  try {
    for (let at = 0; at < bytes.length; at += 65536)
      unzip.push(bytes.subarray(at, at + 65536), at + 65536 >= bytes.length);
  } catch {
    throw readError ?? corruptArchive();
  }
  if (Object.keys(files).length !== expected.size) throw corruptArchive();
  return files;
}

const corruptArchive = () => new Error(t("Archive is damaged or incomplete. Open a known-good copy or restore a backup."));

/** A phone picker may offer every file, including artwork renamed .master.
 * Recognize contents, never the filename or MIME type. Unknown bytes still
 * go through the complete archive validation rather than guessing a format. */
function rejectArtworkFile(bytes: Uint8Array): void {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return;
  const header = strFromU8(bytes.subarray(0, 12), true);
  if (header.startsWith("%PDF-"))
    throw new Error(t("This is a PDF, not an editable Captiva document. Choose a .label file for Open Label or a .master file for Open Master."));
  const image = header.startsWith("\x89PNG\r\n\x1a\n") || header.startsWith("\xff\xd8\xff")
    || header.startsWith("GIF87a") || header.startsWith("GIF89a")
    || (header.startsWith("RIFF") && header.slice(8) === "WEBP")
    || header.startsWith("II\x2a\x00") || header.startsWith("MM\x00\x2a")
    || header.startsWith("BM");
  // Only inspect a short text prefix for SVG, not the entire picked file.
  const svg = !image && /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|\/?>)/i
    .test(strFromU8(bytes.subarray(0, 1024), true).replace(/^\xef\xbb\xbf/, ""));
  if (image || svg)
    throw new Error(t("This is an image, not a Captiva document. To add artwork, use Browse on an image layer. To open a document, choose a .label or .master file."));
}

/** Read only metadata here. Inflation remains streamed and bounded above,
 * including when a damaged directory understates the uncompressed sizes. */
function archiveDirectory(bytes: Uint8Array, wanted: (name: string) => boolean): Map<string, { size: number; crc: number }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  function uint(at: number, length: 2 | 4 | 8): number {
    if (at < 0 || at + length > bytes.length) throw corruptArchive();
    if (length === 2) return view.getUint16(at, true);
    if (length === 4) return view.getUint32(at, true);
    const value = view.getUint32(at, true) + view.getUint32(at + 4, true) * 0x100000000;
    if (!Number.isSafeInteger(value)) throw corruptArchive();
    return value;
  }
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 65535);
  while (end >= earliest && (uint(end, 4) !== 0x06054b50 || end + 22 + uint(end + 20, 2) !== bytes.length)) end--;
  if (end < earliest || uint(end + 4, 2) || uint(end + 6, 2)) throw corruptArchive();
  let count = uint(end + 10, 2);
  let size = uint(end + 12, 4);
  let start = uint(end + 16, 4);
  let directoryEnd = end;
  if (end >= 20 && uint(end - 20, 4) === 0x07064b50) {
    const zip64 = uint(end - 12, 8);
    if (uint(end - 16, 4) || uint(end - 4, 4) !== 1 || uint(zip64, 4) !== 0x06064b50
      || zip64 + 12 + uint(zip64 + 4, 8) !== end - 20
      || uint(zip64 + 16, 4) || uint(zip64 + 20, 4)
      || uint(zip64 + 24, 8) !== uint(zip64 + 32, 8)) throw corruptArchive();
    count = uint(zip64 + 32, 8);
    size = uint(zip64 + 40, 8);
    start = uint(zip64 + 48, 8);
    directoryEnd = zip64;
  } else if (uint(end + 8, 2) !== count) throw corruptArchive();
  if (start + size !== directoryEnd || count > size / 46) throw corruptArchive();
  const entries = new Map<string, { size: number; crc: number }>();
  let at = start;
  for (let i = 0; i < count; i++) {
    if (at + 46 > directoryEnd || uint(at, 4) !== 0x02014b50) throw corruptArchive();
    const nameLength = uint(at + 28, 2);
    const extraStart = at + 46 + nameLength;
    const extraEnd = extraStart + uint(at + 30, 2);
    const next = extraEnd + uint(at + 32, 2);
    if (next > directoryEnd || uint(at + 34, 2)) throw corruptArchive();
    let unpacked = uint(at + 24, 4);
    let packed = uint(at + 20, 4);
    let local = uint(at + 42, 4);
    if (unpacked === 0xffffffff || packed === 0xffffffff || local === 0xffffffff) {
      let extra = extraStart;
      while (extra + 4 <= extraEnd && uint(extra, 2) !== 1) extra += 4 + uint(extra + 2, 2);
      if (extra + 4 > extraEnd || extra + 4 + uint(extra + 2, 2) > extraEnd) throw corruptArchive();
      const limit = extra + 4 + uint(extra + 2, 2);
      extra += 4;
      const wide = () => {
        if (extra + 8 > limit) throw corruptArchive();
        const value = uint(extra, 8);
        extra += 8;
        return value;
      };
      if (unpacked === 0xffffffff) unpacked = wide();
      if (packed === 0xffffffff) packed = wide();
      if (local === 0xffffffff) local = wide();
    }
    const nameBytes = bytes.subarray(at + 46, extraStart);
    const name = strFromU8(nameBytes, !(uint(at + 8, 2) & 2048));
    if (uint(local, 4) !== 0x04034b50 || local + 30 + uint(local + 26, 2) + uint(local + 28, 2) + packed > start
      || uint(local + 26, 2) !== nameLength || uint(local + 8, 2) !== uint(at + 10, 2)) throw corruptArchive();
    for (let n = 0; n < nameLength; n++)
      if (bytes[local + 30 + n] !== nameBytes[n]) throw corruptArchive();
    if (wanted(name)) {
      if (entries.has(name)) throw corruptArchive();
      entries.set(name, { size: unpacked, crc: uint(at + 16, 4) });
    }
    at = next;
  }
  if (at !== directoryEnd) throw corruptArchive();
  return entries;
}

function concat(chunks: Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** The unpack half of packAssets: pull every asset role, per-id custom image
 *  and imported font out of an unzipped entry map. Shared with unpackMaster.
 *  Directory entries (names ending in `/`) are skipped: packAssets never
 *  writes them, but a file re-zipped by Finder or `zip -r` carries a
 *  zero-byte `texture/` ahead of `texture/<name>`, and it must not be taken
 *  as the asset (#100). Each role directory, each custom/<id>/ and each font
 *  face directory holds exactly one file; a second one throws rather than
 *  silently picking either (#430). A fonts/<hex>/ missing family.txt (or
 *  holding an empty one) or any face throws too, as does a <hex> that is not
 *  32 lowercase hex digits (the shape readImportedFont mints). `fonts` is set only when
 *  the archive carries at least one font. */
export function extractAssets(entries: Record<string, Uint8Array>): LabelAssets {
  const assets: LabelAssets = {};
  const customImages: Record<string, CustomImageAsset> = {};
  const fontParts = new Map<string, { family?: string; faces: Partial<Record<Face, FontAsset>> }>();
  const roleOf = new Map(Object.entries(ROLE_DIRS).map(([role, dir]) => [dir, role as FixedAssetRole]));
  const taken = new Map<string, string>(); // dir -> the file name already in it
  // assetEntry admits only `<role>/<name>`, `custom/<id>/<name>`,
  // `fonts/<hex>/family.txt` and `fonts/<hex>/<face>/<name>`, so an entry's
  // directory is everything before its last slash.
  for (const path of Object.keys(entries).filter(assetEntry)) {
    const cut = path.lastIndexOf("/");
    const dir = path.slice(0, cut);
    const name = path.slice(cut + 1);
    const seen = taken.get(dir);
    if (seen !== undefined) throw duplicateAsset(`${dir}/`, seen, name);
    taken.set(dir, name);
    const asset = { name, bytes: entries[path] };
    if (dir.startsWith(`${FONTS_DIR}/`)) {
      const [, hex, face] = dir.split("/"); // fonts/<hex> or fonts/<hex>/<face>
      const font = fontParts.get(hex) ?? { faces: {} };
      fontParts.set(hex, font);
      if (face) font.faces[face as Face] = asset;
      else font.family = strFromU8(asset.bytes);
      continue;
    }
    const role = roleOf.get(dir);
    if (role) assets[role] = asset;
    else customImages[dir.slice(CUSTOM_DIR.length + 1)] = asset;
  }
  if (Object.keys(customImages).length) assets.customImages = customImages;
  if (fontParts.size) {
    const fonts: Record<ImportedFontId, ImportedFont> = {};
    for (const [hex, { family, faces }] of fontParts) {
      if (!/^[0-9a-f]{32}$/.test(hex) || !family || !FACES.every((face) => faces[face])) throw incompleteFont(`${FONTS_DIR}/${hex}/`);
      fonts[`${IMPORTED_PREFIX}${hex}`] = { family, faces: faces as Record<Face, FontAsset> };
    }
    assets.fonts = fonts;
  }
  return assets;
}

/** The text of a legacy JSON-only file (the pre-ZIP .master), or undefined
 *  when the bytes are anything else — in practice a ZIP. Sniffs for the
 *  opening '{' past a UTF-8 BOM and leading whitespace, which an editor may
 *  add on save (#101), and drops the BOM from the text, since JSON.parse
 *  rejects it (whitespace it accepts). Shared by both unpackMasters. */
export function legacyJsonText(bytes: Uint8Array): string | undefined {
  let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d) i++;
  return bytes[i] === 0x7b ? strFromU8(bytes.subarray(i)) : undefined;
}
