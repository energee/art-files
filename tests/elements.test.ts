// Historical per-element fields are still public file inputs. Exercise their
// production migration, not the retired test-only element registry. The Files
// guide promises older configs keep their content and ink when opened.
import { describe, expect, it } from "vitest";
import { defaultConfig, parseConfigFile } from "../src/defaults";
import { configLayers } from "./fixtures";
import type { TextLayer } from "../src/model/layers";
import type { LabelConfig } from "../src/types";

const migrated = (cfg: LabelConfig) =>
  configLayers(parseConfigFile(JSON.stringify({ version: 1, ...cfg })));

describe("legacy element styles through the production file migration", () => {
  it("keeps the independent flat barcode and QR style fields on the right layer", () => {
    const cfg = defaultConfig();
    cfg.qrFill = "#112233";
    cfg.qrLayer = "white";
    cfg.qrStroke = "#334455";
    cfg.qrStrokeLayer = "metallic";
    cfg.qrStrokeWidth = 17;
    cfg.barcodeFill = "#445566";
    cfg.barcodeLayer = "metallic";
    cfg.barcodeStroke = "#778899";
    cfg.barcodeStrokeLayer = "white";
    cfg.barcodeStrokeWidth = 31;
    const layers = migrated(cfg);
    expect(layers.find((l) => l.id === "qr")?.style).toEqual({
      fill: "#112233", layer: "white", stroke: "#334455", strokeLayer: "metallic", strokeWidth: 17,
    });
    expect(layers.find((l) => l.id === "barcode")?.style).toEqual({
      fill: "#445566", layer: "metallic", stroke: "#778899", strokeLayer: "white", strokeWidth: 31,
    });
  });

  it("preserves text content, bold and tracking without leaking a name restyle into another element", () => {
    const cfg = defaultConfig();
    cfg.beerName = "Peregrine";
    cfg.abv = "6.5";
    cfg.nameStyle.fill = "#123456";
    cfg.nameStyle.stroke = "#abcdef";
    cfg.nameStyle.strokeLayer = "metallic";
    cfg.nameStyle.strokeWidth = 25;
    cfg.nameStyle.letterSpacing = 1.25;
    cfg.styleLine.text = "Hazy IPA";
    cfg.styleLine.bold = true;
    cfg.volume.text = "16 FL OZ";
    cfg.storeCold.bold = false;
    const layers = migrated(cfg);
    expect(layers.find((l) => l.id === "name")).toMatchObject({
      kind: "text", lines: [{ text: "Peregrine", fill: "#123456" }],
      style: { fill: "#123456", stroke: "#abcdef", strokeLayer: "metallic", strokeWidth: 25, letterSpacing: 1.25 },
    });
    expect(layers.find((l) => l.id === "styleLine")).toMatchObject({
      lines: [{ text: "Hazy IPA", bold: true, fill: "#F3CD80" }],
    });
    expect(layers.find((l) => l.id === "abv")).toMatchObject({ lines: [{ text: "6.5" }] });
    expect(layers.find((l) => l.id === "volume")).toMatchObject({ lines: [{ text: "16 FL OZ" }] });
    const cold = layers.find((l): l is TextLayer => l.id === "storeCold" && l.kind === "text")!;
    expect(cold.lines.map((line) => line.bold ?? false)).toEqual([false]);
  });

  it("keeps two custom text layers' styles independent and preserves their typography", () => {
    const cfg = defaultConfig();
    const position = { anchor: "left", vAnchor: "top", offsetX: 0, offsetY: 0 } as const;
    cfg.customLayers = [{
      id: "custom-a", name: "Tagline", type: "text", size: 12, position,
      line: { text: "hello", fill: "#abcdef", layer: "metallic", bold: true, letterSpacing: 1 },
    }, {
      id: "custom-b", name: "Footer", type: "text", size: 10, position,
      line: { text: "world", fill: "none", layer: "white" },
    }];
    const layers = migrated(cfg);
    expect(layers.find((l) => l.id === "custom-a")).toMatchObject({
      name: "Tagline", kind: "text", lines: [{ text: "hello", bold: true }],
      style: { fill: "#abcdef", layer: "metallic", letterSpacing: 1 },
    });
    expect(layers.find((l) => l.id === "custom-b")).toMatchObject({
      name: "Footer", kind: "text", lines: [{ text: "world" }], style: { fill: "none", layer: "white" },
    });
    expect((layers.find((l) => l.id === "custom-b") as TextLayer).lines[0].bold).toBeUndefined();
  });
});
