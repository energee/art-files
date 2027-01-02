import type { MasterAssets } from "./files";

/** A label's embedded artwork wins by role and by image or font id. */
export function mergeMasterAssets(base: MasterAssets, overrides: MasterAssets): MasterAssets {
  if (!overrides.texture && !overrides.mask && !overrides.customImages && !overrides.fonts) return base;
  return {
    texture: overrides.texture ?? base.texture,
    mask: overrides.mask ?? base.mask,
    customImages: overrides.customImages ? { ...base.customImages, ...overrides.customImages } : base.customImages,
    fonts: overrides.fonts ? { ...base.fonts, ...overrides.fonts } : base.fonts,
  };
}
