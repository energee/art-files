// tests/render-plates.test.ts — renderLabelPlates, the browser entry that
// draws a .label's art and mask plates against a chosen .master. Node has no
// 2D canvas, FontFace or image decoder, so each is a recording fake: what is
// pinned is the pipeline (sizing, which faces load before anything is
// measured, which plates exist, the geometry put back), not pixels.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { labelMasterId, renderLabelPlates, type FontBytes } from "../src/render/plates";
import { packLabel, packMaster, unpackMaster } from "../src/model/files";
import type { LabelFile } from "../src/model/layers";
import type { LabelAssets } from "../src/labelfile";
import { labelFontCss } from "../src/fontCatalog";
import { liveGeometry, MASK_BLUE_HEX, setBleed, WHITE_HEX } from "../src/layout";

const root = join(import.meta.dirname, "..");
const lolevBytes = new Uint8Array(readFileSync(join(root, "masters", "lolev.master")));
const ttf = (name: string) => new Uint8Array(readFileSync(join(root, "src", "assets", "fonts", name)));
const fonts: FontBytes = {
  poppins: { regular: ttf("Poppins-Regular.ttf"), semibold: ttf("Poppins-SemiBold.ttf"), bold: ttf("Poppins-Bold.ttf") },
  "barlow-condensed": {
    regular: ttf("BarlowCondensed-Regular.ttf"), semibold: ttf("BarlowCondensed-SemiBold.ttf"), bold: ttf("BarlowCondensed-Bold.ttf"),
  },
};
const png = { name: "art.png", bytes: new Uint8Array([1, 2, 3]) };

const labelOf = (l: Partial<LabelFile> = {}, assets: LabelAssets = {}) => packLabel({
  formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { name: "Test Beer" }, ...l,
}, assets);

/** masters/lolev.master with its master edited. */
function lolevWith(edit: (m: ReturnType<typeof unpackMaster>["master"]) => void): Uint8Array {
  const { master, assets } = unpackMaster(lolevBytes);
  edit(master);
  return packMaster(master, assets);
}

/** Everything the fakes saw, in order. */
let events: string[];
let faces: { family: string; weight: string; loaded: boolean }[];
let added: Set<unknown>;
let paints: { canvas: unknown; op: string; style: string }[];

function fakeCtx(canvas: { width: number; height: number }) {
  return new Proxy({ canvas } as Record<string, unknown>, {
    get(t, p: string) {
      if (p in t) return t[p];
      if (p === "measureText") return (s: string) => {
        events.push(`measure:${String(t.font)}`);
        return { width: s.length * 3 };
      };
      if (p === "drawImage") return (src: { tag?: string }) => { if (src.tag) events.push(`draw:${src.tag}`); };
      // A plate's fills, by canvas, in the colour they paint.
      if (p === "fillRect" || p === "fillText")
        return () => { paints.push({ canvas, op: p, style: String(t.fillStyle) }); };
      return () => {};
    },
    set(t, p: string, v) { t[p] = v; return true; },
  });
}

class FakeCanvas {
  constructor(public width = 0, public height = 0) {}
  getContext() { return fakeCtx(this); }
}

beforeEach(() => {
  events = [];
  faces = [];
  added = new Set();
  paints = [];
  vi.stubGlobal("Path2D", class { constructor(public d?: string) {} });
  vi.stubGlobal("OffscreenCanvas", FakeCanvas);
  vi.stubGlobal("FontFace", class {
    face: { family: string; weight: string; loaded: boolean };
    constructor(family: string, _bytes: Uint8Array, d: { weight: string }) {
      this.face = { family, weight: d.weight, loaded: false };
      faces.push(this.face);
    }
    load() {
      this.face.loaded = true;
      events.push(`load:${this.face.family}:${this.face.weight}`);
      return Promise.resolve(this);
    }
  });
  vi.stubGlobal("document", {
    fonts: { add: (f: unknown) => added.add(f), delete: (f: unknown) => added.delete(f) },
    createElement: () => new FakeCanvas(),
  });
  // Each bitmap is tagged with its source's byte size, so a draw names its art.
  vi.stubGlobal("createImageBitmap", vi.fn(async (b: Blob) => ({ width: 200, height: 100, tag: `${b.size}B`, close: () => {} })));
});
afterEach(() => vi.unstubAllGlobals());

/** PAGE's w/h for a master's bleed (TRIM is 576 x 360 pt). */
const pageRatio = (bleedIn: number) => (576 + 144 * bleedIn) / (360 + 144 * bleedIn);
const lolevBleed = unpackMaster(lolevBytes).master.physical.bleedIn;

describe("renderLabelPlates", () => {
  it("draws the art plate at the page's aspect, within the pixel budget", async () => {
    const { art, mask } = await renderLabelPlates({ label: labelOf(), master: lolevBytes, fonts, maxArea: 1_000_000 });
    expect(art.width / art.height).toBeCloseTo(pageRatio(lolevBleed), 2);
    expect(art.width * art.height).toBeLessThanOrEqual(1_000_000);
    expect(art.width * art.height).toBeGreaterThan(990_000);
    expect([mask.width, mask.height]).toEqual([art.width, art.height]);
  });

  it("with no mask art floods the mask plate with white ink and knocks the metallic elements out", async () => {
    // The Lolev master and this label carry no mask art; the master's text is
    // on the metallic layer.
    const { mask } = await renderLabelPlates({ label: labelOf(), master: lolevBytes, fonts, maxArea: 500_000 });
    const onMask = paints.filter((p) => p.canvas === mask);
    const rects = onMask.filter((p) => p.op === "fillRect").map((p) => p.style);
    expect(rects.slice(0, 2)).toEqual([WHITE_HEX, MASK_BLUE_HEX]); // page, then the white-ink flood
    const text = onMask.filter((p) => p.op === "fillText");
    expect(text.length).toBeGreaterThan(0);
    expect(text.some((p) => p.style === WHITE_HEX)).toBe(true); // metallic knockout
  });

  it("caps the scale at 300 dpi however large the budget", async () => {
    const { art } = await renderLabelPlates({ label: labelOf(), master: lolevBytes, fonts, maxArea: 1e12 });
    expect(art.width).toBe(Math.floor((576 + 144 * lolevBleed) * 300 / 72));
  });

  it("renders against a master with another id (the caller picks the master)", async () => {
    const other = lolevWith((m) => { m.id = "someone-else"; });
    const { art } = await renderLabelPlates({ label: labelOf(), master: other, fonts, maxArea: 500_000 });
    expect(art.width).toBeGreaterThan(0);
  });

  it("paints the label's texture on the art plate and its mask on the mask plate", async () => {
    const texture = { name: "tex.png", bytes: new Uint8Array(3) };
    const maskArt = { name: "mask.png", bytes: new Uint8Array(4) };
    const { art, mask } = await renderLabelPlates({
      label: labelOf({}, { texture, mask: maskArt }), master: lolevBytes, fonts, maxArea: 500_000,
    });
    expect([mask.width, mask.height]).toEqual([art.width, art.height]);
    // The art plate paints first: the texture, then (mask plate) the mask.
    expect(events.filter((e) => e.startsWith("draw:"))).toEqual(["draw:3B", "draw:4B"]);
  });

  it("without page art paints no page bitmap", async () => {
    await renderLabelPlates({ label: labelOf(), master: lolevBytes, fonts, maxArea: 500_000 });
    expect(events.filter((e) => e.startsWith("draw:"))).toEqual([]);
  });

  it("sizes the plates by the master's bleed and puts the live geometry back", async () => {
    setBleed(0.125);
    const before = liveGeometry();
    const wide = lolevWith((m) => { m.physical.bleedIn = 0.25; });
    const { art } = await renderLabelPlates({ label: labelOf(), master: wide, fonts, maxArea: 1_000_000 });
    expect(art.width / art.height).toBeCloseTo(pageRatio(0.25), 2);
    expect(liveGeometry()).toEqual(before);
  });

  it("loads every face the label draws with before measuring, then removes them", async () => {
    await renderLabelPlates({
      label: labelOf({ overrides: { name: { fontFamily: "barlow-condensed" } } }),
      master: lolevBytes, fonts, maxArea: 500_000,
    });
    const want = [labelFontCss("poppins"), labelFontCss("barlow-condensed")];
    for (const family of want)
      expect(faces.filter((f) => f.family === family).map((f) => f.weight).sort()).toEqual(["400", "600", "700"]);
    expect(faces.every((f) => f.loaded)).toBe(true);
    const firstMeasure = events.findIndex((e) => e.startsWith("measure:"));
    const lastLoad = events.map((e) => e.startsWith("load:")).lastIndexOf(true);
    expect(firstMeasure).toBeGreaterThan(lastLoad);
    expect(events.some((e) => e.startsWith("measure:") && e.includes(labelFontCss("barlow-condensed")))).toBe(true);
    expect(added.size).toBe(0);
  });

  it("takes an imported family's faces from the label's archive", async () => {
    const id = `imported:${"a".repeat(32)}` as const;
    const face = { name: "X.ttf", bytes: fonts.poppins.regular };
    const label = labelOf(
      { overrides: { name: { fontFamily: id } } },
      { fonts: { [id]: { family: "X", faces: { regular: face, semibold: face, bold: face } } } },
    );
    await renderLabelPlates({ label, master: lolevBytes, fonts, maxArea: 500_000 });
    expect(faces.filter((f) => f.family === labelFontCss(id))).toHaveLength(3);
  });

  it("refuses a family neither the caller nor the files supply", async () => {
    const partial = { poppins: fonts.poppins } as FontBytes;
    await expect(renderLabelPlates({
      label: labelOf({ overrides: { name: { fontFamily: "barlow-condensed" } } }),
      master: lolevBytes, fonts: partial, maxArea: 500_000,
    })).rejects.toThrow(/barlow-condensed/);
  });

  it("refuses a label older than v3", async () => {
    const v1 = zipSync({ "config.json": strToU8(JSON.stringify({ version: 1 })) });
    await expect(renderLabelPlates({ label: v1, master: lolevBytes, fonts, maxArea: 500_000 }))
      .rejects.toThrow("Open and save this label in Label Lab first");
    const v2 = zipSync({ "label.json": strToU8(JSON.stringify({ formatVersion: 2, masterId: "lolev", values: {} })) });
    await expect(renderLabelPlates({ label: v2, master: lolevBytes, fonts, maxArea: 500_000 }))
      .rejects.toThrow("Open and save this label in Label Lab first");
  });

  it("refuses a v3 label still carrying a legacy collab role", async () => {
    const label = zipSync({
      "label.json": strToU8(JSON.stringify({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} })),
      "collab-left/logo.png": png.bytes,
    });
    await expect(renderLabelPlates({ label, master: lolevBytes, fonts, maxArea: 500_000 }))
      .rejects.toThrow("Open and save this label in Label Lab first");
  });
});

describe("labelMasterId", () => {
  it("reads the master a v3 label names", () => {
    expect(labelMasterId(labelOf({ masterId: "abc" }))).toBe("abc");
  });
  it("is undefined for a v1 label, which names none", () => {
    expect(labelMasterId(zipSync({ "config.json": strToU8(JSON.stringify({ version: 1 })) }))).toBeUndefined();
  });
});
