// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import type { MasterAssets } from "../src/model/files";
import type { LabelFile, TextLayer } from "../src/model/layers";
import type { MasterPreviewMode, MasterSnapshot } from "../src/components/masterPreviewRender";
import type { LabelTextures } from "../src/three/labelTextures";
import type * as PreviewRenderer from "../src/components/masterPreviewRender";
import type * as Drawing from "../src/canvas/draw";
import { starterMaster } from "../src/model/starterLayers";
import { liveGeometry, setBleed } from "../src/layout";

const backend = vi.hoisted(() => ({ draw: vi.fn(), release: vi.fn(), loadFonts: vi.fn() }));
vi.mock("../src/canvas/draw", () => ({ drawPlate: backend.draw, releasePreviewLayers: backend.release }));
vi.mock("../src/fonts", () => ({ loadFonts: backend.loadFonts }));
const sceneBackend = vi.hoisted(() => ({
  preload: vi.fn(), defer: false,
  scenes: [] as {
    host: HTMLElement; mode: string; canvas: HTMLCanvasElement; textures?: LabelTextures;
    onDraw?: (zoom: number) => void; dispose: Mock;
  }[],
}));
vi.mock("../src/three/canScene", () => ({
  preloadCanAssets: sceneBackend.preload,
  CanScene: class {
    canvas: HTMLCanvasElement;
    textures?: LabelTextures;
    onDraw?: (zoom: number) => void;
    constructor(public host: HTMLElement, public mode: string) {
      this.canvas = document.createElement("canvas");
      this.canvas.width = 1000;
      this.canvas.height = 600;
      host.append(this.canvas);
      sceneBackend.scenes.push(this);
    }
    applyTextures(textures: LabelTextures) {
      this.textures = textures;
      if (!sceneBackend.defer) queueMicrotask(() => this.onDraw?.(1));
    }
    dispose = vi.fn(() => this.canvas.remove());
  },
}));

let render: typeof PreviewRenderer;
const isolatedSets: { add: Mock; clear: Mock }[] = [];
const hostFonts = { add: vi.fn(), delete: vi.fn(), clear: vi.fn() };
const loadedFaces: Uint8Array[] = [];
const bitmaps: { width: number; height: number; close: Mock }[] = [];
interface RecordedContext extends CanvasRenderingContext2D { fills: string[] }
let originalBleed: number;

beforeEach(async () => {
  vi.resetModules();
  backend.draw.mockReset();
  sceneBackend.scenes.length = 0;
  sceneBackend.defer = false;
  sceneBackend.preload.mockReset().mockResolvedValue(undefined);
  backend.release.mockReset();
  backend.loadFonts.mockReset().mockResolvedValue({ regular: new Uint8Array([1]), semibold: new Uint8Array([2]), bold: new Uint8Array([3]) });
  isolatedSets.length = loadedFaces.length = bitmaps.length = 0;
  hostFonts.add.mockClear(); hostFonts.delete.mockClear(); hostFonts.clear.mockClear();
  Object.defineProperty(document, "fonts", { configurable: true, value: hostFonts });
  vi.stubGlobal("FontFace", class {
    constructor(_name: string, bytes: Uint8Array) { loadedFaces.push(bytes); }
    async load() { return this; }
  });
  vi.stubGlobal("Image", class {
    src = ""; naturalWidth = 2000; naturalHeight = 1000;
    async decode() {}
  });
  vi.stubGlobal("createImageBitmap", vi.fn(async (_image: unknown, options: ImageBitmapOptions) => {
    const bitmap = { width: options.resizeWidth!, height: options.resizeHeight!, close: vi.fn() };
    bitmaps.push(bitmap);
    return bitmap;
  }));
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((name: string) => {
    // The real frame's loading lifecycle is outside this renderer unit. An
    // inert host gives it an isolated font document without happy-dom's
    // disabled-frame navigation errors.
    const element = create(name === "iframe" ? "div" : name);
    if (name === "iframe") {
      element.setAttribute("data-preview-frame", "");
      const isolated = document.implementation.createHTMLDocument();
      const fonts = { add: vi.fn(), clear: vi.fn() };
      isolatedSets.push(fonts);
      Object.defineProperty(isolated, "fonts", { value: fonts });
      Object.defineProperty(element, "contentDocument", { value: isolated });
    }
    return element;
  }) as typeof document.createElement);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const context = {
      canvas: this, drawImage: vi.fn(), font: "", fontKerning: "", fillStyle: "", fills: [] as string[],
      fillRect() { this.fills.push(this.fillStyle); },
      setTransform: vi.fn(), translate: vi.fn(), save: vi.fn(), restore: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 5 }),
    };
    return context as never;
  });
  originalBleed = liveGeometry().bleedIn;
  render = await import("../src/components/masterPreviewRender");
});
afterEach(() => {
  setBleed(originalBleed);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function preview(snapshot: MasterSnapshot, edge = 768, mode?: MasterPreviewMode) {
  const controller = new AbortController();
  const request = render.requestMasterPreview(snapshot, edge, controller.signal, mode);
  try { return await request.promise; }
  finally { request.release(); }
}

it("renders master-only content without label values and renders variants and overrides when supplied", async () => {
  const master = starterMaster();
  const name = master.layers.find((layer) => layer.id === "name") as TextLayer;
  name.lines = [{ text: "MASTER", fill: name.style.fill, layer: name.style.layer }];
  master.variants = [{ id: "large", name: "Large", layers: { name: { size: 24 } } }];
  const label: LabelFile = { formatVersion: 3, masterId: master.id, enabledVariants: ["large"], values: { name: "LABEL" }, overrides: { name: { style: { fill: "#123456" } } } };
  await preview({ master });
  const masterItems = backend.draw.mock.calls[0][1];
  expect(masterItems).toContainEqual(expect.objectContaining({ id: "name", text: "MASTER", size: name.size }));
  await preview({ master, label });
  const labelItems = backend.draw.mock.calls[1][1];
  expect(labelItems).toContainEqual(expect.objectContaining({ id: "name", text: "LABEL", size: 24, fill: "#123456" }));
  expect(name.lines[0].text).toBe("MASTER");
  expect(isolatedSets.every((fonts) => fonts.clear.mock.calls.length === 1)).toBe(true);
  expect(hostFonts.add).not.toHaveBeenCalled();
  expect(hostFonts.delete).not.toHaveBeenCalled();
  expect(hostFonts.clear).not.toHaveBeenCalled();
  expect(document.querySelector("[data-preview-frame]")).toBeNull();
});

it.each<MasterPreviewMode>(["label", "mask", "rendered"])("isolates supplied imported fonts in %s mode without touching the editor registry", async (mode) => {
  const master = starterMaster();
  master.fontFamily = "imported:preview";
  const bytes = new Uint8Array([10, 20, 30]);
  const face = { name: "Typeface.ttf", bytes };
  await preview({ master, assets: { fonts: { "imported:preview": { family: "Typeface", faces: { regular: face, semibold: face, bold: face } } } } }, 768, mode);
  expect(loadedFaces).toEqual([bytes, bytes, bytes]);
  expect(backend.loadFonts).not.toHaveBeenCalled();
  expect(isolatedSets[0].add).toHaveBeenCalledTimes(3);
  expect(hostFonts.add).not.toHaveBeenCalled();
});

it("keeps the three mode caches separate and reuses the backward-compatible Label request", async () => {
  const master = starterMaster();
  const assets: MasterAssets = { texture: { name: "art.png", bytes: new Uint8Array([1]) } };
  const snapshot = { master, assets };
  const label = await preview(snapshot);
  const mask = await preview(snapshot, 768, "mask");
  const rendered = await preview(snapshot, 768, "rendered");
  expect(new Set([label, mask, rendered]).size).toBe(3);
  expect(await preview(snapshot, 768, "label")).toBe(label);
  expect(await preview(snapshot, 768, "mask")).toBe(mask);
  expect(await preview(snapshot, 768, "rendered")).toBe(rendered);
  expect(backend.draw.mock.calls.map((call) => call[3])).toEqual(["art", "mask", "art", "mask"]);
  expect(sceneBackend.scenes[0].mode).toBe("flat");
  expect(sceneBackend.scenes[0].textures?.art.width).toBe(0);
  expect(sceneBackend.scenes[0].textures?.mask?.canvas.width).toBe(0);
  expect(sceneBackend.scenes[0].dispose).toHaveBeenCalledOnce();
  expect(sceneBackend.scenes[0].host.isConnected).toBe(false);
  await preview({ master, assets: { texture: { ...assets.texture!, bytes: new Uint8Array([2]) } } }, 768, "rendered");
  expect(sceneBackend.scenes).toHaveLength(2);
  expect(bitmaps.every((bitmap) => bitmap.close.mock.calls.length === 1)).toBe(true);
});

it.each<MasterPreviewMode>(["label", "mask", "rendered"])("preserves the production white-stock flood on an empty page in %s mode", async (mode) => {
  const drawing = await vi.importActual<typeof Drawing>("../src/canvas/draw");
  const geometry = await import("../src/layout");
  backend.draw.mockImplementation(drawing.drawPlate);
  const master = starterMaster();
  master.layers = [];
  await preview({ master }, 768, mode);
  const backgrounds = backend.draw.mock.calls.map(([context]) => {
    const recorded = context as RecordedContext;
    return recorded.fills;
  });
  const expected = mode === "label" ? [[geometry.WHITE_HEX]] : [[geometry.WHITE_HEX, geometry.MASK_BLUE_HEX]];
  if (mode === "rendered") expected.unshift([geometry.WHITE_HEX]);
  expect(backgrounds).toEqual(expected);
});

it.each<MasterPreviewMode>(["label", "mask", "rendered"])("keeps a page mask off the art plate and suppresses the white flood in %s mode", async (mode) => {
  const drawing = await vi.importActual<typeof Drawing>("../src/canvas/draw");
  const geometry = await import("../src/layout");
  backend.draw.mockImplementation(drawing.drawPlate);
  const master = starterMaster();
  master.layers = [{
    kind: "image", id: "page-mask", name: "Mask", enabled: true, role: "mask", asset: "",
    x: 0, y: 0, w: 100, anchor: "left", style: { fill: "#FFFFFF", layer: "white" },
  }];
  await preview({ master, assets: { mask: { name: "mask.png", bytes: new Uint8Array([7]) } } }, 768, mode);
  for (const [context, items, , plateMode] of backend.draw.mock.calls) {
    expect(items).toContainEqual(expect.objectContaining({ kind: "page", role: "mask", asset: "mask" }));
    const recorded = context as RecordedContext;
    expect(recorded.fills).toEqual([geometry.WHITE_HEX]);
    expect(context.drawImage).toHaveBeenCalledTimes(plateMode === "mask" ? 1 : 0);
  }
  expect(bitmaps[0].close).toHaveBeenCalledOnce();
});

it.each<MasterPreviewMode>(["label", "mask", "rendered"])("uses the production inverted per-image print mask in %s mode", async (mode) => {
  const drawing = await vi.importActual<typeof Drawing>("../src/canvas/draw");
  backend.draw.mockImplementation(drawing.drawPlate);
  const master = starterMaster();
  master.layers = [{
    kind: "image", id: "cutout", name: "Cutout", enabled: true, role: "printMask", asset: "cutout",
    maskEffect: "metallic", invertMask: true,
    x: 30, y: 40, w: 80, anchor: "left", style: { fill: "#123456", layer: "white" },
  }];
  await preview({ master, assets: { customImages: { cutout: { name: "mask.png", bytes: new Uint8Array([8]) } } } }, 768, mode);
  for (const [context, items, , plateMode] of backend.draw.mock.calls) {
    expect(items).toContainEqual(expect.objectContaining({ kind: "image", printMask: { effect: "metallic", invert: true } }));
    expect(context.drawImage).toHaveBeenCalledTimes(plateMode === "mask" ? 1 : 0);
    if (plateMode === "mask") {
      const tinted = vi.mocked(context.drawImage).mock.calls[0][0] as HTMLCanvasElement;
      expect(tinted).not.toBe(bitmaps[0]);
    }
  }
  expect(bitmaps[0].close).toHaveBeenCalledOnce();
});

it.each<MasterPreviewMode>(["label", "mask", "rendered"])("paints ordinary raster artwork on white ink rather than treating it as a print mask in %s mode", async (mode) => {
  const drawing = await vi.importActual<typeof Drawing>("../src/canvas/draw");
  backend.draw.mockImplementation(drawing.drawPlate);
  const master = starterMaster();
  master.layers = [{
    kind: "image", id: "photo", name: "Photo", enabled: true, asset: "photo",
    x: 30, y: 40, w: 80, anchor: "left", style: { fill: "#123456", layer: "metallic" },
  }];
  await preview({ master, assets: { customImages: { photo: { name: "photo.png", bytes: new Uint8Array([9]) } } } }, 768, mode);
  for (const [context, items, , plateMode] of backend.draw.mock.calls) {
    expect(items).toContainEqual(expect.objectContaining({ kind: "image", asset: "photo" }));
    const image = vi.mocked(context.drawImage).mock.calls[0][0];
    if (plateMode === "art") expect(image).toBe(bitmaps[0]);
    else expect(image).toBeInstanceOf(HTMLCanvasElement);
  }
  expect(bitmaps[0].close).toHaveBeenCalledOnce();
});

it("cancels an in-flight rendered scene immediately and permits the same snapshot to be requested again", async () => {
  sceneBackend.defer = true;
  const snapshot = { master: starterMaster() };
  const controller = new AbortController();
  const first = render.requestMasterPreview(snapshot, 768, controller.signal, "rendered");
  const failed = first.promise.catch((error) => error);
  await vi.waitFor(() => expect(sceneBackend.scenes).toHaveLength(1));
  const old = sceneBackend.scenes[0];
  controller.abort(); first.release();
  expect((await failed).name).toBe("AbortError");
  expect(old.dispose).toHaveBeenCalledOnce();
  expect(old.host.isConnected).toBe(false);
  expect(isolatedSets[0].clear).toHaveBeenCalledOnce();
  const next = render.requestMasterPreview(snapshot, 768, new AbortController().signal, "rendered");
  try {
    await vi.waitFor(() => expect(sceneBackend.scenes).toHaveLength(2));
    old.onDraw?.(1);
    sceneBackend.scenes[1].onDraw?.(1);
    expect((await next.promise).width).toBe(768);
  } finally { next.release(); }
});

it("keeps a shared rendered request alive until its final consumer cancels", async () => {
  sceneBackend.defer = true;
  const snapshot = { master: starterMaster() };
  const left = new AbortController(), right = new AbortController();
  const first = render.requestMasterPreview(snapshot, 768, left.signal, "rendered");
  const second = render.requestMasterPreview(snapshot, 768, right.signal, "rendered");
  const firstResult = first.promise.catch((error) => error);
  const secondResult = second.promise.catch((error) => error);
  await vi.waitFor(() => expect(sceneBackend.scenes).toHaveLength(1));
  left.abort(); first.release();
  expect(sceneBackend.scenes[0].dispose).not.toHaveBeenCalled();
  right.abort(); second.release();
  expect((await firstResult).name).toBe("AbortError");
  expect((await secondResult).name).toBe("AbortError");
  expect(sceneBackend.scenes[0].dispose).toHaveBeenCalledOnce();
  expect(bitmaps.every((bitmap) => bitmap.close.mock.calls.length === 1)).toBe(true);
});

it("does not cancel another consumer that shares the same caller abort signal", async () => {
  sceneBackend.defer = true;
  const snapshot = { master: starterMaster() };
  const signal = new AbortController().signal;
  const first = render.requestMasterPreview(snapshot, 768, signal, "rendered");
  const second = render.requestMasterPreview(snapshot, 768, signal, "rendered");
  const firstResult = first.promise.catch((error) => error);
  try {
    await vi.waitFor(() => expect(sceneBackend.scenes).toHaveLength(1));
    first.release();
    expect(sceneBackend.scenes[0].dispose).not.toHaveBeenCalled();
    sceneBackend.scenes[0].onDraw?.(1);
    expect((await second.promise).width).toBe(768);
    expect(await firstResult).toBe(await second.promise);
  } finally { first.release(); second.release(); }
});

it("cleans up a rendered scene after its WebGL context is lost", async () => {
  sceneBackend.defer = true;
  const request = render.requestMasterPreview({ master: starterMaster() }, 768, new AbortController().signal, "rendered");
  const failed = request.promise.catch((error) => error);
  try {
    await vi.waitFor(() => expect(sceneBackend.scenes).toHaveLength(1));
    const scene = sceneBackend.scenes[0];
    scene.canvas.dispatchEvent(new Event("webglcontextlost"));
    expect((await failed).message).toContain("lost its graphics context");
    expect(scene.dispose).toHaveBeenCalledOnce();
    expect(scene.host.isConnected).toBe(false);
    expect(scene.textures?.art.width).toBe(0);
    expect(scene.textures?.mask?.canvas.width).toBe(0);
    expect(isolatedSets[0].clear).toHaveBeenCalledOnce();
  } finally { request.release(); }
});

it("releases isolated fonts and source plates if the rendered lighting cannot load", async () => {
  sceneBackend.preload.mockRejectedValueOnce(new Error("Studio unavailable"));
  await expect(preview({ master: starterMaster() }, 768, "rendered")).rejects.toThrow("Studio unavailable");
  expect(sceneBackend.scenes).toHaveLength(0);
  expect(isolatedSets[0].clear).toHaveBeenCalledOnce();
  expect(document.querySelector("[data-preview-frame]")).toBeNull();
});

it("reuses unchanged snapshot bytes, detects replaced same-id artwork, and bounds decoded bitmap dimensions", async () => {
  const master = starterMaster();
  // The normal master leaves its page asset id empty. The loaded slot binds it.
  const assets: MasterAssets = { texture: { name: "background.png", bytes: new Uint8Array([1]) } };
  const first = await preview({ master, assets });
  const cached = await preview({ master, assets: { texture: { ...assets.texture! } } });
  expect(cached).toBe(first);
  expect(createImageBitmap).toHaveBeenCalledTimes(1);
  expect(bitmaps[0]).toMatchObject({ width: 768, height: 384 });
  expect(bitmaps[0].close).toHaveBeenCalledOnce();
  await preview({ master, assets: { texture: { ...assets.texture!, bytes: new Uint8Array([2]) } } });
  expect(createImageBitmap).toHaveBeenCalledTimes(2);
  expect(backend.draw.mock.calls[0][2].images.texture).toBe(bitmaps[0]);
  expect(backend.release).toHaveBeenCalledTimes(2);
});

it.each<MasterPreviewMode>(["label", "mask", "rendered"])("plans uploaded SVG artwork as vectors and rejects missing art in %s mode", async (mode) => {
  const master = starterMaster();
  master.layers.push({ kind: "image", id: "logo", name: "Logo", enabled: true, asset: "art", x: 100, y: 100, w: 50, anchor: "left", style: { fill: "#112233", layer: "white" } });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><path d="M0 0H20V10H0Z"/></svg>';
  await preview({ master, assets: { customImages: { art: { name: "logo.svg", bytes: new TextEncoder().encode(svg) } } } }, 768, mode);
  expect(backend.draw.mock.calls[0][1]).toContainEqual(expect.objectContaining({ id: "logo", kind: "paths", fill: "#112233" }));
  expect(createImageBitmap).not.toHaveBeenCalled();
  await expect(preview({ master }, 768, mode)).rejects.toThrow("Missing preview artwork: art");
  expect(document.querySelector("[data-preview-frame]")).toBeNull();
});

it("does not decode cancelled queued thumbnails and still disposes an in-flight render", async () => {
  let finish!: () => void;
  backend.loadFonts.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ regular: new Uint8Array([1]), semibold: new Uint8Array([1]), bold: new Uint8Array([1]) }); }));
  const firstSignal = new AbortController();
  const first = render.requestMasterPreview({ master: starterMaster() }, 768, firstSignal.signal);
  const firstResult = first.promise.catch((error) => error);
  await vi.waitFor(() => expect(backend.loadFonts).toHaveBeenCalledOnce());
  const queuedSignal = new AbortController();
  const queued = render.requestMasterPreview({ master: starterMaster() }, 768, queuedSignal.signal);
  const queuedResult = queued.promise.catch((error) => error);
  firstSignal.abort(); first.release();
  queuedSignal.abort(); queued.release();
  finish();
  expect((await firstResult).name).toBe("AbortError");
  expect((await queuedResult).name).toBe("AbortError");
  expect(backend.loadFonts).toHaveBeenCalledOnce();
  expect(backend.draw).not.toHaveBeenCalled();
  expect(isolatedSets[0].clear).toHaveBeenCalledOnce();
  expect(document.querySelector("[data-preview-frame]")).toBeNull();
});

it("bounds retained rasters across all modes while many preview consumers remain mounted", async () => {
  const modes = ["label", "mask", "rendered"] as const;
  const requests = Array.from({ length: 25 }, (_, index) =>
    render.requestMasterPreview({ master: starterMaster() }, 768, new AbortController().signal, modes[index % modes.length]));
  try {
    const canvases = await Promise.all(requests.map((request) => request.promise));
    expect(canvases[0].width).toBe(0);
    expect(canvases.at(-1)!.width).toBe(768);
    expect(canvases.reduce((sum, canvas) => sum + canvas.width * canvas.height, 0)).toBeLessThanOrEqual(12_000_000);
  } finally {
    for (const request of requests) request.release();
  }
});

it("restores live page geometry and disposes decoded artwork when painting fails", async () => {
  const geometry = await import("../src/layout");
  geometry.setBleed(0.15);
  const before = geometry.liveGeometry();
  const master = starterMaster();
  Object.assign(master.layers.find((layer) => layer.id === "background")!, { asset: "texture" });
  backend.draw.mockImplementationOnce(() => { throw new Error("Canvas lost"); });
  await expect(preview({ master, assets: { texture: { name: "texture.png", bytes: new Uint8Array([5]) } } })).rejects.toThrow("Canvas lost");
  expect(geometry.liveGeometry()).toEqual(before);
  expect(bitmaps[0].close).toHaveBeenCalledOnce();
  expect(isolatedSets[0].clear).toHaveBeenCalledOnce();
  expect(document.querySelector("[data-preview-frame]")).toBeNull();
});

it("decodes shared page bytes once and closes that bitmap once after both plates render", async () => {
  const bytes = new Uint8Array([1]);
  await preview({ master: starterMaster(), assets: {
    texture: { name: "art.png", bytes }, mask: { name: "mask.png", bytes },
  } }, 768, "rendered");
  expect(bitmaps).toHaveLength(1);
  expect(bitmaps[0].close).toHaveBeenCalledOnce();
  expect(backend.draw.mock.calls[0][2].images.texture).toBe(bitmaps[0]);
  expect(backend.draw.mock.calls[1][2].images.mask).toBe(bitmaps[0]);
});

it("returns an oversized preview intact and releases its uncached canvas only after its final consumer leaves", async () => {
  const snapshot = { master: starterMaster() };
  const signal = new AbortController().signal;
  const first = render.requestMasterPreview(snapshot, 6000, signal);
  const second = render.requestMasterPreview(snapshot, 6000, signal);
  try {
    const canvas = await first.promise;
    expect(await second.promise).toBe(canvas);
    expect(canvas.width).toBe(6000);
    expect(canvas.width * canvas.height).toBeGreaterThan(12_000_000);
    first.release();
    expect(canvas.width).toBe(6000);
    second.release();
    expect(canvas.width * canvas.height).toBe(0);
  } finally { first.release(); second.release(); }
});

it("releases cached raster backing stores after the final preview consumer leaves", async () => {
  vi.useFakeTimers();
  try {
    const canvas = await preview({ master: starterMaster() });
    expect(canvas.width).toBe(768);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
  } finally { vi.useRealTimers(); }
});
