import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TextLayer } from "../src/model/layers";
import { createTypographyMeasure, firstBaseline } from "../src/typography";
import { planLayers, planTextLayout } from "../src/planLayers";
import type { MeasureFace, PlacedText } from "../src/plan";

const style = { fill: "#000000", layer: "white" } as const;
const text = (extra: Partial<TextLayer> = {}): TextLayer => ({
  id: "text", name: "Text", kind: "text", enabled: true, x: 20, y: 40, anchor: "left",
  size: 10, align: "left", style, lines: [{ ...style, text: "Hops" }], ...extra,
});
const m: MeasureFace = (value, size, face) => [...value].length * size * (face === "regular" ? 0.5 : 0.6);
const bytes = Object.fromEntries((["regular", "semibold", "bold"] as const).map((face) => [face,
  new Uint8Array(readFileSync(new URL(`../src/assets/fonts/Poppins-${face === "semibold" ? "SemiBold" : face === "bold" ? "Bold" : "Regular"}.ttf`, import.meta.url))),
])) as Record<"regular" | "semibold" | "bold", Uint8Array>;
const measure = createTypographyMeasure(bytes);

describe("text fit diagnostics", () => {
  it.each([0, 90] as const)("reports an unbreakable styled word including uppercase, suffix and tracking at rotation %s", rotation => {
    const layer = text({ rotation, width: 20, suffix: "!", style: { ...style, uppercase: true, letterSpacing: 1 },
      headerScale: 2, lines: [{ ...style, text: "**straße**", header: true }] });
    const layout = planTextLayout(layer, m);
    expect(layout.lineCount).toBe(1);
    expect(layout.runs[0].text).toBe("STRASSE");
    // Eight characters at 12pt, plus seven 1pt gaps.
    expect(layout.widestLine).toBe(103);
    expect(layout.overflow).toBe(83);
    const fitted = planTextLayout({ ...layer, width: layout.widestLine }, m);
    expect(fitted.overflow).toBe(0);
    expect(fitted.runs.map(run => run.text).join("")).toBe("STRASSE!");
  });

  it("counts wrapped and intentionally empty lines without treating ordinary wrapping as overflow", () => {
    const layout = planTextLayout(text({ width: 25,
      lines: [{ ...style, text: "aa bb cc" }, { ...style, text: "" }, { ...style, text: "dd" }] }), m);
    expect(layout.lineCount).toBe(4);
    expect(layout.overflow).toBe(0);
    expect(layout.baselineStep).toBe(12);
    expect(layout.runs.filter(run => run.text).map(run => run.y)).toEqual([10.5, 22.5, 46.5]);
  });

  it("measures the displayed placeholder instead of empty content", () => {
    const layout = planTextLayout(text({ width: 10, placeholder: "Name", suffix: "!", lines: [{ ...style, text: "" }] }), m);
    expect(layout.widestLine).toBe(25);
    expect(layout.overflow).toBe(15);
  });
});

describe("baseline coordinates", () => {
  it.each([
    { vAnchor: "top" as const }, { vAnchor: "bottom" as const },
    { rotation: 90 as const, anchor: "left" as const },
    { rotation: 90 as const, anchor: "center" as const },
    { rotation: 90 as const, anchor: "right" as const },
  ])("matches the planned first baseline and moves it without changing typography: %j", placement => {
    const layer = text({ ...placement, headerScale: 2, lines: [{ ...style, text: "HOPS", header: true }, { ...style, text: "Citra" }] });
    const layout = planTextLayout(layer, m);
    const baseline = firstBaseline(layer, layout)!;
    const [run] = planLayers([layer], m, {}) as PlacedText[];
    expect(baseline.value).toBeCloseTo(run[baseline.axis]);
    const edited = { ...layer, [baseline.axis]: 100 - baseline.offset };
    const moved = planLayers([edited], m, {}) as PlacedText[];
    expect(moved[0][baseline.axis]).toBeCloseTo(100);
    expect(moved.map(value => [value.text, value.size, value.tracking])).toEqual(
      [["HOPS", 20, 0], ["Citra", 10, 0]]);
  });

  it("uses the attached guide's edge, not the stale layer anchor", () => {
    const layer = text({ guideY: { line: "top", edge: "bottom" }, vAnchor: "top", y: 5 });
    const layout = planTextLayout(layer, m);
    const baseline = firstBaseline(layer, layout)!;
    expect(baseline.guide).toBe(true);
    expect(baseline.value).toBeCloseTo(5 + layout.firstBaseline - layout.h);
  });

  it("does not offer an absolute baseline for either binding spelling or empty text", () => {
    const layer = text();
    const layout = planTextLayout(layer, m);
    expect(firstBaseline({ ...layer, binding: { to: "title", side: "bottom", gap: 3 } }, layout)).toBeNull();
    expect(firstBaseline({ ...layer, y: { below: "title", gap: 3 } }, layout)).toBeNull();
    expect(firstBaseline({ ...layer, lines: [] }, planTextLayout({ ...layer, lines: [] }, m))).toBeNull();
  });
});

describe("actual embedded font diagnostics", () => {
  it("warns only about substituted faces the printed text actually uses", () => {
    const regularOnly = createTypographyMeasure({ regular: bytes.regular, semibold: bytes.regular, bold: bytes.regular });
    expect(regularOnly(text()).substitutions).toEqual([]);
    expect(regularOnly(text({ lines: [{ ...style, text: "Plain **heavy**" }] })).substitutions).toEqual([
      { requested: 600, actual: 400, name: "Poppins-Regular" },
    ]);
    expect(measure(text({ faces: { base: "bold", bold: "bold" } })).substitutions).toEqual([]);
  });

  it.each([0, 90] as const)("detects scaled-heading outline overlap and suggests sufficient leading at rotation %s", rotation => {
    const layer = text({ rotation, leading: 0.5, headerScale: 2,
      lines: [{ ...style, text: "gyp" }, { ...style, text: "ÉH", header: true }] });
    const layout = measure(layer);
    expect(layout.minimumLeading).toBeGreaterThan(0.5);
    const leading = Math.ceil(layout.minimumLeading * 100) / 100;
    expect(measure({ ...layer, leading }).minimumLeading).toBe(0);
    expect(measure(text({ rotation, lines: [{ ...style, text: "HOPS" }, { ...style, text: "Citra" }] })).minimumLeading).toBe(0);
  });

  it("does not call intentionally joining background keylines a foreground text collision", () => {
    const layer = text({ leading: 1.2, lines: [{ ...style, text: "gyp" }, { ...style, text: "ÉH" }] });
    const outlined: TextLayer = { ...layer, style: { ...style, stroke: "#ffffff", strokeWidth: 50 } };
    expect(measure(layer).minimumLeading).toBe(0);
    expect(measure(outlined).minimumLeading).toBe(0);
  });

  it("respects blank-line separation rather than recommending too much leading", () => {
    const crowded = text({ leading: 0.7, lines: [{ ...style, text: "gyp" }, { ...style, text: "ÉH" }] });
    expect(measure(crowded).minimumLeading).toBeGreaterThan(0.7);
    expect(measure({ ...crowded, lines: [crowded.lines[0], { ...style, text: "" }, crowded.lines[1]] }).minimumLeading).toBe(0);
  });
});
