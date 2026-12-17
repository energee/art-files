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
): LabelTextures {
  const scale = Math.min(4, 4096 / Math.max(PAGE.w, PAGE.h));
  const plate = (mode: "art" | "mask") => {
    const c = document.createElement("canvas");
    c.width = Math.round(PAGE.w * scale);
    c.height = Math.round(PAGE.h * scale);
    drawPlate(c.getContext("2d")!, plan, assets, mode, fontCss);
    return c;
  };
  const art = plate("art");
  if (!plan.some(item => needsMask(item, assets))) return { art, mask: null };
  const old = previous?.mask;
  if (old && old.bleedShift === BLEED_SHIFT && old.fontCss === fontCss && old.plan.length === plan.length
      && plan.every((item, i) => sameMaskItem(item, old.plan[i], assets, old.assets))) {
    return { art, mask: old };
  }
  return { art, mask: { canvas: plate("mask"), plan, assets, fontCss, bleedShift: BLEED_SHIFT } };
}
