import CanvasKitInit, { type CanvasKit, type EmulatedCanvas2D } from "canvaskit-wasm/full";
import { PNG } from "pngjs";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { tintedPng } from "../src/assets/io";
import { tintRgba } from "../src/collab";
import { drawPlate, releasePreviewLayers } from "../src/canvas/draw";
import { buildLabelTextures, releaseLabelTextures, type LabelTextures } from "../src/three/labelTextures";
import type { PlacedLayer } from "../src/planLayers";
import type * as Layout from "../src/layout";

vi.mock("../src/layout", async (original) => ({
  ...(await original<typeof Layout>()), PAGE: { w: 64, h: 40 },
}));

let ck: CanvasKit;
let canvases: RasterCanvas[];
let largestReadback: number;
beforeAll(async () => { ck = await CanvasKitInit(); });
afterEach(() => {
  for (const canvas of canvases ?? []) canvas.width = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Real Skia rasterization behind the DOM-sized canvas lifetime contract. */
class RasterCanvas {
  private w = 300;
  private h = 150;
  private surface: EmulatedCanvas2D | null = null;
  constructor() { canvases.push(this); }
  get width() { return this.w; }
  set width(value: number) { this.surface?.dispose(); this.surface = null; this.w = value; }
  get height() { return this.h; }
  set height(value: number) { this.surface?.dispose(); this.surface = null; this.h = value; }
  get native(): EmulatedCanvas2D { return this.surface ??= ck.MakeCanvas(this.w, this.h); }
  getContext() {
    const context = this.native.getContext("2d")!;
    return new Proxy({} as CanvasRenderingContext2D, {
      get: (_target, property) => {
        const target = context;
        if (property === "canvas") return this;
        if (property === "getImageData") return (x: number, y: number, w: number, h: number) => {
          largestReadback = Math.max(largestReadback, w * h * 4);
          return target.getImageData(x, y, w, h);
        };
        if (property === "drawImage") return (source: RasterCanvas | { native: unknown }, ...args: number[]) => {
          const image = source instanceof RasterCanvas
            ? source.native.decodeImage(Buffer.from(source.native.toDataURL().split(",")[1], "base64"))
            : source.native;
          Reflect.apply(target.drawImage, target, [image, ...args]);
        };
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
      set: (_target, property, value) => Reflect.set(context, property, value),
    });
  }
  toBlob(callback: BlobCallback) {
    callback(new Blob([Buffer.from(this.native.toDataURL().split(",")[1], "base64")]));
  }
  pixels(): Buffer { return PNG.sync.read(Buffer.from(this.native.toDataURL().split(",")[1], "base64")).data; }
}

function setup() {
  canvases = [];
  largestReadback = 0;
  vi.stubGlobal("document", { createElement: () => new RasterCanvas() });
}

it("bounds repeated export tint readbacks without changing any encoded pixels", async () => {
  setup();
  const width = 1024, height = 1537;
  const image = new PNG({ width, height });
  for (let i = 0; i < image.data.length; i++) image.data[i] = (i * 29 + (i >>> 8)) % 256;
  const encoded = PNG.sync.write(image);
  const decoder = ck.MakeCanvas(1, 1);
  vi.stubGlobal("createImageBitmap", async () => {
    const owner = ck.MakeCanvas(1, 1);
    const native = owner.decodeImage(encoded);
    return { width, height, native, close: () => owner.dispose() };
  });
  // The old whole-image get/put pipeline, on the same real raster backend.
  const baseline = new RasterCanvas();
  baseline.width = width; baseline.height = height;
  const source = decoder.decodeImage(encoded);
  const ctx = baseline.getContext();
  ctx.drawImage({ native: source } as never, 0, 0);
  const pixels = ctx.getImageData(0, 0, width, height);
  tintRgba(pixels.data, "#445566");
  ctx.putImageData(pixels, 0, 0);
  const expected = baseline.pixels();
  expect(largestReadback).toBe(6_295_552);
  baseline.width = 0;
  largestReadback = 0;
  try {
    for (let run = 0; run < 3; run++) {
      const result = await tintedPng(encoded, "#445566");
      const actual = PNG.sync.read(Buffer.from(result));
      expect(actual.data.equals(expected)).toBe(true);
      expect(canvases.every(canvas => canvas.width === 0)).toBe(true);
    }
    expect(largestReadback).toBe(4_194_304);
  } finally { decoder.dispose(); }
});

it("keeps transparent page artwork identical between direct, cached and returned preview rasters", () => {
  setup();
  const png = new PNG({ width: 128, height: 80 });
  for (let i = 0; i < png.data.length; i++) png.data[i] = (i * 29 + (i >>> 8)) % 256;
  const decoder = ck.MakeCanvas(1, 1);
  const native = decoder.decodeImage(PNG.sync.write(png));
  const image = { native } as unknown as ImageBitmap;
  const assets = { images: { art: image } };
  const plan: PlacedLayer[] = [{
    kind: "page", id: "art", role: "background", asset: "art", x: -2.25, y: -1.75, w: 69.5, h: 44.25,
  }];
  const paint = (width: number) => {
    const canvas = new RasterCanvas();
    canvas.width = width; canvas.height = Math.round(width * 40 / 64);
    drawPlate(canvas.getContext(), plan, assets, "art", "sans-serif");
    return canvas.pixels();
  };
  try {
    const first = paint(96);
    expect(paint(96).equals(first)).toBe(true);
    expect(paint(96).equals(first)).toBe(true);
    paint(128);
    paint(256);
    expect(paint(96).equals(first)).toBe(true);
    releasePreviewLayers(assets);
    expect(paint(96).equals(first)).toBe(true);
  } finally {
    releasePreviewLayers(assets);
    decoder.dispose();
  }
});

it("preserves borrowed opening plates and retires owned worker refinements", () => {
  setup();
  const borrowed = new RasterCanvas();
  borrowed.width = 256; borrowed.height = 160;
  const opening = buildLabelTextures([], {}, "sans-serif", null, undefined, {
    art: borrowed as unknown as HTMLCanvasElement, mask: null,
  });
  releaseLabelTextures(opening);
  expect(borrowed.width).toBe(256);

  const draft = buildLabelTextures([], {}, "sans-serif", null, () => 64);
  const art = new RasterCanvas();
  art.width = 256; art.height = 160;
  const full = draft.detail!.finish({ art: art as unknown as HTMLCanvasElement, mask: null });
  releaseLabelTextures(draft, full);
  expect(draft.art.width * draft.art.height).toBe(0);
  expect(art.width).toBe(256);
  releaseLabelTextures(full);
  expect(art.width * art.height).toBe(0);
  expect(borrowed.width).toBe(256);
});

it.each(["initial", "draft", "refinement"] as const)("releases an abandoned %s art plate when its mask fails", stage => {
  setup();
  const plan: PlacedLayer[] = [{ kind: "paths", id: "foil", x: 2, y: 3,
    paths: ["M0 0H20V20H0Z"], fill: "#ff0000", layer: "metallic", stroke: null }];
  const pathHost = ck.MakeCanvas(1, 1);
  vi.stubGlobal("Path2D", class { constructor(path: string) { return pathHost.makePath2D(path); } });
  const draft = stage === "refinement" ? buildLabelTextures(plan, {}, "sans-serif", null, () => 64) : null;
  const artBefore = draft ? (draft.art as unknown as RasterCanvas).pixels() : null;
  const maskBefore = draft ? (draft.mask!.canvas as unknown as RasterCanvas).pixels() : null;
  const getContext = RasterCanvas.prototype.getContext;
  let paints = 0;
  const failure = new Error("Mask context lost");
  vi.spyOn(RasterCanvas.prototype, "getContext").mockImplementation(function (this: RasterCanvas) {
    if (++paints === 2) throw failure;
    return getContext.call(this);
  });
  try {
    for (let run = 0; run < 3; run++) {
      paints = 0;
      const allocated = canvases.length;
      expect(() => {
        if (draft) draft.detail!.finish();
        else buildLabelTextures(plan, {}, "sans-serif", null, stage === "draft" ? () => 64 : undefined);
      }).toThrow(failure);
      expect(canvases.slice(allocated).reduce((sum, canvas) => sum + canvas.width * canvas.height * 4, 0)).toBe(0);
    }
    if (draft) {
      expect((draft.art as unknown as RasterCanvas).pixels().equals(artBefore!)).toBe(true);
      expect((draft.mask!.canvas as unknown as RasterCanvas).pixels().equals(maskBefore!)).toBe(true);
    }
  } finally {
    releaseLabelTextures(draft);
    pathHost.dispose();
  }
});

it("preserves borrowed opening art when painting its mask fails", () => {
  setup();
  const plan: PlacedLayer[] = [{ kind: "paths", id: "foil", x: 2, y: 3,
    paths: ["M0 0H20V20H0Z"], fill: "#ff0000", layer: "metallic", stroke: null }];
  const borrowed = new RasterCanvas();
  borrowed.width = 64; borrowed.height = 40;
  borrowed.getContext().fillRect(0, 0, 10, 10);
  const before = borrowed.pixels();
  vi.spyOn(RasterCanvas.prototype, "getContext").mockImplementation(() => { throw new Error("Mask context lost"); });
  expect(() => buildLabelTextures(plan, {}, "sans-serif", null, () => 64, {
    art: borrowed as unknown as HTMLCanvasElement, mask: null,
  })).toThrow("Mask context lost");
  expect(borrowed.pixels().equals(before)).toBe(true);
  expect(canvases.slice(1).every(canvas => canvas.width * canvas.height === 0)).toBe(true);
});

it("retires replaced and switched-away 3D plates without altering current pixels or reused masks", () => {
  setup();
  // A metallic vector rectangle requires a mask but no fonts or image decoding.
  const plan: PlacedLayer[] = [{ kind: "paths", id: "foil", x: 2, y: 3,
    paths: ["M0 0H20V20H0Z"], fill: "#ff0000", layer: "metallic", stroke: null }];
  const pathHost = ck.MakeCanvas(1, 1);
  vi.stubGlobal("Path2D", class { constructor(path: string) { return pathHost.makePath2D(path); } });
  const baseline: LabelTextures[] = [];
  let current: LabelTextures | null = null;
  try {
    for (let run = 0; run < 4; run++) {
      current = buildLabelTextures(plan, {}, "sans-serif", current);
      baseline.push(current);
    }
    const expectedArt = (current!.art as unknown as RasterCanvas).pixels();
    const expectedMask = (current!.mask!.canvas as unknown as RasterCanvas).pixels();
    expect(canvases.reduce((sum, canvas) => sum + canvas.width * canvas.height * 4, 0)).toBe(819_200);
    for (const textures of baseline) releaseLabelTextures(textures);
    current = null;
    for (let run = 0; run < 4; run++) {
      const next = buildLabelTextures(plan, {}, "sans-serif", current);
      if (current) {
        const priorArt = current.art;
        const mask = current.mask!.canvas;
        expect(next.mask!.canvas).toBe(mask);
        releaseLabelTextures(current, next);
        expect(priorArt.width * priorArt.height).toBe(0);
        expect(mask.width * mask.height).toBeGreaterThan(0);
      }
      current = next;
      expect((next.art as unknown as RasterCanvas).pixels().equals(expectedArt)).toBe(true);
      expect((next.mask!.canvas as unknown as RasterCanvas).pixels().equals(expectedMask)).toBe(true);
    }
    expect(canvases.reduce((sum, canvas) => sum + canvas.width * canvas.height * 4, 0)).toBe(327_680);
    releaseLabelTextures(current);
    expect(canvases.every(canvas => canvas.width * canvas.height === 0)).toBe(true);
  } finally {
    releaseLabelTextures(current);
    for (const textures of baseline) releaseLabelTextures(textures);
    pathHost.dispose();
  }
});
