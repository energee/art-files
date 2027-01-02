import { describe, expect, it } from "vitest";
import { codePreflight, codeRepair, describeCodeIssue, type CodePreflightIssue } from "../src/codePreflight";
import { reviewCodeDestination } from "../src/codeDestination";
import { SHIPPED_BLEED_IN, TRIM, withGeometry } from "../src/layout";
import { packLabel, packMaster, parseLabel, unpackLabel, unpackMaster } from "../src/model/files";
import type { BarcodeLayer, ImageLayer, Layer, QrLayer, TextLayer } from "../src/model/layers";
import { starterMaster } from "../src/model/starterLayers";
import { planLayers } from "../src/planLayers";
import { qrShapes } from "../src/qr";

const style = { fill: "#000000", layer: "white" } as const;
const base = { enabled: true, anchor: "left" as const, x: 40, y: 40, name: "Code", style };
const qr: QrLayer = { ...base, id: "qr", kind: "qr", size: 50, value: "ordinary data", qrStyle: "square" };
const barcode: BarcodeLayer = { ...base, id: "barcode", kind: "barcode", symbology: "upc-a", value: "036000291452", h: 30, moduleW: 0.8 };
const image: ImageLayer = { ...base, id: "art", kind: "image", asset: "artwork", w: 200, h: 200 };
const name: TextLayer = { ...base, id: "name", kind: "text", lines: [{ text: "Blue Agate", ...style }], size: 12, align: "left", x: 250, y: 200 };
const assets = { custom: { artwork: { aspect: 1, art: { kind: "raster" as const, w: 1000, h: 1000 } } } };
const measure = (text: string, size: number) => text.length * size / 2;
function check(layers: Layer[], bleedIn = SHIPPED_BLEED_IN) {
  const items = withGeometry({ bleedIn, dpi: 600 }, () => planLayers(layers, measure, assets, { output: true }));
  return codePreflight({ layers, items, assets, bleedIn });
}
function finding<C extends CodePreflightIssue["code"]>(layers: Layer[], code: C) {
  return check(layers).find((issue): issue is Extract<CodePreflightIssue, { code: C }> => issue.code === code);
}

describe("printed code geometry", () => {
  it.each([qr, barcode])("accepts clear black code data without inventing destination warnings", layer => {
    expect(check([layer])).toEqual([]);
  });
  it.each([0, 90] as const)("detects QR art in the four-module quiet zone only at rotation %s", rotation => {
    const quiet = 4 * qr.size / qrShapes(qr.value).count;
    const art = { ...image, x: qr.x - quiet / 2, y: 45, w: 1, h: 5 };
    expect(finding([art, { ...qr, rotation }], "code-quiet-zone")).toMatchObject({ quietPt: quiet });
    expect(finding([{ ...art, x: qr.x - quiet - 2 }, qr], "code-quiet-zone")).toBeUndefined();
  });
  it.each([qr, barcode])("proposes an explicit backing that clears earlier art, not later obstructions", layer => {
    const issue = finding([image, layer], "code-quiet-zone")!;
    const patch = codeRepair(issue, layer)!;
    expect(layer.solidBackground).toBeUndefined();
    const corrected = { ...layer, ...patch } as typeof layer;
    expect(finding([image, corrected], "code-quiet-zone")).toBeUndefined();
    const covered = finding([corrected, image], "code-obstruction")!;
    expect(covered.obstructingIds).toEqual([image.id]);
    expect(codeRepair(covered, corrected)).toBeNull();
    expect(describeCodeIssue(covered)).toContain("on top");
  });
  it.each([qr, barcode])("does not mistake mask-only image art for process ink above or below a code", layer => {
    const mask: ImageLayer = { ...image, role: "printMask", maskEffect: "metallic" };
    expect(finding([mask, layer], "code-quiet-zone")).toBeUndefined();
    expect(finding([layer, mask], "code-obstruction")).toBeUndefined();
  });
  it.each([0, 90] as const)("checks the barcode scan axis after rotation %s", rotation => {
    const code = { ...barcode, rotation };
    const art = rotation === 0 ? { ...image, x: 41, y: 42, w: 2, h: 2 }
      : { ...image, x: 42, y: 41, w: 2, h: 2 };
    expect(finding([art, code], "code-quiet-zone")).toBeDefined();
  });
  it.each([qr, barcode])("includes quiet zones crossing trim and proposes translation without resizing", layer => {
    const outside = { ...layer, x: 2, y: 2 };
    const issue = finding([outside], "code-trim")!;
    const patch = codeRepair(issue, outside)!;
    expect(patch).not.toHaveProperty("size");
    expect(patch).not.toHaveProperty("moduleW");
    expect(finding([{ ...outside, ...patch } as Layer], "code-trim")).toBeUndefined();
    expect(codeRepair(issue, { ...outside, guideX: "left" })).toBeNull();
    expect(codeRepair(issue, { ...outside, binding: { to: "name", side: "right", gap: 0 } })).toBeNull();
    expect(codeRepair(issue, { ...outside, locked: true })).toBeNull();
  });
  it("keeps trim findings invariant across an explicit bleed snapshot", () => {
    const layers = [{ ...qr, x: 2, y: 2 }];
    expect(check(layers, 0.125)).toEqual(check(layers, SHIPPED_BLEED_IN));
  });
  it.each([0, 90] as const)("keeps barcode captions and long guards inside trim at rotation %s", rotation => {
    const layer = { ...barcode, rotation, x: 100, y: 100 };
    const items = planLayers([layer], measure, assets, { output: true });
    const item = items.find(item => item.kind === "barcode")!;
    if (item.kind !== "barcode") throw new Error("Missing barcode");
    // Place the bar-area edge just inside trim; the caption still crosses.
    const move = rotation === 0
      ? { y: SHIPPED_BLEED_IN * 72 + TRIM.h - layer.h - 1 }
      : { x: SHIPPED_BLEED_IN * 72 + TRIM.w - layer.h - 1 };
    expect(finding([{ ...layer, ...move }], "code-trim")).toBeDefined();
  });
  it("does not offer a move for an oversized code", () => {
    const large = { ...qr, size: TRIM.w * 2 };
    const issue = finding([large], "code-trim")!;
    expect(issue.fits).toBe(false);
    expect(codeRepair(issue, large)).toBeNull();
  });
  it("sees real vector and text ink above codes, not their empty layer envelopes", () => {
    const copy: TextLayer = { ...name, id: "copy", x: 45, y: 45, size: 8 };
    const vector: ImageLayer = { ...image, id: "vector", asset: "vector-art", x: 40, y: 40, w: 5, h: 5 };
    const vectorAssets = { custom: { "vector-art": { aspect: 1, art: {
      kind: "svg" as const, svg: '<svg viewBox="0 0 10 10"><path d="M0 0h10v10H0Z"/></svg>',
    } } } };
    const layers = [qr, copy, vector];
    const items = planLayers(layers, measure, vectorAssets, { output: true });
    const issues = codePreflight({ layers, items, assets: vectorAssets, bleedIn: SHIPPED_BLEED_IN });
    expect(issues.find(issue => issue.code === "code-obstruction")).toMatchObject({ obstructingIds: ["copy", "vector"] });
  });
  it("ignores disabled and absent source layers even when the supplied display list still contains them", () => {
    const items = planLayers([image, qr, { ...image, id: "above" }], measure, assets, { output: true });
    const layers = [{ ...image, enabled: false }, qr];
    expect(codePreflight({ layers, items, assets, bleedIn: SHIPPED_BLEED_IN })).toEqual([]);
  });
  it.each(["#EEEEEE", "#FF0000", "cmyk(0,100,100,0)"] as const)("flags unreliable printed barcode ink %s", fill => {
    const layer = { ...barcode, style: { ...style, fill } };
    const issue = finding([layer], "code-contrast")!;
    expect(issue).toBeDefined();
    const repaired = { ...layer, ...codeRepair(issue, layer) } as BarcodeLayer;
    expect(finding([repaired], "code-contrast")).toBeUndefined();
  });
  it("flags inverted QR contrast, metallic backing and metallic modules", () => {
    for (const ink of [
      { ...style, fill: "#FFFFFF", stroke: "#000000" },
      { ...style, stroke: "#FFFFFF", strokeLayer: "metallic" },
      { ...style, layer: "metallic" },
    ] as const) expect(finding([{ ...qr, style: ink }], "code-contrast")).toBeDefined();
  });
  it("ignores disabled, empty and invalid codes that produce no printed geometry", () => {
    expect(check([{ ...qr, enabled: false }, { ...barcode, value: "invalid" }])).toEqual([]);
    expect(check([{ ...qr, value: "" }])).toEqual([]);
  });
});

describe("offline product destination review", () => {
  it("finds a wrong beer slug even though it is a valid encodable QR value", () => {
    const layer = { ...qr, value: "https://lolev.beer/beer/ball-python" };
    const issue = finding([name, layer], "code-destination")!;
    expect(issue).toMatchObject({ status: "suspicious" });
    expect(issue.message).toContain("blue-agate");
    expect(codeRepair(issue, layer)).toBeNull();
    expect(layer.value).toBe("https://lolev.beer/beer/ball-python");
  });
  it("marks a matching product indeterminate rather than guaranteeing the destination", () => {
    expect(reviewCodeDestination({ ...qr, value: "https://lolev.beer/beer/blue-agate" }, [name]))
      .toMatchObject({ status: "indeterminate" });
  });
  it.each(["plain text", "WIFI:T:WPA;S:beer;P:password;;", "mailto:hello@lolev.beer", "https://lolev.beer/about", "tel:123456"])("does not misclassify ordinary data %s", value => {
    expect(reviewCodeDestination({ ...qr, value }, [name])).toBeNull();
  });
  it.each([
    "https://example.com/beer/blue-agate", "https://example.org/print", "https://tap.example.net./",
    "http://localhost/beer/test", "http://127.0.0.2/", "http://tap.local/", "https://user:password@lolev.beer/", "https://[",
  ])("flags suspicious destination %s", value => {
    expect(reviewCodeDestination({ ...qr, value }, [name])).toMatchObject({ status: "suspicious" });
  });
});

describe("QR backing persistence", () => {
  it("round trips the optional backing in masters and label overrides, while old files retain no backing", () => {
    const master = { ...starterMaster(), layers: [qr] };
    expect(unpackMaster(packMaster(master, {})).master.layers[0]).not.toHaveProperty("solidBackground");
    master.layers = [{ ...qr, solidBackground: true }];
    expect(unpackMaster(packMaster(master, {})).master.layers[0]).toMatchObject({ solidBackground: true });
    const label = { formatVersion: 3 as const, masterId: master.id, enabledVariants: [], values: {}, overrides: { qr: { solidBackground: true } } };
    expect(unpackLabel(packLabel(label, {}))).toMatchObject({ label: { overrides: { qr: { solidBackground: true } } } });
    expect(() => parseLabel({ ...label, overrides: { qr: { solidBackground: "yes" } } })).toThrow(/solidBackground/);
    master.layers = [{ ...qr, solidBackground: "yes" } as unknown as QrLayer];
    expect(() => unpackMaster(packMaster(master, {}))).toThrow(/solidBackground/);
  });
});
