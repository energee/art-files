// render/plates.ts — a browser entry point that draws a .label's two print
// plates, the art and the white-ink mask, onto canvases: the same plan and
// the same drawPlate Label Lab prints from, with no PDF. Built for another
// site (Task 3 bundles it) that holds a .label, picks its .master, and
// supplies the bundled families' TTF bytes; a family the label or master
// imported comes from their own archives. The steps follow
// scripts/generate-lib.ts buildLabel: unpack, bind the label to the chosen
// master as an open does, bind the page art, resolve, load the faces, decode
// the art, plan for output, paint.
//
// Only v3 labels without the legacy collab roles render. v1 and v2 labels,
// and those roles, need the editor's open path (useOpenLabel.ts: collab art
// adoption, the v1 config parse), so they are refused with a message.
//
// Kept free of fonts.ts (its ?url imports), React, three and Tauri. Modules
// on this path call t() from @/i18n (model/files, model/layers, labelfile,
// logo); the bundle aliases it.
import { createBitmapCache } from "../canvas/bitmapCache";
import { drawPlate, type CanvasAssets } from "../canvas/draw";
import { FACE_WEIGHT, isImportedFontId, labelFontCss, usedFontFamilies, type FontFamilyId } from "../fontCatalog";
import type { LabelAsset } from "../labelfile";
import { liveGeometry, PAGE, withGeometry } from "../layout";
import { svgAspect } from "../logo";
import { guideLines } from "../model/convert";
import { unpackLabel, unpackMaster } from "../model/files";
import { PAGE_ART_ID, type LabelFile, type Master } from "../model/layers";
import { rebindLabel } from "../model/rebindLayers";
import { foldLabelScale, resolveLayers } from "../model/resolveLayers";
import type { MeasureFace, PlanAssets } from "../plan";
import { planLayers } from "../planLayers";

type Faces = { regular: Uint8Array; semibold: Uint8Array; bold: Uint8Array };
/** The caller's bytes for each bundled family the label may draw with. */
export type FontBytes = Record<FontFamilyId, Faces>;

/** Print resolution: no plate is drawn denser than this. */
const MAX_SCALE = 300 / 72;

/** The master a .label names, for the caller to pick a .master by; undefined
 *  for a v1 label, which names none. Throws on bytes that are not a .label. */
export function labelMasterId(label: Uint8Array): string | undefined {
  const u = unpackLabel(label);
  return (u.label ?? u.v2)?.masterId;
}

/** The art plate and the white-ink mask plate, each at most `maxArea`
 *  pixels and 300 dpi. With no mask art in the label or master, the mask
 *  plate floods white ink and knocks the metallic elements back out, as
 *  Label Lab prints it. The label renders against `master` whatever id it
 *  names. Throws on a v1/v2 label, a v3 label still carrying the legacy
 *  collab folders, a layer that does not resolve, an image or font family no
 *  file or `fonts` supplies. The live page geometry (layout.ts) is untouched
 *  after. */
export async function renderLabelPlates(input: {
  label: Uint8Array;
  master: Uint8Array;
  fonts: FontBytes;
  maxArea: number;
}): Promise<{ art: OffscreenCanvas; mask: OffscreenCanvas }> {
  const unpacked = unpackLabel(input.label);
  // A v3 label can still carry the legacy collab roles, which only the
  // editor's open adopts (as image values); a re-save in Label Lab writes them anew.
  if (!unpacked.label || unpacked.assets.collabLeft || unpacked.assets.collabCenter)
    throw new Error("Open and save this label in Label Lab first");
  const { master, assets: masterAssets } = unpackMaster(input.master);
  // The label's own art and fonts win over the master's, per id.
  const texture = unpacked.assets.texture ?? masterAssets.texture;
  const maskArt = unpacked.assets.mask ?? masterAssets.mask;
  const images = { ...masterAssets.customImages, ...unpacked.assets.customImages };
  const imported = { ...masterAssets.fonts, ...unpacked.assets.fonts };

  const label = withPageArt(
    rebindLabel(foldLabelScale(unpacked.label, master), undefined, master).label, master, !!texture, !!maskArt);
  const resolved = resolveLayers(master, label.enabledVariants, label.values, label.overrides);
  const errors = Object.entries(resolved.errors);
  if (errors.length) throw new Error(errors.map(([id, e]) => `${id}: ${e}`).join("\n"));

  const family: FontFamilyId = master.fontFamily ?? "poppins";
  const families = usedFontFamilies(family, resolved.layers);
  const facesOf = (id: FontFamilyId): Faces => {
    if (isImportedFontId(id)) {
      const font = imported[id];
      if (font) return { regular: font.faces.regular.bytes, semibold: font.faces.semibold.bytes, bold: font.faces.bold.bytes };
    } else if (input.fonts[id]) return input.fonts[id];
    throw new Error(`font family ${id} is not in the label, the master or the fonts given`);
  };

  // Every referenced image: page art and rasters decode to bitmaps, an SVG
  // plans as paths and needs none.
  const sources: Record<string, LabelAsset | undefined> = {
    ...images, [PAGE_ART_ID.background]: texture, [PAGE_ART_ID.mask]: maskArt,
  };
  const referenced = new Set(resolved.layers.flatMap((l) => l.kind === "image" && l.asset ? [l.asset] : []));
  for (const id of referenced) if (!sources[id]) throw new Error(`missing image asset "${id}"`);

  const custom: NonNullable<PlanAssets["custom"]> = {};
  const bitmaps: Record<string, ImageBitmap> = {};
  const decoder = createBitmapCache();
  const added: FontFace[] = [];
  try {
    // allSettled, so every loaded face is recorded before `finally` removes
    // them, even when another load or decode failed.
    const settled = await Promise.allSettled([
      ...families.map(async (id) => added.push(...await addFaces(id, facesOf(id)))),
      ...[...referenced].map(async (id) => {
        const a = sources[id]!;
        if (/\.svg$/i.test(a.name)) {
          const svg = new TextDecoder().decode(a.bytes);
          custom[id] = { aspect: svgAspect(svg), art: { kind: "svg", svg } };
          return;
        }
        const bmp = bitmaps[id] = await decoder.get(a.bytes);
        custom[id] = { aspect: bmp.width / bmp.height };
      }),
    ]);
    for (const r of settled) if (r.status === "rejected") throw r.reason;
    const measure = unkernedMeasure(family);
    const drawAssets: CanvasAssets = { images: bitmaps };
    // Plan and paint in one synchronous run at this master's bleed; the
    // app's live geometry comes back after, whatever it was.
    return withGeometry({ bleedIn: master.physical.bleedIn, dpi: liveGeometry().dpi }, () => {
      const plan = planLayers(resolved.layers, measure, { guides: guideLines(master), custom }, { output: true });
      const scale = Math.min(MAX_SCALE, Math.sqrt(input.maxArea / (PAGE.w * PAGE.h)));
      const plate = (mode: "art" | "mask") => {
        const canvas = new OffscreenCanvas(Math.floor(PAGE.w * scale), Math.floor(PAGE.h * scale));
        drawPlate(canvas.getContext("2d")!, plan, drawAssets, mode, labelFontCss(family));
        return canvas;
      };
      return { art: plate("art"), mask: plate("mask") };
    });
  } finally {
    // The faces live in the host page: none outlasts this render.
    for (const face of added) document.fonts.delete(face);
    decoder.retain([]); // closes every bitmap, one still decoding when it lands
  }
}

/** buildLabel's page-art binding: the master's background and mask layers
 *  draw the PAGE_ART_ID art when a file carries it, nothing otherwise. */
function withPageArt(label: LabelFile, master: Master, hasTexture: boolean, hasMask: boolean): LabelFile {
  const overrides = { ...label.overrides };
  for (const [role, has] of [["background", hasTexture], ["mask", hasMask]] as const) {
    const id = master.layers.find((l) => l.kind === "image" && l.role === role)?.id;
    if (id) overrides[id] = { ...overrides[id], asset: has ? PAGE_ART_ID[role] : "" };
  }
  return { ...label, overrides };
}

/** Register one family's three faces under labelFontCss(id), loaded. */
async function addFaces(id: FontFamilyId, faces: Faces): Promise<FontFace[]> {
  const css = labelFontCss(id);
  const loaded = await Promise.all((["regular", "semibold", "bold"] as const).map((f) =>
    new FontFace(css, faces[f] as Uint8Array<ArrayBuffer>, { weight: String(FACE_WEIGHT[f]) }).load()));
  for (const face of loaded) document.fonts.add(face);
  return loaded;
}

/** fonts.ts loadLabelFaces' measure: kerning off, as the PDF and drawPlate
 *  draw (#86). */
function unkernedMeasure(family: FontFamilyId): MeasureFace {
  const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
  ctx.fontKerning = "none";
  return (text, size, face, fam = family) => {
    ctx.font = `${FACE_WEIGHT[face]} ${size}px ${labelFontCss(fam)}`;
    return ctx.measureText(text).width;
  };
}
