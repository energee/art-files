import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import readerUrl from "zxing-wasm/reader/zxing_reader.wasm?url";
import { withProofPages } from "@/approvalPdf";
import { waitForProofStep } from "@/artworkComparison";
import { t } from "@/i18n";
import { SHIPPED_BLEED_IN, WHITE_INK } from "@/layout";
import type { BarcodeLayer, QrLayer } from "@/model/layers";
import type { Box } from "@/model/place";
import type { PlacedLayer } from "@/planLayers";
import { scanBox } from "@/printPreflight";
import { upcDigits } from "@/upc";

// Never let the decoder resolve its default CDN URL, including offline desktop builds.
prepareZXingModule({ overrides: { locateFile: () => readerUrl } });

type Code = BarcodeLayer | QrLayer;
const formats = { "upc-a": "UPCA", "ean-13": "EAN13", "code-128": "Code128", qr: "QRCode" } as const;
const resolutions = [300, 600] as const;

function scanRegion(layer: Code, item: PlacedLayer | undefined, shift: number): Box | undefined {
  if (layer.kind === "barcode" && item?.kind === "barcode") return scanBox(item, layer, shift);
  if (layer.kind !== "qr" || item?.kind !== "paths") return;
  // Include actual surrounding artwork, not an artificial white quiet zone.
  const margin = layer.size / 6;
  return { x: item.x + shift - margin, y: item.y + shift - margin, w: layer.size + 2 * margin, h: layer.size + 2 * margin };
}

/** Inspect process art from the exact PDF being saved, one code-sized bitmap
 * at a time. A nearby symbol must never satisfy a missing or different layer. */
export async function verifyProofCodes(bytes: Uint8Array, codes: Code[], items: PlacedLayer[], bleedIn: number, signal: AbortSignal) {
  const byId = new Map(items.map(item => [item.id, item]));
  const shift = (bleedIn - SHIPPED_BLEED_IN) * 72;
  return withProofPages([bytes], "art", signal, async ([loaded], paint) => {
    if (!loaded) throw new Error(t("The print proof is incomplete."));
    if (loaded.layers) {
      for (const [id, group] of loaded.layers) if (group.name === WHITE_INK) loaded.layers.setVisibility(id, false);
    }
    const canvas = document.createElement("canvas");
    const failures: string[] = [];
    const verified: string[] = [];
    try {
      for (const layer of codes) {
        const box = scanRegion(layer, byId.get(layer.id), shift);
        const format = formats[layer.kind === "qr" ? "qr" : layer.symbology];
        const expected = format === "UPCA" ? upcDigits(layer.value) : layer.value;
        for (const dpi of resolutions) {
          signal.throwIfAborted();
          const scale = dpi / 72;
          const left = box ? Math.max(0, Math.floor(box.x * scale)) : 0;
          const top = box ? Math.max(0, Math.floor(box.y * scale)) : 0;
          const width = box ? Math.ceil(Math.min(loaded.widthPt, box.x + box.w) * scale) - left : 0;
          const height = box ? Math.ceil(Math.min(loaded.heightPt, box.y + box.h) * scale) - top : 0;
          const unreadable = () => failures.push(t("{{name}} at {{dpi}} dpi: could not read the code.", { name: layer.name, dpi }));
          if (!(width > 0 && height > 0 && width * height <= 16_000_000)) {
            unreadable();
            continue;
          }
          canvas.width = width;
          canvas.height = height;
          const image = await paint(loaded, canvas, scale, { left, top });
          const retail = format === "UPCA" || format === "EAN13";
          const found = await waitForProofStep(readBarcodes(image, {
            formats: retail ? ["UPCA", "EAN13"] : [format], textMode: "Plain", tryRotate: true, tryHarder: true,
          }), signal);
          if (!found.length) { unreadable(); continue; }
          // UPC-A has exactly the same bars as zero-prefixed EAN-13.
          const values = found.map(code => {
            if (format === "UPCA" && code.format === "EAN13" && /^0\d{12}$/.test(code.text)) return code.text.slice(1);
            if (format === "EAN13" && code.format === "UPCA" && /^\d{12}$/.test(code.text)) return `0${code.text}`;
            return code.text;
          });
          if (values.length !== 1 || values[0] !== expected) {
            failures.push(t("{{name}} at {{dpi}} dpi: expected {{expected}}, read {{actual}}.", {
              name: layer.name, dpi, expected, actual: values.join(", "),
            }));
          }
        }
        verified.push(`${format} ${JSON.stringify(expected)}: matched at ${resolutions.join(" and ")} dpi`);
      }
    } finally {
      canvas.width = canvas.height = 0;
    }
    if (failures.length) throw new Error([...failures, t("Proof not approved. Check the value, contrast, size and clear space, then try again.")].join("\n"));
    return verified;
  });
}
