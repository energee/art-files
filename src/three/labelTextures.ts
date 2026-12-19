// The preview draws the same plates as the canvas backend. Foil classification
// happens in the scene's WebGL context, never by reading plate pixels back.
import { drawPlate, type CanvasAssets } from "@/canvas/draw";
import type { PlacedLayer } from "@/planLayers";
import { BLEED_SHIFT, PAGE } from "@/layout";

interface MaskPlate {
  canvas: HTMLCanvasElement;
  plan: readonly PlacedLayer[];
  assets: CanvasAssets;
  fontCss: string;
  bleedShift: number;
}

export interface LabelTextures {
  art: HTMLCanvasElement;
  /** Only the first, smaller paint has a pending full-size replacement. */
  refine?: () => HTMLCanvasElement;
  /** Null is a solid white-ink flood, not an unpainted metallic page. */
  mask: MaskPlate | null;
}

/** A raster image adds only white ink. A page mask, a knockout fill or
 *  a metallic stroke can expose stock, even without a mask file. */
function needsMask(item: PlacedLayer, assets: CanvasAssets): boolean {
  switch (item.kind) {
    case "page": return item.role === "mask" && !!assets.images?.[item.asset];
    case "image": return false;
    case "barcode": return item.fillLayer === "metallic"
      || (item.S > 0 && item.stroke !== "none" && item.strokeLayer === "metallic");
    case "paths":
    case "text": return item.layer === "metallic" || item.stroke?.layer === "metallic";
  }
}

/** Compare the mask painter's inputs, not the artwork's colors. All bitmaps
 *  are immutable (drawPlate's page cache has the same contract). */
function sameMaskItem(a: PlacedLayer, b: PlacedLayer, assets: CanvasAssets, previous: CanvasAssets): boolean {
  if (a.kind === "page" || a.kind === "image") {
    if (b.kind !== a.kind) return false;
    if (a.kind === "page" && b.kind === "page") {
      if (a.role !== b.role) return false;
      if (a.role === "background") return true;
    }
    return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
      && (a.asset && assets.images?.[a.asset]) === (b.asset && previous.images?.[b.asset]);
  }
  if (a.kind === "barcode") {
    if (b.kind !== "barcode" || a.fillLayer !== b.fillLayer || a.strokeLayer !== b.strokeLayer
        || a.S !== b.S || (a.stroke === "none") !== (b.stroke === "none")
        || a.rotated !== b.rotated || a.textSize !== b.textSize) return false;
    return a.geo.bars.length === b.geo.bars.length && a.geo.bars.every((bar, i) => {
      const other = b.geo.bars[i];
      return bar.x === other.x && bar.yTop === other.yTop && bar.w === other.w && bar.h === other.h;
    }) && a.digits.length === b.digits.length && a.digits.every((d, i) => {
      const other = b.digits[i];
      return d.text === other.text && d.x === other.x && d.y === other.y && d.w === other.w;
    });
  }
  if (b.kind !== a.kind || a.x !== b.x || a.y !== b.y || a.layer !== b.layer
      || a.stroke?.layer !== b.stroke?.layer || a.stroke?.w !== b.stroke?.w) return false;
  if (a.kind === "paths") return b.kind === "paths" && a.paths.length === b.paths.length
    && a.paths.every((path, i) => path === b.paths[i]);
  return b.kind === "text" && a.text === b.text && a.face === b.face && a.fontFamily === b.fontFamily
    && a.size === b.size && a.tracking === b.tracking && a.rotated === b.rotated;
}

export function buildLabelTextures(
  plan: readonly PlacedLayer[], assets: CanvasAssets, fontCss: string, previous: LabelTextures | null,
  begin?: (art: HTMLCanvasElement, foil: boolean) => number,
): LabelTextures {
  const scale = Math.min(4, 4096 / Math.max(PAGE.w, PAGE.h));
  const paint = (canvas: HTMLCanvasElement, mode: "art" | "mask", density = scale) => {
    canvas.width = Math.round(PAGE.w * density);
    canvas.height = Math.round(PAGE.h * density);
    drawPlate(canvas.getContext("2d")!, plan, assets, mode, fontCss);
    return canvas;
  };
  const foil = plan.some(item => needsMask(item, assets));
  const art = document.createElement("canvas");
  // Start the exact material variant before painting either plate. Only make
  // a second pass when the opening upload saves at least half the pixels.
  const width = begin?.(art, foil);
  const textures: LabelTextures = { art, mask: null };
  if (width && width < PAGE.w * scale * Math.SQRT1_2) {
    paint(art, "art", width / PAGE.w);
    textures.refine = () => paint(document.createElement("canvas"), "art");
  } else {
    paint(art, "art");
  }
  if (!foil) return textures;

  // Keep foil classification, bump and softness at final resolution throughout.
  const old = previous?.mask;
  if (old && old.bleedShift === BLEED_SHIFT && old.fontCss === fontCss && old.plan.length === plan.length
      && plan.every((item, i) => sameMaskItem(item, old.plan[i], assets, old.assets))) {
    textures.mask = old;
  } else {
    const canvas = paint(document.createElement("canvas"), "mask");
    textures.mask = { canvas, plan, assets, fontCss, bleedShift: BLEED_SHIFT };
  }
  return textures;
}
