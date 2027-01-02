// Legacy custom layers must survive the production v1 converter, resolver and
// planner, not a retired test-only planner. See the master-as-layers Migration
// spec and the guide's Files → Older configs / Inspector → Geometry contracts.
import { describe, expect, it } from "vitest";
import type { CustomBarcodeLayer, CustomImageLayer, CustomQrLayer, LabelConfig } from "@/types";
import { defaultConfig } from "@/defaults";
import { convertConfigV1 } from "@/model/convert";
import { packLabel, unpackLabel } from "@/model/files";
import { resolveLayers } from "@/model/resolveLayers";
import { planLayers } from "@/planLayers";
import type { PlanAssets, PlacedBarcode } from "@/plan";
import { minModuleWarning } from "@/model/fields";
import { lolevMaster } from "./fixtures/lolevMaster";

const measure = (text: string, size: number) => text.length * size;
const position = { anchor: "left", vAnchor: "top", offsetX: 0, offsetY: 0 } as const;
const style = { fill: "#000000", layer: "white" } as const;
function converted(cfg: LabelConfig) {
  const master = lolevMaster();
  const { label } = convertConfigV1(cfg, false, master);
  return { label, ...resolveLayers(master, label.enabledVariants, label.values, label.overrides) };
}
const plan = (cfg: LabelConfig, assets: PlanAssets = {}) => planLayers(converted(cfg).layers, measure, assets);
const barcodeItem = (cfg: LabelConfig) => plan(cfg).find((p): p is PlacedBarcode => p.kind === "barcode" && p.id === "custom-bc1")!;

it("saves a converted custom text layer as a whole layer, preserving text, style and lock", () => {
  const cfg = defaultConfig();
  cfg.customLayers = [{
    id: "custom-a", name: "Extra line", type: "text", position, size: 12, locked: true,
    line: { text: "Hello", ...style, bold: true, letterSpacing: 1 },
  }];
  const { label } = converted(cfg);
  const reopened = unpackLabel(packLabel(label, {})).label!;
  const resolved = resolveLayers(lolevMaster(), reopened.enabledVariants, reopened.values, reopened.overrides);
  expect(resolved.errors).toEqual({});
  expect(resolved.layers.find((l) => l.id === "custom-a")).toMatchObject({
    kind: "text", name: "Extra line", enabled: true, locked: true, size: 12,
    lines: [{ text: "Hello", ...style, bold: true }], style: { ...style, letterSpacing: 1 },
  });
  const runs = planLayers(resolved.layers, measure, {}).filter((p) => p.id === "custom-a");
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ kind: "text", text: "Hello", tracking: 1, fill: "#000000", layer: "white" });
});

describe("custom image migration", () => {
  const image: CustomImageLayer = {
    id: "custom-i", name: "Custom Image", type: "image", asset: "art", w: 80, aspect: 4,
    position, style,
  };
  it("preserves the stored aspect without loaded artwork", () => {
    const cfg = defaultConfig();
    cfg.customLayers = [image];
    expect(converted(cfg).layers.find((l) => l.id === image.id)).toMatchObject({ kind: "image", asset: "art", w: 80, h: 20 });
    expect(plan(cfg, { custom: { art: { aspect: 4 } } }).find((p) => p.id === image.id))
      .toMatchObject({ kind: "image", asset: "art", w: 80, h: 20 });
  });
  it("fits SVG ink to the requested width and never also emits a raster rectangle", () => {
    const cfg = defaultConfig();
    cfg.customLayers = [{ ...image, w: 40, style: { fill: "#112233", layer: "metallic" } }];
    const svg = '<svg viewBox="0 0 10 10"><path d="M0 0 L10 0 L10 10 Z"/></svg>';
    const items = plan(cfg, { custom: { art: { aspect: 1, art: { kind: "svg", svg } } } }).filter((p) => p.id === image.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "paths", fill: "#112233", layer: "metallic" });
    if (items[0].kind !== "paths") throw new Error("expected SVG paths");
    expect(items[0].paths).not.toEqual([]);
  });
});

describe("custom QR migration", () => {
  const qr: CustomQrLayer = {
    id: "custom-qr", name: "Custom QR", type: "qr", value: "https://lolev.beer/beer/test",
    size: 40, qrStyle: "square", position, style,
  };
  it.each(["L", "M", "Q", "H"] as const)("preserves an explicit %s error correction level", (ecLevel) => {
    const cfg = defaultConfig();
    cfg.customLayers = [{ ...qr, ecLevel }];
    expect(converted(cfg).layers.find((l) => l.id === qr.id)).toMatchObject({ kind: "qr", ecLevel, value: qr.value, size: 40 });
    const migrated = plan(cfg).filter((p) => p.id === qr.id);
    const direct = planLayers([{ id: qr.id, name: qr.name, kind: "qr", enabled: true,
      x: 28.68, y: 28.68, anchor: "left", value: qr.value, size: 40, qrStyle: "square", ecLevel, style }], measure, {});
    expect(migrated).toEqual(direct);
  });
  it("preserves the historical M default when an old QR omitted its error correction level", () => {
    // src/types.ts's CustomQrLayer contract and the 0.1.32 release specify M.
    // A new v3 QR defaults to L, but migration must not change old artwork.
    const cfg = defaultConfig();
    cfg.customLayers = [qr];
    const implicit = plan(cfg).filter((p) => p.id === qr.id);
    cfg.customLayers = [{ ...qr, ecLevel: "M" }];
    expect(implicit).toEqual(plan(cfg).filter((p) => p.id === qr.id));
    cfg.customLayers = [{ ...qr, ecLevel: "L" }];
    expect(implicit).not.toEqual(plan(cfg).filter((p) => p.id === qr.id));
  });
  it("keeps both the stroke underlay and fill with their independent inks", () => {
    const cfg = defaultConfig();
    cfg.customLayers = [{ ...qr, ecLevel: "M", style: { ...style, stroke: "#ffffff", strokeWidth: 20 } }];
    const items = plan(cfg).filter((p) => p.id === qr.id);
    expect(items).toHaveLength(2);
    expect(items.map((p) => p.kind === "paths" && p.fill)).toEqual(["#ffffff", "#000000"]);
  });
});

describe("custom barcode migration", () => {
  const base: CustomBarcodeLayer = {
    id: "custom-bc1", name: "Custom Barcode", type: "barcode", symbology: "code-128", value: "LOLEV-123",
    h: 30, moduleW: 1, position, style,
  };
  const config = (patch: Partial<CustomBarcodeLayer> = {}) => {
    const cfg = defaultConfig();
    cfg.customLayers = [{ ...base, ...patch }];
    return cfg;
  };
  it("prints the payload as upright digits by default, and suppresses only digits when requested", () => {
    const withDigits = barcodeItem(config());
    const without = barcodeItem(config({ showDigits: false }));
    expect(withDigits.rotated).toBe(false);
    expect(withDigits.digits.map((d) => d.text)).toEqual(["LOLEV-123"]);
    expect(without.digits).toEqual([]);
    expect(without.geo.bars).toEqual(withDigits.geo.bars);
  });
  it("reports invalid data instead of emitting an apparently valid symbol", () => {
    const cfg = config({ symbology: "upc-a", value: "not-a-upc" });
    expect(converted(cfg).errors[base.id]).toBeTruthy();
    expect(plan(cfg).some((p) => p.id === base.id)).toBe(false);
  });
  it("does not double-scale an EAN edge digit's measured offset", () => {
    for (const moduleW of [1, 2]) {
      const item = barcodeItem(config({ symbology: "ean-13", value: "4006381333931", moduleW }));
      expect(item.digits[0].text).toBe("4");
      // 28.68pt left guide + half a 20pt glyph, independent of module width.
      expect(item.digits[0].x).toBeCloseTo(38.68, 10);
    }
  });
  it("reserves space for each digit group only while digits are shown", () => {
    const withDigits = barcodeItem(config());
    const without = barcodeItem(config({ showDigits: false }));
    expect(withDigits.footprint).toHaveLength(withDigits.geo.bars.length + 1);
    expect(without.footprint).toHaveLength(without.geo.bars.length);
    const d = withDigits.digits[0];
    const pill = withDigits.footprint[withDigits.geo.bars.length];
    expect(pill.x).toBeLessThanOrEqual(d.x - d.w / 2);
    expect(pill.x + pill.w).toBeGreaterThanOrEqual(d.x + d.w / 2);
    expect(pill.yTop).toBeLessThan(d.y);
    expect(pill.yTop + pill.h).toBeGreaterThan(d.y);
  });
});

it("keeps custom-layer order as paint order through conversion and resolution", () => {
  const cfg = defaultConfig();
  cfg.customLayers = ["a", "b"].map((id) => ({
    id: `custom-${id}`, name: id, type: "text", size: 10, position, line: { text: id, ...style },
  }));
  const ids = () => plan(cfg).filter((p) => p.id.startsWith("custom-")).map((p) => p.id);
  expect(ids()).toEqual(["custom-a", "custom-b"]);
  cfg.customLayers.reverse();
  expect(ids()).toEqual(["custom-b", "custom-a"]);
});

it("warns about a physically narrow module without rejecting an ordinary one", () => {
  expect(minModuleWarning("code-128", 0.5)).toMatch(/module/i);
  expect(minModuleWarning("code-128", 1)).toBeNull();
});
