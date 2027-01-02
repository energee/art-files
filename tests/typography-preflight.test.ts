import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { typographyPreflight } from "../src/typographyPreflight";
import { preflightRepair } from "../src/preflightRepair";
import { pdfMeasureFace } from "../src/pdf/build";
import { planTextLayout } from "../src/planLayers";
import type { TextLayer } from "../src/model/layers";
import type { FontFamilyId } from "../src/fontCatalog";
import type { Face } from "../src/plan";
import { starterMaster } from "../src/model/starterLayers";

const style = { fill: "#000000", layer: "white" } as const;
const text = (extra: Partial<TextLayer> = {}): TextLayer => ({
  id: "copy", name: "Copy", kind: "text", enabled: true, anchor: "left", x: 30, y: 30,
  size: 10, align: "left", style, lines: [{ ...style, text: "Hops" }], ...extra,
});
const bytes = Object.fromEntries((["regular", "semibold", "bold"] as const).map(face => [face,
  new Uint8Array(readFileSync(new URL(`../src/assets/fonts/Poppins-${face === "semibold" ? "SemiBold" : face === "bold" ? "Bold" : "Regular"}.ttf`, import.meta.url))),
])) as Record<Face, Uint8Array>;
const fonts = new Map<FontFamilyId, Record<Face, Uint8Array>>([["poppins", bytes]]);
const check = (layer: TextLayer, packs = fonts) => typographyPreflight([layer], "poppins", packs);

describe("printed typography preflight", () => {
  it("accepts the shipped Starter's deliberately joining keylines and output-only empty fields", () => {
    expect(typographyPreflight(starterMaster().layers, "poppins", fonts)).toEqual([]);
  });

  it.each([0, 90] as const)("uses output widths, rich faces, headers, uppercase, suffix and tracking at rotation %s", async rotation => {
    const layer = text({ rotation, width: 12, suffix: "!", headerScale: 2,
      faces: { base: "semibold", bold: "bold" },
      style: { ...style, uppercase: true, letterSpacing: 1.5 }, lines: [{ ...style, text: "**straße**", header: true }] });
    const before = structuredClone(layer);
    const issue = check(layer).find(issue => issue.code === "text-wrap-overflow")!;
    expect(issue.code).toBe("text-wrap-overflow");
    if (issue.code !== "text-wrap-overflow") throw new Error("Missing overflow");
    const measure = await pdfMeasureFace({ poppins: bytes }, "poppins");
    expect(issue.requiredPt).toBeCloseTo(planTextLayout(layer, measure).widestLine, 7);
    const patch = preflightRepair(issue, layer)!;
    expect(check({ ...layer, ...patch } as TextLayer).some(value => value.code === "text-wrap-overflow")).toBe(false);
    expect(layer).toEqual(before);
  });

  it.each([0, 90] as const)("repairs actual scaled-line foreground outline collisions at rotation %s", rotation => {
    const layer = text({ rotation, leading: 0.5, headerScale: 2, style: { ...style, stroke: "#ffffff", strokeWidth: 12 },
      lines: [{ ...style, text: "gyp" }, { ...style, text: "ÉH", header: true }] });
    const issue = check(layer).find(issue => issue.code === "text-line-overlap")!;
    expect(issue).toMatchObject({ leading: 0.5, severity: "advisory" });
    const patch = preflightRepair(issue, layer)!;
    expect(check({ ...layer, ...patch } as TextLayer).some(value => value.code === "text-line-overlap")).toBe(false);
  });

  it("ignores disabled and unprinted fields but blocks incomplete embedded face packs without replacement fonts", () => {
    expect(check(text({ enabled: false, width: 1 }))).toEqual([]);
    expect(check(text({ width: 1, size: 3, placeholder: "**Long placeholder**", suffix: "suffix",
      fontFamily: "imported:missing", lines: [{ ...style, text: "" }] }), new Map())).toEqual([]);
    expect(check(text({ lines: [] }), new Map())).toEqual([]);
    const regularOnly = new Map<FontFamilyId, Record<Face, Uint8Array>>([["poppins", { regular: bytes.regular } as Record<Face, Uint8Array>]]);
    expect(check(text(), regularOnly)).toMatchObject([
      { code: "missing-font-face", face: "semibold", layerIds: ["copy"], severity: "error" },
      { code: "missing-font-face", face: "bold", layerIds: ["copy"], severity: "error" },
    ]);
    expect(check(text({ lines: [{ ...style, text: "**Bold**" }] }), regularOnly)).toMatchObject([
      { code: "missing-font-face", face: "semibold", layerIds: ["copy"], severity: "error" },
      { code: "missing-font-face", face: "bold", layerIds: ["copy"], severity: "error" },
    ]);
  });

  it("resolves each layer family and reports only substitutions actually printed, without guessing a replacement", () => {
    const family = "imported:regular-only";
    const packs = new Map(fonts);
    packs.set(family, { regular: bytes.regular, semibold: bytes.regular, bold: bytes.regular });
    const layer = text({ fontFamily: family, lines: [{ ...style, text: "Plain **heavy**" }] });
    const issues = check(layer, packs);
    expect(issues).toEqual([{ code: "font-weight-substitution", severity: "advisory", layerIds: ["copy"],
      family, requested: 600, actual: 400, name: "Poppins-Regular" }]);
    expect(preflightRepair(issues[0], layer)).toBeNull();
    expect(check(text({ fontFamily: family }), packs)).toEqual([]);
  });

  it("proposes six-point minimum scaling for the smallest printed heading without mutating content", () => {
    const layer = text({ size: 5, headerScale: 0.5 });
    const patch = preflightRepair({ code: "small-text", severity: "advisory", layerIds: [layer.id], sizePt: 2.5, minimumPt: 6 }, layer);
    expect(patch).toEqual({ size: 12 });
    expect(layer.size).toBe(5);
  });
});
