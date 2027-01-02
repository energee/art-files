import { describe, expect, it } from "vitest";
import { printPreflight, type PrintPreflightIssue } from "../src/printPreflight";
import { planLayers } from "../src/planLayers";
import type { PlanAssets, MeasureFace } from "../src/plan";
import type { BarcodeLayer, ImageLayer, Layer, TextLayer } from "../src/model/layers";
import { SHIPPED_BLEED_IN, TRIM, withGeometry } from "../src/layout";

const style = { fill: "#000000", layer: "white" } as const;
const measure: MeasureFace = (text, size) => text.length * size * 0.5;
const base = { enabled: true, anchor: "left" as const, x: 40, y: 40, name: "Layer", style };
const image: ImageLayer = { ...base, id: "art", kind: "image", asset: "source", w: 72 };
const text: TextLayer = { ...base, id: "copy", kind: "text", lines: [{ text: "Hello", ...style }], size: 8, align: "left" };
const barcode: BarcodeLayer = { ...base, id: "code", kind: "barcode", symbology: "upc-a", value: "036000291452", h: 15, moduleW: 0.8 };
const assets: PlanAssets = { custom: { source: { aspect: 2, art: { kind: "raster", w: 600, h: 300 } } } };

function check(layers: Layer[], suppliedAssets = assets, bleedIn = SHIPPED_BLEED_IN): PrintPreflightIssue[] {
  const items = withGeometry({ bleedIn, dpi: 600 }, () => planLayers(layers, measure, suppliedAssets, { output: true }));
  return printPreflight({ layers, items, assets: suppliedAssets, bleedIn });
}

function code<C extends PrintPreflightIssue["code"]>(issues: PrintPreflightIssue[], value: C) {
  return issues.filter((issue): issue is Extract<PrintPreflightIssue, { code: C }> => issue.code === value);
}

describe("print preflight", () => {
  it("accepts clean text, contained high-resolution art and normal barcode groups", () => {
    expect(check([image, text, { ...barcode, x: 200 }])).toEqual([]);
  });

  it.each([0, 90] as const)("warns about exposed barcode quiet zones over art at rotation %s", rotation => {
    const symbol: BarcodeLayer = { ...barcode, rotation, style: { ...style, stroke: "#ffffff", strokeWidth: 2 } };
    // The first 4 pt of the scan axis contain no bar, only quiet zone.
    const patch = { ...image, w: 4, h: 4 };
    const warnings = (layers: Layer[]) => code(check(layers, assets, 0.125), "code-quiet-zone");
    expect(warnings([patch, symbol])).toMatchObject([{ code: "code-quiet-zone", severity: "advisory", layerIds: ["code"], kind: "barcode" }]);
    expect(warnings([patch, { ...symbol, solidBackground: true }])).toEqual([]);
    expect(warnings([patch, { ...symbol, style, solidBackground: true }])).toHaveLength(1);
    expect(warnings([{ ...image, role: "mask" }, symbol])).toEqual([]);
    expect(warnings([{ ...patch, role: "printMask" }, symbol])).toEqual([]);
    expect(warnings([{ ...image, role: "background" }, { ...symbol, enabled: false }])).toEqual([]);
    expect(warnings([{ ...image, role: "background" }, symbol])).toHaveLength(1);
    expect(warnings([{ ...image, enabled: false }, symbol])).toEqual([]);
  });

  it("reports referenced missing artwork but not deliberately empty or disabled slots", () => {
    expect(check([{ ...image, asset: "missing" }])).toEqual([
      { code: "missing-artwork", severity: "error", layerIds: ["art"], assetId: "missing" },
    ]);
    expect(check([{ ...image, asset: "" }, { ...image, id: "off", enabled: false, asset: "missing" }])).toEqual([]);
  });

  it("does not call an undecoded loaded asset missing or invent its resolution", () => {
    expect(check([image], { custom: { source: { aspect: 2 } } })).toEqual([]);
  });

  it("checks exported sizes of rich text and reports the smallest once per layer", () => {
    const issues = code(check([{ ...text, size: 5, headerScale: 0.5,
      lines: [{ text: "**Heading**", header: true, ...style }, { text: "Body _text_", ...style }] }]), "small-text");
    expect(issues).toEqual([{ code: "small-text", severity: "advisory", layerIds: ["copy"], sizePt: 2.5, minimumPt: 6 }]);
  });

  it("accepts six-point text, empty print fields and invisible off-page copy", () => {
    expect(check([{ ...text, size: 6 }])).toEqual([]);
    expect(check([{ ...text, size: 4, lines: [{ text: "", ...style }], placeholder: "Preview" }])).toEqual([]);
    expect(check([{ ...text, size: 4, x: -500 }])).toEqual([]);
  });

  it("checks visible rotated small text", () => {
    expect(code(check([{ ...text, size: 5, rotation: 90 }]), "small-text")[0]).toMatchObject({ layerIds: ["copy"], sizePt: 5 });
  });

  it.each([0, 90] as const)("finds overlapping human-readable groups at rotation %s", (rotation) => {
    const issues = code(check([{ ...barcode, rotation, h: 35 }]), "barcode-digit-overlap");
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]).toMatchObject({ severity: "advisory", layerIds: ["code"], strokePt: 0 });
    expect(issues[0].clearancePt).toBeLessThan(0);
    expect(issues[0].secondGroup).toBeGreaterThan(issues[0].firstGroup);
  });

  it.each([0, 90] as const)("includes both digit groups' thick strokes at rotation %s", (rotation) => {
    const plain = { ...barcode, rotation };
    expect(code(check([plain]), "barcode-digit-overlap")).toEqual([]);
    const issues = code(check([{ ...plain, style: { ...style, stroke: "#FFFFFF", strokeWidth: 30 } }]), "barcode-digit-overlap");
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0].strokePt).toBeCloseTo(3.6);
    expect(issues[0].clearancePt).toBeLessThan(0);
    expect(code(check([{ ...plain, style: { ...style, stroke: "none", strokeWidth: 30 } }]), "barcode-digit-overlap")).toEqual([]);
    expect(code(check([{ ...plain, moduleW: 3, style: { ...style, stroke: "#FFFFFF", strokeWidth: 30 } }]), "barcode-digit-overlap")).toEqual([]);
  });

  it("checks small human-readable barcode type but not hidden captions", () => {
    expect(code(check([{ ...barcode, h: 6 }]), "small-text")).toEqual([
      { code: "small-text", severity: "advisory", layerIds: ["code"], sizePt: 4, minimumPt: 6 },
    ]);
    expect(code(check([{ ...barcode, h: 6, showDigits: false }]), "small-text")).toEqual([]);
  });

  it("does not warn about hidden digits or an invalid code that exports no symbol", () => {
    expect(check([{ ...barcode, h: 60, showDigits: false }])).toEqual([]);
    expect(check([{ ...barcode, value: "invalid" }])).toEqual([]);
  });

  it("uses the fitted image rather than its empty contain envelope for PPI", () => {
    expect(code(check([{ ...image, w: 144, h: 200 }]), "low-image-resolution")).toEqual([]);
    const issues = code(check([{ ...image, w: 288, h: 200 }]), "low-image-resolution");
    expect(issues).toEqual([{ code: "low-image-resolution", severity: "advisory", layerIds: ["art"],
      assetId: "source", ppi: 150, ppiX: 150, ppiY: 150, minimumPpi: 300 }]);
  });

  it("uses full cover-fit placement for cropped panoramic backgrounds, not the visible crop", () => {
    const source: PlanAssets = { custom: { source: { aspect: 4, art: { kind: "raster", w: 3000, h: 750 } } } };
    const issues = code(check([{ ...image, role: "background" }], source), "low-image-resolution");
    // A clipped-width calculation would say ~369 PPI, incorrectly passing.
    expect(issues[0].ppi).toBeCloseTo(750 * 72 / (TRIM.h + SHIPPED_BLEED_IN * 144));
    expect(issues[0].ppi).toBeLessThan(150);
  });

  it("does not treat vector artwork as low-resolution raster art", () => {
    const vector: PlanAssets = { custom: { source: { aspect: 2, art: { kind: "svg", svg: '<svg viewBox="0 0 2 1"><path d="M0 0L2 0L2 1Z"/></svg>' } } } };
    expect(check([image], vector)).toEqual([]);
  });

  it("ignores resolution of art fully clipped outside the page", () => {
    expect(check([{ ...image, x: -1000, w: 288 }])).toEqual([]);
  });

  it("uses the repository's standard bleed rather than imposing 1/8 inch", () => {
    expect(check([])).toEqual([]);
    expect(code(check([], assets, 0), "insufficient-bleed")).toEqual([
      { code: "insufficient-bleed", severity: "advisory", layerIds: [], source: "document", availablePt: 0, requiredPt: 4.56 },
    ]);
  });

  it.each([SHIPPED_BLEED_IN, 0.125])("finds artwork stopping at trim for bleed %s", (bleedIn) => {
    const atTrim: ImageLayer = { ...image, x: 4.56, y: 4.56, w: TRIM.w, h: TRIM.h };
    const source: PlanAssets = { custom: { source: { aspect: TRIM.w / TRIM.h } } };
    const issues = code(check([atTrim], source, bleedIn), "insufficient-bleed");
    expect(issues.map((issue) => issue.edge)).toEqual(["left", "right", "top", "bottom"]);
    for (const issue of issues) {
      expect(issue).toMatchObject({ source: "artwork", layerIds: ["art"], severity: "advisory" });
      expect(issue.availablePt).toBeCloseTo(0);
      expect(issue.requiredPt).toBeCloseTo(bleedIn * 72);
    }
  });

  it("reports partial bleed and leaves interior artwork alone", () => {
    const issues = code(check([{ ...image, x: 2.56 }]), "insufficient-bleed");
    expect(issues).toMatchObject([{ code: "insufficient-bleed", severity: "advisory", layerIds: ["art"],
      source: "artwork", edge: "left", requiredPt: 4.56 }]);
    expect(issues[0].availablePt).toBeCloseTo(2);
    expect(code(check([image]), "insufficient-bleed")).toEqual([]);
  });

  it("accepts cover-fit page artwork and reuses an explicit bleed snapshot without global state", () => {
    const layers: Layer[] = [{ ...image, role: "background" }];
    const items = withGeometry({ bleedIn: 0.125, dpi: 600 }, () => planLayers(layers, measure, assets, { output: true }));
    const result = withGeometry({ bleedIn: 0, dpi: 72 }, () => printPreflight({ layers, items, assets, bleedIn: 0.125 }));
    expect(code(result, "insufficient-bleed")).toEqual([]);
  });
});
