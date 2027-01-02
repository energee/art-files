// barcode.test.ts — drawBarcode: the black bars it emits must tile the run
// area exactly as the encoded 95-module pattern, with nothing drawn outside
// the run (regression for the double height-subtraction that smeared runs
// below their slots); and, since the barcode became a styled element, the
// art halo and the mask plate must stroke the same bars and digit glyphs
// while a config saved before that change still prints what it always did.
import { describe, expect, it } from "vitest";
import type { PDFFont, PDFPage } from "pdf-lib";
import type { LabelConfig } from "../src/types";
import { drawBarcode } from "../src/pdf/build";
import { barcodeItem } from "./legacy/plan";
import { type MeasureFace } from "../src/plan";
import { barcodeDigitsFor } from "../src/barcode";
import { encodeUpc } from "../src/upc";
import { defaultConfig, parseConfigFile } from "../src/defaults";
import { BARCODE as B, COLORS, PAGE, PX, parseFill } from "./legacy/layout";

const UPC = "850051366224";

type Color = { red?: number; green?: number; blue?: number; gray?: number };
type Rect = {
  x: number; y: number; width: number; height: number; color: Color;
  // Set on each plate's bar halos: the bar's own rect drawn with a centered
  // border of 2S, so the corners round at radius S the way Photoshop's
  // outside stroke does. Read S back as borderWidth / 2.
  borderWidth?: number;
};
type Text = { txt: string; x: number; y: number; color: Color };

function draw(cfg: LabelConfig, mode: "art" | "mask") {
  const rects: Rect[] = [];
  const texts: Text[] = [];
  const page = {
    drawRectangle: (r: Rect) => rects.push(r),
    drawText: (txt: string, o: Omit<Text, "txt">) => texts.push({ txt, ...o }),
    pushOperators: () => {}, // digit stroke pass sets text state (Tr/w/RG)
  } as unknown as PDFPage;
  const font = { widthOfTextAtSize: () => 10 } as unknown as PDFFont;
  const fonts = { regular: font, semibold: font, bold: font };
  const mf: MeasureFace = (t, size) => fonts.regular.widthOfTextAtSize(t, size);
  drawBarcode(page, fonts, barcodeItem(cfg, mf), mode);
  return { rects, texts };
}

const sameColor = (a: Color, b: { r: number; g: number; b: number }) =>
  (a.gray ?? a.red) === b.r && (a.gray ?? a.green) === b.g && (a.gray ?? a.blue) === b.b;

/** Split an art pass into its stroke-colored halo shapes and its fill ones. */
function split(cfg: LabelConfig) {
  const { rects, texts } = draw(cfg, "art");
  const ink = parseFill(cfg.barcodeFill).rgb;
  return {
    bars: rects.filter((r) => sameColor(r.color, ink)),
    halo: rects.filter((r) => !sameColor(r.color, ink)),
    digits: texts.filter((t) => sameColor(t.color, ink)),
    digitHalo: texts.filter((t) => !sameColor(t.color, ink)),
  };
}

function drawnBlackRects(): Rect[] {
  // Drop the white contrast underlays; bars are near-black.
  return draw(defaultConfig(), "art").rects.filter((r) => (r.color.gray ?? r.color.red!) < 0.5);
}

/** A config as saved before the barcode carried any style of its own. */
function preStyleConfig(): LabelConfig {
  const raw = ({ version: 1, ...defaultConfig() }) as unknown as Record<string, unknown>;
  delete raw.barcodeFill;
  delete raw.barcodeStroke;
  delete raw.barcodeLayer;
  delete raw.barcodeStrokeLayer;
  delete raw.barcodeStrokeWidth;
  return parseConfigFile(JSON.stringify(raw));
}

describe("drawBarcode geometry", () => {
  const runLen = B.h - 2 * B.padRun;
  const mod = runLen / 95;
  const bottom = B.yTop + B.h - B.padRun; // top-origin coord of module 0

  it("draws every bar inside the run area", () => {
    for (const r of drawnBlackRects()) {
      const lowerEdge = PAGE.h - r.y; // back to top-origin
      expect(lowerEdge).toBeLessThanOrEqual(bottom + 1e-6);
      expect(lowerEdge - r.height).toBeGreaterThanOrEqual(bottom - runLen - 1e-6);
    }
  });

  it("bars reconstruct the encoded 95-module pattern", () => {
    const bits = Array(95).fill("0");
    for (const r of drawnBlackRects()) {
      const lowerEdge = PAGE.h - r.y;
      const i = Math.round((bottom - lowerEdge) / mod);
      const count = Math.round(r.height / mod);
      for (let k = i; k < i + count; k++) bits[k] = "1";
    }
    expect(bits.join("")).toBe(encodeUpc(UPC).modules);
  });
});

// The reason this file cares about colors at all: the barcode's white
// footprint is what lets the code scan over the printed texture, and a
// default that quietly changed it would ship unscannable labels with nothing
// else in the app or the suite to catch it.
describe("drawBarcode back-compat", () => {
  it("migrates a config saved before the barcode was stylable to the shipped look", () => {
    const cfg = preStyleConfig();
    expect(cfg.barcodeFill).toBe("#1A1A1A");
    expect(cfg.barcodeStroke).toBe("#FFFFFF");
    expect(cfg.barcodeLayer).toBe("white");
    expect(cfg.barcodeStrokeLayer).toBe("white");
    // Unset, NOT DEFAULT_STROKE_PX — this is what keeps the measured halo.
    expect(cfg.barcodeStrokeWidth).toBeUndefined();
  });

  it("draws that config's halo at exactly the measured L.BARCODE.stroke", () => {
    const { bars, halo, digits, digitHalo } = split(preStyleConfig());
    expect(bars.length).toBeGreaterThan(0);
    expect(halo).toHaveLength(bars.length);
    expect(digits.length).toBeGreaterThan(0);
    expect(digitHalo.length).toBeGreaterThan(0);
    for (const h of halo) expect(sameColor(h.color, COLORS.white)).toBe(true);
    // Halo rects are emitted in bar order, each its bar's own rect carrying a
    // centered 2*B.stroke border — S beyond the bar on every side, with the
    // corners rounded at radius S by the page's round line join.
    halo.forEach((h, i) => {
      expect(h.x).toBeCloseTo(bars[i].x, 10);
      expect(h.y).toBeCloseTo(bars[i].y, 10);
      expect(h.width).toBeCloseTo(bars[i].width, 10);
      expect(h.height).toBeCloseTo(bars[i].height, 10);
      expect(h.borderWidth).toBeCloseTo(2 * B.stroke, 10);
    });
  });

  it("keeps that config's white ink on the same bars and digits as the art, in mask blue", () => {
    const cfg = preStyleConfig();
    const art = draw(cfg, "art");
    const mask = draw(cfg, "mask");
    expect(mask.rects.map(geom)).toEqual(art.rects.map(geom));
    expect(mask.texts.map(placed)).toEqual(art.texts.map(placed));
    for (const r of mask.rects) expect(sameColor(r.color, COLORS.maskBlue)).toBe(true);
    for (const t of mask.texts) expect(sameColor(t.color, COLORS.maskBlue)).toBe(true);
    // The halo rects lead, one per bar, each carrying the centered 2S border.
    expect(mask.rects.length).toBeGreaterThan(split(cfg).bars.length);
    for (const r of mask.rects.slice(0, split(cfg).bars.length))
      expect(r.borderWidth).toBeCloseTo(2 * B.stroke, 10);
  });
});

const geom = (r: Rect) => [r.x, r.y, r.width, r.height, r.borderWidth ?? 0];
const placed = (t: Text) => [t.txt, t.x, t.y];

describe("drawBarcode styling", () => {
  // The one invariant worth a dedicated test: the mask plate sizes the white
  // ink from the same resolved S as the art plate. If they diverged, the
  // white-ink layer would no longer match the ink extent and the labels would
  // fringe on press — invisible on screen, expensive on paper.
  const cases: [string, Partial<LabelConfig>, number][] = [
    ["the shipped default is 20px @600dpi", {}, 20 * PX],
    // Explicit undefined (not just absent) — the shipped default sets 20, so
    // exercising the unset fallback needs the key knocked back out.
    ["unset width keeps the measured halo", { barcodeStrokeWidth: undefined }, B.stroke],
    ["an explicit width is px @600dpi", { barcodeStrokeWidth: 30 }, 30 * PX],
    ["stroke off means no halo at all", { barcodeStroke: "none" }, 0],
    // A width set while the stroke is off must still resolve to 0, or the
    // mask would reserve ink for a halo the art never draws.
    ["stroke off outranks a set width", { barcodeStroke: "none", barcodeStrokeWidth: 30 }, 0],
  ];

  it.each(cases)("art and mask resolve the same stroke: %s", (_name, patch, expected) => {
    const cfg = { ...defaultConfig(), ...patch };
    const { bars, halo } = split(cfg);
    // The art halo is the bar's own rect with a centered 2S border.
    const artS = halo.length ? halo[0].borderWidth! / 2 : 0;
    // Mask rects lead with the same bar halos. A stroke of 0 leaves only the
    // fill rects, which carry no border.
    const maskRect = draw(cfg, "mask").rects[0];
    const maskS = (maskRect.borderWidth ?? 0) / 2;
    expect(artS).toBeCloseTo(expected, 10);
    expect(maskS).toBeCloseTo(expected, 10);
    expect(maskRect.height).toBeCloseTo(bars[0].height, 10);
  });

  // The mask used to stroke a bounding pill around each digit group, which
  // hung past the glyph stroke. It now draws the same text the art does.
  it.each(cases)("mask digits are the art's glyphs, not em-box pills: %s", (_name, patch) => {
    const cfg = { ...defaultConfig(), ...patch };
    const art = draw(cfg, "art");
    const mask = draw(cfg, "mask");
    expect(mask.rects.map(geom)).toEqual(art.rects.map(geom));
    expect(mask.texts.map(placed)).toEqual(art.texts.map(placed));
    expect(mask.texts.length).toBeGreaterThan(0);
  });

  it("emits no halo shapes at all when the stroke is off", () => {
    const { bars, halo, digits, digitHalo } = split({
      ...defaultConfig(), barcodeStroke: "none",
    });
    expect(halo).toHaveLength(0);
    expect(digitHalo).toHaveLength(0);
    // The artwork itself is untouched by the halo being off.
    expect(bars).toHaveLength(split(defaultConfig()).bars.length);
    expect(digits).toHaveLength(split(defaultConfig()).digits.length);
  });

  it("paints bars, digits and halo in the configured colors", () => {
    const cfg = { ...defaultConfig(), barcodeFill: "#112233" as const, barcodeStroke: "#445566" as const };
    const { bars, halo, digits, digitHalo } = split(cfg);
    expect(bars.length).toBeGreaterThan(0);
    expect(digits.map((t) => t.txt)).toEqual(["8", "50051", "36622", "4"]);
    expect(halo).toHaveLength(bars.length);
    expect(digitHalo.map((t) => t.txt)).toEqual(digits.map((t) => t.txt));
    // Channel values come directly from the authored hexadecimal colours.
    const fill = { r: 17 / 255, g: 34 / 255, b: 51 / 255 };
    const stroke = { r: 68 / 255, g: 85 / 255, b: 102 / 255 };
    for (const r of bars) expect(sameColor(r.color, fill)).toBe(true);
    for (const t of digits) expect(sameColor(t.color, fill)).toBe(true);
    for (const r of halo) expect(sameColor(r.color, stroke)).toBe(true);
    for (const t of digitHalo) expect(sameColor(t.color, stroke)).toBe(true);
  });

  it("paints a white stroke outside a metallic barcode fill", () => {
    const cfg = { ...defaultConfig(), barcodeLayer: "metallic" as const };
    const art = split(cfg);
    const mask = draw(cfg, "mask");
    // Halo bars and halo digits first (white ink), then the metallic fill
    // (knockout) over the same bars and digits.
    expect(mask.rects).toHaveLength(art.halo.length + art.bars.length);
    expect(mask.texts).toHaveLength(art.digitHalo.length + art.digits.length);
    for (const r of mask.rects.slice(0, art.halo.length))
      expect(sameColor(r.color, COLORS.maskBlue)).toBe(true);
    for (const t of mask.texts.slice(0, art.digitHalo.length))
      expect(sameColor(t.color, COLORS.maskBlue)).toBe(true);
    for (const r of mask.rects.slice(art.halo.length))
      expect(sameColor(r.color, COLORS.white)).toBe(true);
    for (const t of mask.texts.slice(art.digitHalo.length))
      expect(sameColor(t.color, COLORS.white)).toBe(true);
  });

  it("paints a metallic stroke outside a white barcode fill", () => {
    const cfg = {
      ...defaultConfig(), barcodeLayer: "white" as const,
      barcodeStrokeLayer: "metallic" as const,
    };
    const art = split(cfg);
    const mask = draw(cfg, "mask");
    expect(art.bars.length).toBeGreaterThan(0);
    expect(art.digits.map((t) => t.txt)).toEqual(["8", "50051", "36622", "4"]);
    expect(art.halo).toHaveLength(art.bars.length);
    expect(art.digitHalo).toHaveLength(art.digits.length);
    expect(mask.rects.map(geom)).toEqual([...art.halo, ...art.bars].map(geom));
    expect(mask.texts.map(placed)).toEqual([...art.digitHalo, ...art.digits].map(placed));
    for (const r of mask.rects.slice(0, art.halo.length))
      expect(sameColor(r.color, COLORS.white)).toBe(true);
    for (const t of mask.texts.slice(0, art.digitHalo.length))
      expect(sameColor(t.color, COLORS.white)).toBe(true);
    for (const r of mask.rects.slice(art.halo.length))
      expect(sameColor(r.color, COLORS.maskBlue)).toBe(true);
    for (const t of mask.texts.slice(art.digitHalo.length))
      expect(sameColor(t.color, COLORS.maskBlue)).toBe(true);
  });
});

// The historical geometry/stroke helpers in tests/legacy are fixture builders,
// not production entry points. Check their result through the real PDF painter.
describe("explicit barcode stroke width", () => {
  it("draws the authored width in points on both PDF plates", () => {
    const cfg = { ...defaultConfig(), barcodeStrokeWidth: 31 };
    const { bars, halo } = split(cfg);
    const expected = 31 * 72 / 600;
    // Every halo rect is its bar carrying a centered 2S border, which reaches
    // S past the bar on each side.
    expect(halo[0].borderWidth).toBeCloseTo(2 * expected, 10);
    const maskRect = draw(cfg, "mask").rects[0]; // first bar's footprint rect
    expect(maskRect.width).toBeCloseTo(bars[0].width, 10);
    expect(maskRect.borderWidth).toBeCloseTo(2 * expected, 10);
  });
});

// Human-readable groups follow the UPC/EAN guard halves; Code 128 centers
// the complete payload below its symbol.
describe("barcodeDigitsFor", () => {
  it("upc-a: historical 4-group layout", () => {
    const d = barcodeDigitsFor("upc-a", "850051366224", 95, 9, (t) => t.length * 4);
    expect(d.map((g) => g.text)).toEqual(["8", "50051", "36622", "4"]);
    expect(d.map((g) => g.center)).toEqual([-7, 27.5, 67.5, 102]);
  });

  it("ean-13 digits: leading digit + two centered sixes", () => {
    const d = barcodeDigitsFor("ean-13", "4006381333931", 95, 9, (t) => t.length * 4);
    expect(d.map((g) => g.text)).toEqual(["4", "006381", "333931"]);
    expect(d.map((g) => g.center)).toEqual([-7, 27.5, 67.5]);
  });

  it("code-128 digits: one group, centered", () => {
    const d = barcodeDigitsFor("code-128", "LOLEV-123", 68, 10, (t) => t.length * 4);
    expect(d).toHaveLength(1);
    expect(d[0].text).toBe("LOLEV-123");
    expect(d[0].center).toBe(34);
  });
});
