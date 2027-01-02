import { expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { PNG } from "pngjs";
import { printSignature } from "../src/artworkApproval";
import { SHIPPED_BLEED_IN } from "../src/layout";
import type { QrLayer } from "../src/model/layers";
import { buildArtPdf, buildMaskPdf, buildPrintPdf } from "../src/pdf/build";
import { planLayers } from "../src/planLayers";
import { planOutput } from "../src/printPlan";
import type { PlacedLayer } from "../src/planLayers";
import { qrShapes } from "../src/qr";
import { assets, contentStreamText, measure } from "./fixtures";

const qr: QrLayer = {
  id: "qr", name: "QR", kind: "qr", enabled: true, anchor: "left", x: 60, y: 60, size: 50,
  value: "https://lolev.beer/beer/blue-agate", qrStyle: "square",
  style: { fill: "#000000", layer: "white", stroke: "#FFFFFF", strokeLayer: "white", strokeWidth: 0 },
};
const backdrop: PlacedLayer = { kind: "paths", id: "backdrop", x: 0, y: 0, paths: ["M0 0h200v200h-200Z"], fill: "#000000", layer: "metallic", stroke: null };

it.each([0, 90] as const)("prints a real white QR quiet zone and White Ink backing at rotation %s", async rotation => {
  const dir = mkdtempSync(join(tmpdir(), "code-backing-"));
  try {
    const quiet = 4 * qr.size / qrShapes(qr.value).count;
    const pixel = (bytes: Uint8Array) => {
      const pdf = join(dir, "proof.pdf"), png = join(dir, "pixel");
      writeFileSync(pdf, bytes);
      execFileSync("pdftoppm", ["-png", "-singlefile", "-r", "72", "-x", String(Math.floor(qr.x - quiet / 2)), "-y", "75", "-W", "1", "-H", "1", pdf, png]);
      return [...PNG.sync.read(readFileSync(`${png}.png`)).data.subarray(0, 3)];
    };
    const unbacked = [backdrop, ...planLayers([{ ...qr, rotation }], measure, {}, { output: true })];
    const backed = [backdrop, ...planLayers([{ ...qr, rotation, solidBackground: true }], measure, {}, { output: true })];
    expect(pixel(await buildArtPdf(unbacked, assets))).toEqual([0, 0, 0]);
    expect(pixel(await buildArtPdf(backed, assets))).toEqual([255, 255, 255]);
    expect(pixel(await buildMaskPdf(unbacked, assets))).toEqual([255, 255, 255]);
    expect(pixel(await buildMaskPdf(backed, assets))).toEqual([0, 156, 215]);
    const print = await contentStreamText(await buildPrintPdf(backed, assets));
    const spot = print.slice(print.indexOf("/OC /OCW BDC"));
    expect(spot).toContain("1 scn");
    expect(spot).toContain("0 scn");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("preserves old exports when the optional backing is absent and invalidates approval when enabled", async () => {
  const oldItems = planLayers([qr], measure, {}, { output: true });
  const offItems = planLayers([{ ...qr, solidBackground: false }], measure, {}, { output: true });
  expect(await buildPrintPdf(oldItems, assets)).toEqual(await buildPrintPdf(offItems, assets));
  const backed = { ...qr, solidBackground: true };
  const signature = async (layer: QrLayer) => {
    const output = await planOutput({ dpi: 300, bleedIn: SHIPPED_BLEED_IN }, {}, "poppins", [layer], async () => assets.fonts);
    return printSignature({
      drawLayers: [layer], family: "poppins", liveImages: {}, texture: null, mask: null, planAssets: () => ({}), output,
    }, { dpi: 300, bleedIn: SHIPPED_BLEED_IN, cmykPdf: false }, false);
  };
  expect(await signature(backed)).not.toEqual(await signature(qr));
});
