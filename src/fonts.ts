// fonts.ts — the ONE gate between the label's font files and the app. Fetches
// each bundled family's TTFs once, or takes an imported family's bytes from
// registerImportedFont (loadFonts: the bytes the PDF/PSD builds embed and the
// inspector's glyph checks parse), registers those same bytes
// as document faces under labelFontCss(id), and hands back the face-aware
// canvas measure that hit-testing and the in-place editor share. Measurement
// is unkerned, matching the PDF's drawText (#86). Text layers may override
// the master family; the same family choice reaches measurement, drawing,
// the editor and export. Loaded faces are cached. importedFamilies() names
// the registered imported families for fontFamily/fontFamilyOf, and
// importedFontBundle hands their bytes back to a save.
// Parsing font bytes with fontkit (glyph outlines and metrics) goes through
// fontkit.ts instead: it must stay Node-safe, and this module's ?url imports
// are not.
import poppinsRegular from "./assets/fonts/Poppins-Regular.ttf?url";
import poppinsSemiBold from "./assets/fonts/Poppins-SemiBold.ttf?url";
import poppinsBold from "./assets/fonts/Poppins-Bold.ttf?url";
import barlowRegular from "./assets/fonts/BarlowCondensed-Regular.ttf?url";
import barlowSemiBold from "./assets/fonts/BarlowCondensed-SemiBold.ttf?url";
import barlowBold from "./assets/fonts/BarlowCondensed-Bold.ttf?url";
import {
  FACE_WEIGHT, isImportedFontId, labelFontCss,
  type BundledFontId, type FontFamily, type FontFamilyId, type ImportedFontId,
} from "./fontCatalog";
import { importedFontId } from "./fontImport";
import type { ImportedFont } from "./labelfile";
import type { MeasureFace } from "./plan";
import type { Assets } from "./pdf/build";
import { t } from "@/i18n";

// Re-exported so the app's callers keep one import; canvas/draw reads them
// from fontCatalog directly, since this module's ?url imports are not Node-safe.
export { FACE_WEIGHT, labelFontCss };

type Face = "regular" | "semibold" | "bold";

/** The ?url side of the catalog: Vite needs static imports, so this is the
 *  one place a family's face URLs are wired up. */
const FONT_URLS: Record<BundledFontId, Record<Face, string>> = {
  poppins: { regular: poppinsRegular, semibold: poppinsSemiBold, bold: poppinsBold },
  "barlow-condensed": { regular: barlowRegular, semibold: barlowSemiBold, bold: barlowBold },
};

const importedFonts = new Map<ImportedFontId, ImportedFont>();
let families: ReadonlyMap<ImportedFontId, FontFamily> = new Map();

/** Make an imported family loadable: loadFonts serves its bytes from here.
 *  Its names are parsed now, once, so importedFamilies() never re-parses on a
 *  render. Ids are content hashes, so registering an id again is a no-op.
 *
 *  The one door every font from a file comes through, so it checks the bytes
 *  hash to `id` (importedFontId) first and refuses them if not, even when the
 *  id is already registered: every tab shares this registry, so a crafted file
 *  must not be able to put its glyphs, or its bytes in a save, under another
 *  file's font. */
export async function registerImportedFont(id: ImportedFontId, font: ImportedFont): Promise<void> {
  if (await importedFontId(font) !== id) throw new Error(t("This file's font {{family}} is damaged.", { family: font.family }));
  // Same id, other bytes: only a hash collision gets here, so refuse it
  // rather than let the first font registered stand in for the second.
  const alreadyRegistered = () => {
    const known = importedFonts.get(id);
    if (!known) return false;
    const same = (a: Uint8Array, b: Uint8Array) => a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
    if (!(["regular", "semibold", "bold"] as const).every((f) => same(known.faces[f].bytes, font.faces[f].bytes)))
      throw new Error(t("This file's font {{family}} is damaged.", { family: font.family }));
    return true;
  };
  if (alreadyRegistered()) return;
  const { importedFamily } = await import("./fontkit");
  // Another tab may have registered this id while its parser was loading.
  if (alreadyRegistered()) return;
  const family = importedFamily(font);
  importedFonts.set(id, font);
  families = new Map(families).set(id, family);
}

/** registerImportedFont for every font a file carries. Rejects if any font is
 *  damaged; an open awaits it before its first render, and fails on that. */
export async function registerImportedFonts(fonts: Record<ImportedFontId, ImportedFont> | undefined): Promise<void> {
  await Promise.all(Object.entries(fonts ?? {}).map(([id, font]) => registerImportedFont(id as ImportedFontId, font)));
}

/** The registered fonts for `ids`, which a .label or .master save packs, or
 *  undefined when none are. Ids not registered are skipped. The registry
 *  never drops a font, so one an undo brings back is still here to save. */
export function importedFontBundle(ids: Iterable<ImportedFontId>): Record<ImportedFontId, ImportedFont> | undefined {
  const out: Record<ImportedFontId, ImportedFont> = {};
  for (const id of ids) {
    const font = importedFonts.get(id);
    if (font) out[id] = font;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The registered imported families, for fontFamily/fontFamilyOf. A new map
 *  after each registration, the same map otherwise. */
export const importedFamilies = (): ReadonlyMap<ImportedFontId, FontFamily> => families;

/** A measurement context with kerning OFF. The PDF is drawn unkerned
 *  (pdf-lib's drawText places raw glyph advances), and canvas/draw paints
 *  unkerned to match, so measuring with the canvas default (kerned) would
 *  size a kern-table family like Barlow Condensed ~8% narrower than both
 *  (#86). Exports plan with pdf/build's pdfMeasureFace instead, so the
 *  file stays exact even on an engine that ignores fontKerning. */
function unkernedContext(): CanvasRenderingContext2D {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw new Error(t("Could not create the font measurement canvas."));
  ctx.fontKerning = "none";
  // Print geometry must not inherit a platform's small-screen font hinting:
  // Linux otherwise rounds glyph advances before the plate scales them.
  ctx.textRendering = "geometricPrecision";
  return ctx;
}

const fontsPromises = new Map<FontFamilyId, Promise<Assets["fonts"]>>();

/** A family's three face files, fetched once per page (the app window, the
 *  dev strokecap page), or for an imported family the registered bytes with
 *  no fetch. Memoized per family; a failed load clears
 *  that family's memo so the next caller retries rather than replaying the
 *  rejection forever. */
export function loadFonts(id: FontFamilyId = "poppins"): Promise<Assets["fonts"]> {
  const cached = fontsPromises.get(id);
  if (cached) return cached;
  if (isImportedFontId(id)) {
    const font = importedFonts.get(id);
    if (!font) return Promise.reject(new Error(t("An imported font this label uses is not loaded.")));
    const p = Promise.resolve({ regular: font.faces.regular.bytes, semibold: font.faces.semibold.bytes, bold: font.faces.bold.bytes });
    fontsPromises.set(id, p);
    return p;
  }
  const urls = FONT_URLS[id];
  const get = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer());
  const p = Promise.all([get(urls.regular), get(urls.semibold), get(urls.bold)])
    .then(([regular, semibold, bold]) => ({ regular, semibold, bold }))
    .catch((error) => {
      fontsPromises.delete(id);
      throw error;
    });
  fontsPromises.set(id, p);
  return p;
}

const registrationPromises = new Map<FontFamilyId, Promise<void>>();

/** Register each family once, from loadFonts' bytes (FontFace copies them,
 *  so the builds still own theirs); failed loads can be retried. */
function registerFaces(id: FontFamilyId = "poppins"): Promise<void> {
  const cached = registrationPromises.get(id);
  if (cached) return cached;
  const css = labelFontCss(id);
  // Assets types the bytes over ArrayBufferLike; loadFonts' come from fetch
  // or a read file, never a SharedArrayBuffer, which is all FontFace rules out.
  const face = (bytes: Uint8Array, weight: string) => new FontFace(css, bytes as Uint8Array<ArrayBuffer>, { weight }).load();
  const p = loadFonts(id).then((bytes) => Promise.all([
    face(bytes.regular, "400"), face(bytes.semibold, "600"), face(bytes.bold, "700"),
  ])).then((faces) => {
    faces.forEach((face) => document.fonts.add(face));
  }).catch((error) => {
    registrationPromises.delete(id);
    throw error;
  });
  registrationPromises.set(id, p);
  return p;
}

/** Face-aware canvas measure for the plan and renderer. */
const facesPromises = new Map<string, Promise<MeasureFace>>();

/** The measure for a label whose default family is `id` and whose layers
 *  also draw with `others` (see fontCatalog's usedFontFamilies). Only those
 *  families' faces are fetched (#411); a family a layer picks later loads on
 *  the next call that names it. Memoized per family set. */
export function loadLabelFaces(id: FontFamilyId = "poppins", others: readonly FontFamilyId[] = []): Promise<MeasureFace> {
  const families = [...new Set([id, ...others])];
  const key = [id, ...families.slice(1).sort()].join(",");
  const cached = facesPromises.get(key);
  if (cached) return cached;
  // Memoized like registerFaces: callers sit on hot paths (the dev preview
  // effect re-asks per rebuild), and the measurement canvas is reusable.
  const p: Promise<MeasureFace> = Promise.all(families.map(registerFaces)).then((): MeasureFace => {
    const ctx = unkernedContext();
    // Planning repeats the same runs for hit boxes, plates and unchanged
    // layers during edits. Keep exact CSS-pixel widths, never rounded ones.
    // Bound retained strings across a long editing session.
    const widths = new Map<string, number>();
    let currentFont = "";
    return (text, size, face, family = id) => {
      const font = `${FACE_WEIGHT[face]} ${size}px ${labelFontCss(family)}`;
      const key = `${font}\n${text}`;
      const cached = widths.get(key);
      if (cached !== undefined) return cached;
      if (font !== currentFont) {
        ctx.font = font;
        currentFont = font;
      }
      const width = ctx.measureText(text).width;
      if (widths.size >= 1024) widths.clear();
      widths.set(key, width);
      return width;
    };
  }).catch((error) => {
    facesPromises.delete(key);
    throw error;
  });
  facesPromises.set(key, p);
  return p;
}
