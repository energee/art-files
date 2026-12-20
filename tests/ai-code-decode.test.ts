import { openAsBlob } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { buildAiFile, buildPrintPdf } from "../src/pdf/build";
import { processRaster } from "./ai-render";
import { assets } from "./fixtures";
import { AI_CODE_BACKGROUNDS, aiCodeSheet, codeBackgroundPng, type CodeCrop } from "./fixtures/ai-codes";

const require = createRequire(import.meta.url);
const wasm = await openAsBlob(require.resolve("zxing-wasm/reader/zxing_reader.wasm"));
prepareZXingModule({ overrides: { wasmBinary: await wasm.arrayBuffer() } });

const DPI = 600, SCALE = DPI / 72;
const sheet = await aiCodeSheet();
type Raster = Awaited<ReturnType<typeof processRaster>>;

function cropImage(art: Raster, crop: CodeCrop): ImageData {
  const x = Math.floor(crop.x * SCALE), y = Math.floor(crop.y * SCALE);
  const width = Math.ceil((crop.x + crop.w) * SCALE) - x;
  const height = Math.ceil((crop.y + crop.h) * SCALE) - y;
  if (x < 0 || y < 0 || x + width > art.width || y + height > art.height) throw new Error(`Clipped ${crop.name}`);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    let source = ((y + row) * art.width + x) * 3;
    let target = row * width * 4;
    for (let col = 0; col < width; col++) {
      data[target++] = art.data[source++];
      data[target++] = art.data[source++];
      data[target++] = art.data[source++];
      data[target++] = 255;
    }
  }
  return { data, width, height } as ImageData;
}

/** Rotate the full crop including the original quiet zone and background.
 *  Every orientation gets its own decode, never a retry of another turn. */
function quarterTurn({ data, width, height }: ImageData): ImageData {
  const out = new Uint8ClampedArray(data.length);
  const pixels = new Uint32Array(data.buffer), dest = new Uint32Array(out.buffer);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    dest[x * height + height - 1 - y] = pixels[y * width + x];
  return { data: out, width: height, height: width } as ImageData;
}

async function scan(art: Raster, crop: CodeCrop) {
  let image = cropImage(art, crop);
  const results: string[][] = [];
  for (let turn = 0; turn < 4; turn++) {
    // A 600 dpi dots QR has ~20 samples/module. ZXing's 4x pyramid keeps
    // the ring finders detectable at all angles without changing the artwork.
    const options = crop.format === "QRCode" ? { downscaleFactor: 4 } : {};
    const codes = await readBarcodes(image, { formats: [crop.format], tryHarder: true, ...options });
    results.push(codes.map((code) => code.text));
    if (turn !== 3) image = quarterTurn(image);
  }
  return results;
}

it.each(AI_CODE_BACKGROUNDS)("decodes the backed barcodes and dots QR corpus at every quarter-turn on %s", async (background) => {
  const input = { ...assets, images: { background: { kind: "png" as const, bytes: codeBackgroundPng(background) } } };
  const art = await processRaster(await buildAiFile(sheet.items, input), DPI);
  for (const crop of sheet.crops) {
    if (crop.haloOnly) continue;
    const results = await scan(art, crop);
    for (const [turn, result] of results.entries())
      expect.soft(result, `${background}, ${crop.name}, ${turn * 90}°`).toEqual([crop.payload]);
  }
}, 30_000);

// Additional Lolev controls: the stock 2.4 pt halo does NOT cover the whole
// quiet zone. Record unreadable print cases separately, never as successful
// decodes. Require the same payload when readable and no new misses in AI.
it.each(AI_CODE_BACKGROUNDS)("preserves halo-only print readability and quiet zones on %s", async (background) => {
  const input = { ...assets, images: { background: { kind: "png" as const, bytes: codeBackgroundPng(background) } } };
  const items = sheet.items.filter((p) => p.kind === "page" || p.id === "barcode");
  const print = await processRaster(await buildPrintPdf(items, input), DPI);
  const art = await processRaster(await buildAiFile(items, input), DPI);
  for (const crop of sheet.crops) {
    if (!crop.haloOnly) continue;
    const reference = await scan(print, crop);
    const results = await scan(art, crop);
    for (const [turn, result] of results.entries()) {
      const label = `${background}, ${crop.name}, ${turn * 90}°`;
      const unreadable = background === "dark" || (background === "textured" && crop.format === "UPCA");
      expect.soft(reference[turn], `print: ${label}`).toEqual(unreadable ? [] : [crop.payload]);
      expect.soft(result, `AI: ${label}`).toEqual(reference[turn]);
    }
  }
}, 30_000);
