import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { run } from "./print-plates";

/** Poppler composites the magenta alternate for White Ink. Turn that layer
 *  off like Separations Preview, without editing either drawing stream.
 *  Ghostscript reads the original file for the actual five separations. */
async function processPdf(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const properties = doc.catalog.lookup(PDFName.of("OCProperties"), PDFDict);
  const groups = properties.lookup(PDFName.of("OCGs"), PDFArray);
  if (groups.size() !== 1 || groups.lookup(0, PDFDict).lookup(PDFName.of("Name"), PDFString).decodeText() !== "White Ink")
    throw new Error("Expected a single White Ink layer");
  const defaults = properties.lookup(PDFName.of("D"), PDFDict);
  defaults.set(PDFName.of("ON"), doc.context.obj([]));
  defaults.set(PDFName.of("OFF"), groups);
  return doc.save({ objectsPerTick: Infinity });
}

/** Raw PPM avoids compressing and decoding two full-page PNGs at 600 dpi. */
export async function processRaster(bytes: Uint8Array, dpi: number) {
  const dir = mkdtempSync(join(tmpdir(), "ai-process-"));
  try {
    const base = join(dir, "art");
    writeFileSync(`${base}.pdf`, await processPdf(bytes));
    run("pdftoppm", ["-singlefile", "-r", String(dpi), `${base}.pdf`, base]);
    const ppm = readFileSync(`${base}.ppm`);
    const header = /^P6\s+(\d+)\s+(\d+)\s+255\n/.exec(ppm.toString("ascii", 0, 64));
    if (!header) throw new Error("Expected a binary RGB PPM from Poppler");
    const width = Number(header[1]), height = Number(header[2]);
    const data = ppm.subarray(header[0].length);
    if (data.length !== width * height * 3) throw new Error("Incomplete RGB raster");
    return { width, height, data };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
