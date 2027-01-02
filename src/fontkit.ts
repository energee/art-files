// fontkit.ts — the one place a label font's bytes become a fontkit Font for
// glyph-level work (PSD barcode digit outlines, inspector glyph heights).
// Node-safe on purpose (no ?url imports), unlike the DOM gate in fonts.ts,
// because the headless harness builds PSDs too. pdf-lib's own embedding
// registers fontkit separately (pdf/build.ts) and never comes through here.
import fontkit, { type Font } from "@pdf-lib/fontkit";
import type { FontFamily } from "./fontCatalog";
import type { ImportedFont } from "./labelfile";
import type { Face } from "./plan";

// @pdf-lib/fontkit's `.d.ts` types `Glyph.path` as the builder-method-only
// `Path` interface and omits the `commands` array those methods record to.
// Declaring it here types every glyph's path (layout runs, getGlyph, ...)
// with no cast; the runtime has always carried it.
declare module "@pdf-lib/fontkit" {
  interface Path {
    /** The outline as recorded, one entry per builder call. */
    commands: {
      command: "moveTo" | "lineTo" | "quadraticCurveTo" | "bezierCurveTo" | "closePath";
      args: number[];
    }[];
  }
}

// Font bytes are immutable document assets. Share their parsed tables and
// glyphs between metadata, inspector checks and export; replaced bytes have a
// new identity. Weak keys do not retain a closed document's fonts.
const parsedFonts = new WeakMap<Uint8Array, Font>();

/** Parse each byte asset once. Callers treat the returned font as read-only. */
export function openFont(bytes: Uint8Array): Font {
  let font = parsedFonts.get(bytes);
  if (!font) {
    font = fontkit.create(bytes);
    parsedFonts.set(bytes, font);
  }
  return font;
}

/** Each face's PostScript name comes from its own file. The CLI needs these
 * synchronously; the editor loads this module only for an imported family. */
export function importedFamily(font: ImportedFont): FontFamily {
  const ps = (face: Face) => openFont(font.faces[face].bytes).postscriptName ?? font.family;
  return { label: font.family, ps: { regular: ps("regular"), semibold: ps("semibold"), bold: ps("bold") } };
}
