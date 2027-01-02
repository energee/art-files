// asset-io-dom.test.ts — the asset I/O helpers split out of App.tsx (#416):
// typed Files for packed assets, SVG reads, the commit-time thumbnail minter,
// the bytes a Save packs per slot and per image, and the plain-download anchor.
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { strToU8 } from "fflate";
import {
  assetToFile, bitmapPixels, download, imageBundle, previewOnce, rasterPixelsNatural, readCustomImage,
  readPrintMask, readRaster, slotAsset, tintedPng, type CustomFile, type LoadedRaster,
} from "../src/assets/io";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("assetToFile types a packed asset by its name, so an SVG thumbnails as itself", () => {
  const f = assetToFile({ name: "logo.svg", bytes: strToU8("<svg/>") });
  expect(f.name).toBe("logo.svg");
  expect(f.type).toBe("image/svg+xml");
});

it("readCustomImage keeps an SVG as source text and mints no thumbnail URL (#432)", async () => {
  const mint = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test/1");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10"/></svg>';
  const phases: string[] = [];
  const c = await readCustomImage(new File([svg], "logo.svg", { type: "image/svg+xml" }), phase => phases.push(phase));
  expect(phases).toEqual(["reading", "decoding"]);
  expect(c.image).toEqual({ kind: "svg", svg });
  expect(c.name).toBe("logo.svg");
  expect(c.aspect).toBeCloseTo(2);
  expect(mint).not.toHaveBeenCalled();
});

it("previewOnce mints its thumbnail URL on the first call only (#432)", () => {
  const mint = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test/4");
  const f = new File(["x"], "a.png");
  const commit = previewOnce({ name: "a.png" }, f);
  expect(mint).not.toHaveBeenCalled(); // a decode that never commits mints nothing
  const a = commit();
  expect(a).toEqual({ name: "a.png", previewUrl: "blob:test/4" });
  expect(commit()).toBe(a); // StrictMode's second updater run reuses it
  expect(mint).toHaveBeenCalledOnce();
  expect(mint).toHaveBeenCalledWith(f);
});

it("slotAsset packs a slot's original upload, not its embed copy", () => {
  expect(slotAsset(null)).toBeUndefined();
  const src = new Uint8Array([1]);
  const raster = { name: "t.webp", srcBytes: src, bytes: new Uint8Array([2]) } as LoadedRaster;
  expect(slotAsset(raster)).toEqual({ name: "t.webp", bytes: src });
});

it("imageBundle packs only the named ids the store holds, SVG as UTF-8", () => {
  const png = new Uint8Array([9]);
  const store: Record<string, CustomFile> = {
    a: { image: { kind: "svg", svg: "<svg/>" }, name: "a.svg", previewUrl: "", aspect: 1 },
    b: { image: { kind: "png", bytes: png }, name: "b.png", previewUrl: "", aspect: 1 },
  };
  expect(imageBundle(store, ["a", "b", "gone"])).toEqual({
    a: { name: "a.svg", bytes: strToU8("<svg/>") },
    b: { name: "b.png", bytes: png },
  });
  expect(imageBundle(store, ["gone"])).toBeUndefined();
});

it("download clicks an anchor naming the file", () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  download("blob:test/2", "label.pdf");
  const a = click.mock.contexts[0] as HTMLAnchorElement;
  expect(a.href).toBe("blob:test/2");
  expect(a.download).toBe("label.pdf");
});

it("readRaster closes the decoded bitmap even when the preview encode fails", async () => {
  const close = vi.fn();
  class FakeBitmap { width = 4; height = 2; close = close; }
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => new FakeBitmap()));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(null));
  await expect(readRaster(new File([new Uint8Array([1])], "t.png"))).rejects.toThrow(/encode/i);
  expect(close).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});

it("releases a print-size decode before preview encoding, retaining print bytes and dimensions", async () => {
  const close = vi.fn();
  class FakeBitmap { width = 4800; height = 2400; close = close; }
  const bitmap = new FakeBitmap();
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
  const draw = vi.fn();
  const contexts = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: draw } as never);
  const encoded = new Uint8Array([7, 8]);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    expect(close).toHaveBeenCalledOnce();
    expect(draw).toHaveBeenCalledWith(bitmap, 0, 0, 2400, 1200);
    expect(this.width).toBe(2400);
    expect(this.height).toBe(1200);
    callback(new Blob([encoded]));
  });
  const original = new Uint8Array([1, 2, 3]);
  const result = await readRaster(new File([original], "large.png"));
  expect(result.bytes).toEqual(original);
  expect(result.previewBytes).toEqual(encoded);
  expect(result.pixels).toEqual({ w: 4800, h: 2400 });
  expect(close).toHaveBeenCalledOnce();
  for (const canvas of contexts.mock.contexts) expect(canvas).toMatchObject({ width: 0 });
});

it("readRaster reads the aspect before closing the bitmap (a closed bitmap reports 0×0)", async () => {
  class FakeBitmap {
    w = 4; h = 2;
    get width() { return this.w; }
    get height() { return this.h; }
    close() { this.w = 0; this.h = 0; }
  }
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => new FakeBitmap()));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test/3");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(new Blob([new Uint8Array([7])])));
  const phases: string[] = [];
  const r = await readRaster(new File([new Uint8Array([1])], "t.png"), phase => phases.push(phase));
  expect(phases).toEqual(["reading", "decoding", "preparing"]);
  expect(r.aspect).toBe(2);
  expect(r.pixels).toEqual({ w: 4, h: 2 });
  vi.unstubAllGlobals();
});

it.each(["bitmap", "bytes"] as const)("releases the %s readback canvas without discarding returned pixels", async (source) => {
  const bitmap = { width: 2, height: 1, close: vi.fn() } as unknown as ImageBitmap;
  vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
  const data = new Uint8ClampedArray([17, 34, 51, 255, 68, 85, 102, 128]);
  const contexts = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {}, getImageData: () => ({ data, width: 2, height: 1 }),
  } as never);
  const pixels = source === "bitmap" ? bitmapPixels(bitmap) : await rasterPixelsNatural(new Uint8Array([1]));
  expect(pixels).toEqual({ width: 2, height: 1, data: new Uint8Array(data.buffer) });
  expect(pixels.data.buffer).toBe(data.buffer);
  for (const canvas of contexts.mock.contexts) expect(canvas).toMatchObject({ width: 0 });
  expect(bitmap.width).toBe(2);
  expect(bitmap.close).toHaveBeenCalledTimes(source === "bytes" ? 1 : 0);
});

it("releases an export readback canvas even when pixel access fails", () => {
  const contexts = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {}, getImageData() { throw new Error("readback failed"); },
  } as never);
  expect(() => bitmapPixels({ width: 2, height: 1 } as ImageBitmap)).toThrow("readback failed");
  for (const canvas of contexts.mock.contexts) expect(canvas).toMatchObject({ width: 0 });
});

it.each([false, true])("releases a tinted export canvas after encoding (failure: %s)", async (failed) => {
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1, height: 1, close() {} })));
  const data = new Uint8ClampedArray([17, 34, 51, 128]);
  const put = vi.fn();
  const contexts = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {}, getImageData: () => ({ data }), putImageData: put,
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    expect(this.width).toBe(1);
    callback(failed ? null : new Blob([new Uint8Array([7])]));
  });
  const result = tintedPng(new Uint8Array([1]), "#445566");
  if (failed) await expect(result).rejects.toThrow(/encode/i);
  else await expect(result).resolves.toEqual(new Uint8Array([7]));
  expect(put.mock.calls[0][0].data).toEqual(new Uint8ClampedArray([68, 85, 102, 128]));
  for (const canvas of contexts.mock.contexts) expect(canvas).toMatchObject({ width: 0 });
});

it("preserves converted print-mask dimensions while releasing its canvas", async () => {
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 4, height: 2, close() {} })));
  const contexts = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => callback(new Blob([new Uint8Array([7])])));
  const phases: string[] = [];
  const mask = await readPrintMask(new File([new Uint8Array([1])], "mask.webp"), phase => phases.push(phase));
  expect(phases).toEqual(["decoding", "preparing"]);
  expect(mask).toMatchObject({ name: "mask.png", sourceName: "mask.webp",
    image: { kind: "png", bytes: new Uint8Array([7]) }, pixels: { w: 4, h: 2 }, aspect: 2 });
  for (const canvas of contexts.mock.contexts) expect(canvas).toMatchObject({ width: 0 });
});

it("readCustomImage retains original raster pixels before closing the bitmap", async () => {
  const bitmap = { width: 6000, height: 3000, close() { this.width = 0; this.height = 0; } };
  vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
  try {
    const result = await readCustomImage(new File([new Uint8Array([1])], "art.png"));
    expect(result.pixels).toEqual({ w: 6000, h: 3000 });
    expect(result.aspect).toBe(2);
    expect(bitmap.width).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
