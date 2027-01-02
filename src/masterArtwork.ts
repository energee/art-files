import { assetToFile, imageBundle, previewOnce, readCustomImage, readPacked, readRaster, slotAsset,
  type CustomFile, type LoadedRaster } from "@/assets/io";
import type { MasterAssets } from "@/model/files";
import type { LabelAsset } from "@/labelfile";

export type EditorArtwork = {
  texture: LoadedRaster | null;
  mask: LoadedRaster | null;
  customImages: Record<string, CustomFile>;
};

/** Origins belong to a particular loaded file, not an ID: a drop can take
 * over a template slot without changing the layer or its asset ID. */
export class ArtworkOrigins {
  private readonly inherited = new WeakSet<LoadedRaster | CustomFile>();
  constructor(readonly fonts?: MasterAssets["fonts"]) {}

  template<T extends LoadedRaster | CustomFile>(file: T): T {
    this.inherited.add(file);
    return file;
  }

  local({ texture, mask, customImages }: EditorArtwork): EditorArtwork {
    return {
      texture: texture && this.inherited.has(texture) ? null : texture,
      mask: mask && this.inherited.has(mask) ? null : mask,
      customImages: Object.fromEntries(Object.entries(customImages).filter(([, file]) => !this.inherited.has(file))),
    };
  }

  /** A history snapshot shares source/preview bytes. Its thumbnail URLs
   * may already have been released; mint replacements only for changed slots. */
  restore(previous: EditorArtwork, current: EditorArtwork): EditorArtwork {
    const renew = <T extends LoadedRaster | CustomFile>(file: T, src: LabelAsset): T => {
      const next = previewOnce(file, assetToFile(src))();
      return this.inherited.has(file) ? this.template(next) : next;
    };
    const raster = (slot: "texture" | "mask") => {
      const file = previous[slot];
      return file && file !== current[slot] ? renew(file, slotAsset(file)!) : file;
    };
    const customImages = Object.fromEntries(Object.entries(previous.customImages).map(([id, file]) =>
      [id, file === current.customImages[id] ? file : renew(file, imageBundle(previous.customImages, [id])![id])]));
    return { texture: raster("texture"), mask: raster("mask"), customImages };
  }
}

export function packArtwork({ texture, mask, customImages }: EditorArtwork, fonts?: MasterAssets["fonts"],
  ids: Iterable<string> = Object.keys(customImages)): MasterAssets {
  return { texture: slotAsset(texture), mask: slotAsset(mask), customImages: imageBundle(customImages, ids), fonts };
}

/** Decode before accepting a reviewed switch, without minting object URLs
 * until the editor still owns the request. The label's own art always wins. */
export async function prepareArtwork(assets: MasterAssets, local: EditorArtwork, origins: ArtworkOrigins) {
  const [texture, mask, images] = await Promise.all([
    !local.texture && assets.texture ? readPacked(assets.texture, readRaster) : null,
    !local.mask && assets.mask ? readPacked(assets.mask, readRaster) : null,
    Promise.all(Object.entries(assets.customImages ?? {}).filter(([id]) => !local.customImages[id])
      .map(async ([id, value]) => [id, await readPacked(value, readCustomImage)] as const)),
  ]);
  return (): EditorArtwork => ({
    texture: texture ? origins.template(texture()) : local.texture,
    mask: mask ? origins.template(mask()) : local.mask,
    customImages: { ...local.customImages, ...Object.fromEntries(images.map(([id, mint]) => [id, origins.template(mint())])) },
  });
}
