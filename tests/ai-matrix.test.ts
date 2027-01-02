import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { PNG } from "pngjs";
import { beforeAll, describe, expect, it } from "vitest";
import { SHIPPED_BLEED_IN, withGeometry } from "../src/layout";
import { buildAiFile } from "../src/pdf/build";
import { planLayers } from "../src/planLayers";
import { processRaster } from "./ai-render";
import { assets, contentStreamText, measure } from "./fixtures";
import { maskFixture, shippedFixture, vectorFixture, type AiFixture } from "./fixtures/ai-matrix";
import { separate } from "./print-plates";

// Probe known interiors in points, independent of the live-text reference
// used by the 600 dpi comparison. Each separation reports 0 for full ink.
async function samplePlates(source: AiFixture | Uint8Array) {
  const bytes = source instanceof Uint8Array ? source : await buildAiFile(source.items, source.input);
  const dir = mkdtempSync(join(tmpdir(), "ai-matrix-"));
  try {
    const plates = separate(dir, "label", bytes, 144);
    return (plate: string, x: number, y: number) => {
      const image = plates.get(plate)!;
      return 255 - image.data[Math.floor(y * 2) * image.width + Math.floor(x * 2)];
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

it("places tracked, mixed-face, justified and rotated text with the export metrics", async () => {
  const job = vectorFixture();
  const text = job.items.filter((p) => p.kind === "text");
  const left = text.filter((p) => p.id === "left");
  expect(left[0].x).toBe(24);
  expect(left.some((p) => p.face === "semibold" && p.text === "WAVE")).toBe(true);
  expect(left.some((p) => p.layer === "white" && p.text === "TOWER")).toBe(true);
  const center = text.find((p) => p.id === "center")!;
  expect(center.x + center.w / 2).toBeCloseTo(159, 5);
  const right = text.find((p) => p.id === "right")!;
  expect(right.x + right.w).toBeCloseTo(294, 5);
  const wrap = text.filter((p) => p.id === "wrap");
  const last = wrap.filter((p) => p.y === wrap[0].y).at(-1)!;
  expect(last.x + last.w).toBeCloseTo(174, 5);
  expect(wrap.at(-1)!.y).toBeGreaterThan(last.y);
  const rotated = text.find((p) => p.id === "rotated")!;
  expect(rotated).toMatchObject({ rotated: true, tracking: 0.5, y: 210 });
  const ink = await samplePlates(job);
  // A metallic run knocks out its interiors. The white run
  // paints ink instead. Probe the whole letter height, not a guessed stem.
  const knockedOut = (run: typeof center) => {
    for (let x = run.x; x < run.x + run.w; x++)
      for (let y = run.y - run.size; y < run.y; y++) if (!ink("White Ink", x, y)) return true;
    return false;
  };
  expect(knockedOut(left[0])).toBe(true);
  expect(knockedOut(left.at(-1)!)).toBe(false);
});

it("preserves transformed nested contours, the reflected T curve and CMYK inks without definitions", async () => {
  const ink = await samplePlates(vectorFixture());
  const sample = (x: number, y: number) => ["Cyan", "Magenta", "Yellow", "Black", "White Ink"].map((p) => ink(p, 220 + x, 120 + y));
  const mark = [51, 102, 153, 0, 0], bare = [0, 0, 0, 0, 255];
  expect(sample(4, 4)).toEqual(mark);
  expect(sample(18, 30)).toEqual(bare);
  expect(sample(40, 30)).toEqual(mark);
  expect(sample(20, 80)).toEqual(mark);
  expect(sample(60, 80)).toEqual(bare);
  expect(sample(60, 96)).toEqual(mark);
  expect(sample(90, 95)).toEqual(bare);
});

it.each([0.0633, 0.125])("keeps trim, bleed and vector placement independent of raster DPI at %s in", async (bleedIn) => {
  let baseline: string | undefined;
  const bleed = bleedIn * 72;
  for (const dpi of [300, 600, 1200]) {
    const { items, input } = vectorFixture({ bleedIn, dpi });
    const bytes = await buildAiFile(items, input);
    const page = (await PDFDocument.load(bytes)).getPage(0);
    expect(page.getTrimBox()).toEqual({ x: bleed, y: bleed, width: 576, height: 360 });
    expect(page.getMediaBox()).toEqual({ x: 0, y: 0, width: 576 + 2 * bleed, height: 360 + 2 * bleed });
    expect(page.getBleedBox()).toEqual(page.getMediaBox());
    const stream = await contentStreamText(bytes);
    const shift = bleed - SHIPPED_BLEED_IN * 72;
    expect(stream).toContain(`1 0 0 1 ${shift} ${-shift} cm`);
    if (baseline !== undefined) expect(stream).toBe(baseline);
    baseline = stream;
  }
}, 15_000);

it.each([[24, 24], [12, 36], [48, 12]])("centres and crops the %s × %s texture once, including bleed", async (w, h) => {
  // Each source column and row has its own colour; stretching or applying
  // the bleed translation twice changes the visible source coordinates.
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) png.data.set([x * 5, y * 7, 120, 255], 4 * (y * w + x));
  const geometry = { bleedIn: 0.125, dpi: 1200 };
  const items = withGeometry(geometry, () => planLayers([{
    kind: "image", id: "texture", name: "Texture", asset: "texture", enabled: true, role: "background", fit: "cover",
    x: 0, y: 0, w: 594, h: 378, anchor: "left", style: { fill: "none", layer: "metallic" },
  }], measure, { custom: { texture: { aspect: w / h } } }));
  const bytes = await buildAiFile(items, { ...assets, geometry, images: { texture: { kind: "png", bytes: PNG.sync.write(png) } } });
  const art = await processRaster(bytes, 72);
  expect([art.width, art.height]).toEqual([594, 378]);
  const scale = Math.max(594 / w, 378 / h);
  for (const x of [1, 141, 452, 592]) for (const y of [1, 113, 264, 376]) {
    const i = 3 * (y * art.width + x);
    const col = Math.floor(w / 2 + (x + 0.5 - 297) / scale);
    const row = Math.floor(h / 2 + (y + 0.5 - 189) / scale);
    expect([...art.data.subarray(i, i + 3)], `at ${x},${y}`).toEqual([col * 5, row * 7, 120]);
  }
});

it("retains all five mask tints with partial and zero alpha over both bare stock and earlier white", async () => {
  const ink = await samplePlates(maskFixture());
  const expected = [[0, 64, 128, 191, 255], [0, 32, 64, 96, 128], [127, 159, 191, 223, 255], [0, 0, 0, 0, 0], [255, 255, 255, 255, 255]];
  for (const [row, tints] of expected.entries()) for (const [col, tint] of tints.entries()) {
    const actual = ink("White Ink", 58 + 117 * col, 36 + 74 * row);
    expect(Math.abs(actual - tint), `row ${row}, column ${col}: ${actual} vs ${tint}`).toBeLessThanOrEqual(1);
  }
  expect([36, 60, 84].map((x) => ink("White Ink", x, 238))).toEqual([0, 128, 255]);
  expect([138, 162, 186].map((x) => ink("White Ink", x, 238))).toEqual([255, 255, 255]);
});

describe("shipped master artwork in Illustrator", () => {
  const render = (collab: boolean, hideLogo = false) => {
    const { items, input } = shippedFixture(collab, hideLogo);
    return buildAiFile(items, input);
  };
  let original: Uint8Array;
  let off: Awaited<ReturnType<typeof processRaster>>;
  beforeAll(async () => {
    original = await render(false);
    off = await processRaster(original, 72);
  }, 15_000);

  const inkIn = (r: typeof off, x: number, y: number, w: number, h: number) => {
    let count = 0;
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++)
      if (r.data[(row * r.width + col) * 3 + 1] < 240) count++;
    return count;
  };

  it("omits the disabled logo from process artwork", async () => {
    const disabled = await processRaster(await render(false, true), 72);
    expect(inkIn(off, 270, 160, 46, 45)).toBeGreaterThan(0);
    expect(inkIn(disabled, 270, 160, 46, 45)).toBe(0);
  }, 15_000);

  it("adds Collab artwork without moving the original logo", async () => {
    const on = await processRaster(await render(true), 72);
    expect(inkIn(off, 270, 212, 46, 21)).toBe(0);
    expect(inkIn(on, 270, 212, 46, 21)).toBeGreaterThan(0);
    expect(inkIn(on, 270, 160, 46, 45)).toBe(inkIn(off, 270, 160, 46, 45));
  }, 15_000);

  it("keeps the open counter of the wordmark’s o inside the black keyline", async () => {
    const ink = await samplePlates(original);
    expect(ink("Black", 253, 38.5)).toBe(0);
    expect(ink("Black", 254.5, 38.5)).toBe(255);
  }, 15_000);
});
