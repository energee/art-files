import { PNG } from "pngjs";
import { quietModulesFor } from "../../src/barcode";
import type { BarcodeLayer, Symbology } from "../../src/model/layers";
import { planLayers, type PlacedLayer } from "../../src/planLayers";
import { pdfMeasureFace } from "../../src/pdf/build";
import { assets, lolevPlan } from "../fixtures";
import { lolevMaster, lolevQrUrl } from "./lolevMaster";

/** Ordinary beer names of every length the shipped layout takes (#542). */
export const LOLEV_QR_NAMES = [
  "Audit Labradorite", "Lupula", "Hazy", "Obsidian Stout", "Double Dry Hopped Citra",
  "Golden Hour Lager", "Pils", "Kölsch", "Big Bad Barleywine Reserve", "Topaz IPA",
];

export const AI_CODE_BACKGROUNDS = ["light", "dark", "textured"] as const;
type CodeBackground = typeof AI_CODE_BACKGROUNDS[number];

export interface CodeCrop {
  name: string;
  haloOnly?: boolean;
  format: "UPCA" | "EAN13" | "Code128" | "QRCode";
  payload: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CodeSheet {
  items: PlacedLayer[];
  crops: CodeCrop[];
}

/** Keep the Lolev halo-only symbols AND the solid-background fixtures
 *  from plan-layers.test. The scanner never supplies a backing or margin. */
export async function aiCodeSheet(): Promise<CodeSheet> {
  const backgroundPlan = await lolevPlan({
    overrides: { background: { asset: "background" } },
    custom: { background: { aspect: 256 / 160, art: { kind: "raster", w: 256, h: 160 } } },
  });
  const items = backgroundPlan.filter((item) => item.id === "background");
  if (items.length !== 1 || items[0].kind !== "page") throw new Error("Missing code background");
  const crops: CodeCrop[] = [];
  const measure = await pdfMeasureFace({ poppins: assets.fonts }, "poppins");
  const barcodes: { symbology: Symbology; format: CodeCrop["format"]; halo: string; backed: string }[] = [
    { symbology: "upc-a", format: "UPCA", halo: "850051366224", backed: "012345678905" },
    { symbology: "ean-13", format: "EAN13", halo: "5901234123457", backed: "5901234123457" },
    { symbology: "code-128", format: "Code128", halo: "LOLEV-128", backed: "LOLEV-42" },
  ];
  for (const [index, { symbology, format, halo, backed }] of barcodes.entries()) {
    const plan = await lolevPlan({ overrides: { barcode: {
      x: 20 + 160 * index, y: 20, rotation: 0, symbology, value: halo,
    } } });
    const barcode = plan.find((item) => item.id === "barcode");
    if (barcode?.kind !== "barcode") throw new Error(`Missing planned ${symbology}`);
    items.push(barcode);
    const margin = 15;
    const x = Math.min(...barcode.footprint.map((rect) => rect.x)) - margin;
    const y = Math.min(...barcode.footprint.map((rect) => rect.yTop)) - margin;
    const right = Math.max(...barcode.footprint.map((rect) => rect.x + rect.w)) + margin;
    const bottom = Math.max(...barcode.footprint.map((rect) => rect.yTop + rect.h)) + margin;
    // ZXing reports UPC-A as the equivalent zero-prefixed GTIN-13.
    const payload = (value: string) => symbology === "upc-a" ? `0${value}` : value;
    crops.push({ name: symbology, format, haloOnly: true, payload: payload(halo), x, y, w: right - x, h: bottom - y });

    const top = index === 2 ? 306 : 240;
    const layer: BarcodeLayer = {
      id: symbology, name: symbology, kind: "barcode", enabled: true, x: index === 1 ? 299 : 8, y: top, anchor: "left",
      symbology, value: backed, h: 30, moduleW: 2.5, solidBackground: true, rotation: 0,
      style: { fill: "#000000", layer: "white", stroke: "#FFFFFF", strokeWidth: 2 },
    };
    const placed = planLayers([layer], measure, {}, { output: true });
    const code = placed.find((item) => item.kind === "barcode");
    if (!code) throw new Error(`Missing backed ${symbology}`);
    items.push(...placed);
    const last = code.geo.bars.at(-1)!;
    const width = last.x + last.w + quietModulesFor(symbology) * code.geo.mod - layer.x;
    crops.push({ name: symbology, format, payload: payload(backed), x: layer.x - 4, y: top - 4, w: width + 8, h: 66 });
  }
  const qrLayer = lolevMaster().layers.find((layer) => layer.id === "qr");
  if (qrLayer?.kind !== "qr") throw new Error("Missing shipped QR layer");
  for (const [index, name] of ["Labradorite", ...LOLEV_QR_NAMES].entries()) {
    const x = 20 + (index % 6) * 80;
    const y = 85 + Math.floor(index / 6) * 80;
    const plan = await lolevPlan({ values: { name }, overrides: { qr: { x, y } } });
    const qr = plan.filter((item) => item.id === "qr");
    if (!qr.length || qr.some((item) => item.kind !== "paths")) throw new Error(`Missing planned QR for ${name}`);
    items.push(...qr);
    const margin = 10;
    crops.push({ name, format: "QRCode", payload: lolevQrUrl(name), x: x - margin, y: y - margin,
      w: qrLayer.size + 2 * margin, h: qrLayer.size + 2 * margin });
  }
  return { items, crops };
}

/** Deterministic opaque fields; the texture has both light and dark cells,
 *  not a symbol-specific quiet-zone plate. */
export function codeBackgroundPng(background: CodeBackground): Uint8Array {
  const png = new PNG({ width: 256, height: 160 });
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
    let r = 245, g = 242, b = 232;
    if (background === "dark") {
      r = 24; g = 28; b = 34;
    } else if (background === "textured") {
      const grain = (x * 37 + y * 19) % 31;
      if ((Math.floor(x / 4) + Math.floor(y / 4)) % 2) {
        r = 38 + grain; g = 47 + grain; b = 58 + grain;
      } else {
        r = 210 + grain; g = 190 + grain; b = 160 + grain;
      }
    }
    const offset = (y * png.width + x) * 4;
    png.data[offset] = r;
    png.data[offset + 1] = g;
    png.data[offset + 2] = b;
    png.data[offset + 3] = 255;
  }
  return PNG.sync.write(png);
}
