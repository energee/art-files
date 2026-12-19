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
  /** Both plates promote together, never a full-size wrap with a draft mask. */
  detail?: {
    plan: readonly PlacedLayer[];
    width: number;
    height: number;
    finish: (pair?: { art: HTMLCanvasElement; mask: HTMLCanvasElement | null }) => LabelTextures;
  };
  /** Null is a solid white-ink flood, not an unpainted metallic page. */
  mask: MaskPlate | null;
}

/** Ordinary raster art adds white ink. A print mask can expose stock even
 *  when no page mask or metallic artwork is present. */
function needsMask(item: PlacedLayer, assets: CanvasAssets): boolean {
  switch (item.kind) {
    case "page": return item.role === "mask" && !!assets.images?.[item.asset];
    case "image": return item.printMask?.effect === "metallic" && !!item.asset && !!assets.images?.[item.asset];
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
    if (a.kind === "image" && b.kind === "image" && (a.printMask?.effect !== b.printMask?.effect
      || a.printMask?.invert !== b.printMask?.invert)) return false;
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
  opening?: { art: HTMLCanvasElement; mask: HTMLCanvasElement | null },
): LabelTextures {
  const scale = Math.min(4, 4096 / Math.max(PAGE.w, PAGE.h));
  const width = Math.round(PAGE.w * scale), height = Math.round(PAGE.h * scale);
  const paint = (mode: "art" | "mask", w: number, h: number, canvas = document.createElement("canvas")) => {
    canvas.width = w;
    canvas.height = h;
    drawPlate(canvas.getContext("2d")!, plan, assets, mode, fontCss);
    return canvas;
  };
  const foil = plan.some(item => needsMask(item, assets));
  const plate = (canvas: HTMLCanvasElement): MaskPlate => ({ canvas, plan, assets, fontCss, bleedShift: BLEED_SHIFT });
  // Detached 2D canvases are immutable from here on. Never retain a zoomed
  // backing store larger than the final textures or borrow an active editor.
  const saved = opening && opening.art.width <= width && opening.art.height <= height ? opening : null;
  const art = saved?.art ?? document.createElement("canvas");
  const requested = begin?.(art, foil);
  const old = previous?.mask;
  const reuseMask = foil && old && !previous.detail && old.bleedShift === BLEED_SHIFT && old.fontCss === fontCss
    && old.plan.length === plan.length
    && plan.every((item, i) => sameMaskItem(item, old.plan[i], assets, old.assets)) ? old : null;

  // Reusing an existing paint costs no raster pass. Without one, only paint
  // twice when doing so at least halves the opening upload.
  if (requested && (saved || requested < width * Math.SQRT1_2)) {
    if (!saved) paint("art", requested, Math.round(PAGE.h * requested / PAGE.w), art);
    if (art.width !== width || art.height !== height) {
      const mask = foil ? reuseMask ?? plate(saved?.mask ?? paint("mask", art.width, art.height)) : null;
      return {
        art, mask,
        detail: {
          width, height, plan,
          finish: pair => ({
            art: pair?.art ?? paint("art", width, height),
            mask: foil ? reuseMask ?? plate(pair?.mask ?? paint("mask", width, height)) : null,
          }),
        },
      };
    }
  }
  const exact = saved?.art.width === width && saved.art.height === height;
  return {
    art: exact ? art : paint("art", width, height, saved ? undefined : art),
    mask: foil ? reuseMask ?? plate((exact && saved.mask) || paint("mask", width, height)) : null,
  };
}
