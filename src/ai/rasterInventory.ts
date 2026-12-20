import type { Assets, CollabImage } from "../pdf/build";
import type { PlacedLayer } from "../planLayers";

/** Dimensions only: no pixel decode, DOM, density metadata or resampling. */
function rasterSize(source: Exclude<CollabImage, { kind: "svg" }>, asset: string): [number, number] {
  const bytes = source.bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => new Error(`${asset}: invalid ${source.kind.toUpperCase()} image metadata.`);
  if (source.kind === "png") {
    if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a
      || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw invalid();
    const w = view.getUint32(16), h = view.getUint32(20);
    if (!w || !h || w > 0x7fffffff || h > 0x7fffffff) throw invalid();
    return [w, h];
  }

  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) throw invalid();
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) throw invalid();
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    // No frame header before scan data/end means there is no usable size.
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) throw invalid();
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) throw invalid();
    // SOF0..SOF15, excluding Huffman tables, JPG extension and arithmetic tables.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8) throw invalid();
      const h = view.getUint16(offset + 3), w = view.getUint16(offset + 5);
      const channels = bytes[offset + 7];
      if (!w || !h || ![1, 3, 4].includes(channels) || length < 8 + channels * 3) throw invalid();
      return [w, h];
    }
    offset += length;
  }
  throw invalid();
}

interface RasterInventoryEntry {
  asset: string;
  px: [number, number];
  placedPt: [number, number];
  ppi: [number, number];
  embedded: true;
}

/** One row per loaded placement, not per unique asset or derived White Ink
 *  footprint. The display list already contains the full fitted rectangle:
 *  a cover crop changes visibility, never its scale or embedded pixel count.
 *  Like buildAiFile, missing/null assets and SVG artwork draw no raster.
 *  Uploaded page masks instead embed assets.maskPixels as a Separation image.
 *  Only encoded headers are inspected here; buildAiFile validates pixel data.
 */
export function rasterInventory(items: readonly PlacedLayer[], assets: Assets): RasterInventoryEntry[] {
  const rows: RasterInventoryEntry[] = [];
  const sizes = new Map<string, [number, number]>();
  for (const item of items) {
    if (item.kind !== "image" && item.kind !== "page") continue;
    const asset = item.asset;
    const source = asset ? assets.images?.[asset] : undefined;
    if (!asset || !source) continue;
    let px: [number, number];
    if (item.kind === "page" && item.role === "mask") {
      const mask = assets.maskPixels;
      if (!mask) throw new Error(`${asset}: decoded mask pixels are required.`);
      const { width, height, data } = mask;
      if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0)
        throw new Error(`${asset}: mask dimensions must be positive integers.`);
      if (data.length !== width * height * 4) throw new Error(`${asset}: mask RGBA data length does not match its dimensions.`);
      px = [width, height];
    } else {
      if (source.kind === "svg") continue;
      let size = sizes.get(asset);
      if (!size) {
        size = rasterSize(source, asset);
        sizes.set(asset, size);
      }
      px = [size[0], size[1]];
    }
    if (![item.x, item.y, item.w, item.h].every(Number.isFinite) || item.w <= 0 || item.h <= 0)
      throw new Error(`${asset}: placement dimensions must be positive and coordinates finite.`);
    const ppi: [number, number] = [px[0] * 72 / item.w, px[1] * 72 / item.h];
    if (!ppi.every((value) => Number.isFinite(value) && value > 0)) throw new Error(`${asset}: placement produces invalid PPI.`);
    rows.push({ asset, px, placedPt: [item.w, item.h], ppi, embedded: true });
  }
  return rows;
}
