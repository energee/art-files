// textheight.test.ts — printed heights against the bundled font's outline units.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { charactersPerInch, createHeightMeasure, createMissingGlyphCheck, sizeForMinimum } from "../src/textheight";
import { OUTPUT_DPI, setOutputDpi } from "../src/layout";
import type { TextLayer } from "../src/model/layers";
import { readImportedFont } from "../src/fontImport";

const bytes = (face: string) => readFileSync(new URL(`../src/assets/fonts/Poppins-${face}.ttf`, import.meta.url));
const measure = createHeightMeasure({ regular: bytes("Regular"), semibold: bytes("SemiBold"), bold: bytes("Bold") });
const style = { fill: "#000000", layer: "white" } as const;
const text = (value: string, patch: Partial<TextLayer> = {}): TextLayer => ({
  id: "text", name: "Text", kind: "text", enabled: true, x: 0, y: 0,
  anchor: "left", align: "left", size: 10, style,
  lines: [{ text: value, ...style }], ...patch,
});

it("measures the smallest and tallest letters/numerals using real outlines, not the em box", () => {
  // Poppins Regular: 1000 units/em; x is 548 units high, 1 is 723.
  const result = measure(text("Hx1. ,"))!;
  expect(result.min).toBeCloseTo(548 / 1000 * 10 * 25.4 / 72, 10);
  expect(result.max).toBeCloseTo(723 / 1000 * 10 * 25.4 / 72, 10);
  expect(measure(text("  . , !"))).toBeNull();
  expect(measure(text("Hx1", { rotation: 90, leading: 4, width: 500, style: { ...style, stroke: "#FFFFFF", strokeWidth: 60 } }))).toMatchObject({ min: result.min, max: result.max });
  const enlarged = measure(text("Hx1", { size: 20 }))!;
  expect(enlarged.min).toBeCloseTo(result.min * 2);
  expect(enlarged.max).toBeCloseTo(result.max * 2);
});

it("follows export transformations, placeholders, suffixes and heading scales", () => {
  expect(measure(text("", { placeholder: "Hx1" }))).toEqual(measure(text("Hx1")));
  expect(measure(text("x", { uppercase: true }))).toEqual(measure(text("X")));
  expect(measure(text("H", { suffix: "x1" }))).toEqual(measure(text("Hx1")));
  expect(measure(text("**Hx1**"))).toEqual(measure(text("Hx1", { faces: { base: "semibold", bold: "semibold" } })));
  const header = measure(text("", { lines: [{ text: "H", ...style, header: true }], headerScale: 2 }))!;
  expect(header).toEqual(measure(text("H", { size: 20, faces: { base: "semibold", bold: "semibold" } })));
});

it("sets a requested minimum without undershooting, preserves point bounds and rejects invalid input", () => {
  const layer = text("Hx1");
  const size = sizeForMinimum(layer.size, measure(layer)!.min, 2);
  expect(measure({ ...layer, size })!.min).toBeGreaterThanOrEqual(2);
  expect(measure({ ...layer, size: size - 0.01 })!.min).toBeLessThan(2);
  expect(sizeForMinimum(10, 1, 100)).toBe(300);
  expect(sizeForMinimum(10, 1, 0.001)).toBe(1);
  expect(() => sizeForMinimum(10, 0, 2)).toThrow();
});


it("keeps physical character heights unchanged across output resolutions", () => {
  const previous = OUTPUT_DPI;
  try {
    setOutputDpi(300);
    const at300 = measure(text("Hx1"));
    setOutputDpi(1200);
    expect(measure(text("Hx1"))).toEqual(at300);
  } finally { setOutputDpi(previous); }
});


it("computes the densest line from placed widths, including justified gaps and rotated runs", () => {
  const run = { kind: "text", id: "t", text: "AB C!", x: 0, y: 10, w: 36, size: 10,
    face: "regular", tracking: 0, fill: "#000000", layer: "white", stroke: null, rotated: false } as const;
  expect(charactersPerInch([run])).toBe(8); // 4 printed characters / half inch
  expect(charactersPerInch([{ ...run, rotated: true, x: 10, y: 0 }])).toBe(8);
  expect(charactersPerInch([{ ...run, text: "AB", w: 12 },
    { ...run, text: "CD", x: 60, w: 12 }])).toBe(4); // one justified inch
  expect(charactersPerInch([run, { ...run, y: 30, w: 18 }])).toBe(16);
  expect(charactersPerInch([])).toBe(0);
  expect(() => charactersPerInch([{ ...run, w: 0 }])).toThrow(/width/);
  const layer = text("Hello world");
  expect(measure({ ...layer, size: 20 })!.cpi).toBeCloseTo(measure(layer)!.cpi / 2);
});

it("lists the characters a layer's font has no glyph for, once each, ignoring spaces and variation selectors", () => {
  const missing = createMissingGlyphCheck({ regular: bytes("Regular"), semibold: bytes("SemiBold"), bold: bytes("Bold") });
  expect(missing(text("Ale™ ½ é ©️"))).toEqual([]);
  expect(missing(text("Ale → 🍺 → 啤"))).toEqual([0x2192, 0x1f37a, 0x5564]);
  // Placeholder text prints when the layer is empty, so it is checked too.
  expect(missing(text("", { placeholder: "→" }))).toEqual([0x2192]);
  // Each run is checked in the face it prints in (bold runs default to
  // semibold). The bundled faces share one character set, so pin it with a
  // pack whose semibold face (Barlow) lacks "₹".
  const barlow = readFileSync(new URL("../src/assets/fonts/BarlowCondensed-SemiBold.ttf", import.meta.url));
  const mixed = createMissingGlyphCheck({ regular: bytes("Regular"), semibold: barlow, bold: bytes("Bold") });
  expect(mixed(text("₹"))).toEqual([]);
  expect(mixed(text("**₹**"))).toEqual([0x20b9]);
});

/** #775: fontkit caches one Glyph per id, and a composite (é) creates its base
 *  letter with no codePoints, so the base letter stopped counting as a letter. */
it.each(["Poppins", "BarlowCondensed"])("measures plain letters the same after an accented letter was measured (%s)", (family) => {
  const face = (name: string) => readFileSync(new URL(`../src/assets/fonts/${family}-${name}.ttf`, import.meta.url));
  const pack = { regular: face("Regular"), semibold: face("SemiBold"), bold: face("Bold") };
  const session = createHeightMeasure(pack);
  session(text("Olé"));
  expect(session(text("Ale"))).toEqual(createHeightMeasure(pack)(text("Ale")));
  expect(session(text("e"))).not.toBeNull();
});

describe("imported families", () => {
  const svnBold = () => ({
    name: "SVN-Poppins-Bold.ttf",
    bytes: new Uint8Array(readFileSync(new URL("./fixtures/fonts/SVN-Poppins-Bold.ttf", import.meta.url))),
  });

  it("checks glyphs in a registered imported family: RỒNG prints in SVN-Poppins, not in bundled Poppins", async () => {
    vi.resetModules();
    const fonts = await import("../src/fonts");
    const { loadTextChecks } = await import("../src/textheight");
    const { id, font } = await readImportedFont([svnBold()]);
    await fonts.registerImportedFont(id, font);
    const checks = await loadTextChecks(id);
    expect(checks.missingGlyphs(text("RỒNG"))).toEqual([]);
    expect(checks.measure(text("RỒNG"))).not.toBeNull();
    const poppins = createMissingGlyphCheck({ regular: bytes("Regular"), semibold: bytes("SemiBold"), bold: bytes("Bold") });
    expect(poppins(text("RỒNG"))).toEqual([0x1ED2]);
  });

  it("does not cache a rejected load for an imported id registered later", async () => {
    vi.resetModules();
    const fonts = await import("../src/fonts");
    const { loadTextChecks } = await import("../src/textheight");
    const { id, font } = await readImportedFont([svnBold()]);
    await expect(loadTextChecks(id)).rejects.toThrow("An imported font this label uses is not loaded.");
    await fonts.registerImportedFont(id, font);
    const checks = await loadTextChecks(id);
    expect(checks.missingGlyphs(text("RỒNG"))).toEqual([]);
    expect(checks.missingGlyphs(text("啤"))).toEqual([0x5564]);
  });
});
