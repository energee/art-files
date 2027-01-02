import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { paintInWorker, type PlateWorkerRequest, type PlateWorkerResponse } from "../src/three/plateWorker";
import type { PlacedLayer } from "../src/planLayers";
import { liveGeometry, setBleed } from "../src/layout";
import { labelFontCss } from "../src/fontCatalog";

const fontBytes = vi.hoisted(() => ({ regular: new Uint8Array([1]), semibold: new Uint8Array([2]), bold: new Uint8Array([3]) }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(),
  loadFonts: vi.fn(async () => fontBytes),
}));

const FONT = labelFontCss("poppins");
const text: PlacedLayer = {
  kind: "text", id: "name", text: "Starter", x: 10, y: 20, w: 60,
  size: 12, face: "semibold", tracking: 1, fill: "#000000", layer: "white", stroke: null, rotated: false,
};
const image: PlacedLayer = { kind: "image", id: "logo", asset: "logo", x: 0, y: 0, w: 20, h: 20 };
const bitmap = () => ({ width: 20, height: 20, close: vi.fn() }) as unknown as ImageBitmap;

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent<PlateWorkerResponse>) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminate = vi.fn();
  postMessage = vi.fn<(request: PlateWorkerRequest, transfer: Transferable[]) => void>();
  constructor() { FakeWorker.instances.push(this); }
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWorker.instances = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("OffscreenCanvas", class {});
  vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap()));
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ drawImage: vi.fn() }) }) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("leaves the existing frame alone when workers, proofing or the request are unavailable", async () => {
  const controller = new AbortController();
  controller.abort();
  expect(await paintInWorker([text], {}, FONT, 80, 50, false, controller.signal)).toBeNull();
  expect(await paintInWorker([text], { proof: { color: () => "#000000" } }, FONT, 80, 50, false, new AbortController().signal)).toBeNull();
  expect(await paintInWorker([text], { proofImages: {} }, FONT, 80, 50, false, new AbortController().signal)).toBeNull();
  vi.stubGlobal("Worker", undefined);
  expect(await paintInWorker([text], {}, FONT, 80, 50, false, new AbortController().signal)).toBeNull();
  expect(FakeWorker.instances).toHaveLength(0);
  expect(createImageBitmap).not.toHaveBeenCalled();
});

it("cancels a pending bitmap clone and closes its eventual result, never the source", async () => {
  let decoded!: (copy: ImageBitmap) => void;
  vi.stubGlobal("createImageBitmap", vi.fn(() => new Promise<ImageBitmap>((resolve) => { decoded = resolve; })));
  const original = bitmap(), copy = bitmap();
  const controller = new AbortController();
  const pending = paintInWorker([image], { images: { logo: original } }, FONT, 80, 50, false, controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  expect(await pending).toBeNull();
  decoded(copy);
  await vi.advanceTimersByTimeAsync(0);
  expect(copy.close).toHaveBeenCalledOnce();
  expect(original.close).not.toHaveBeenCalled();
  expect(FakeWorker.instances).toHaveLength(0);
});

it("terminates a painting worker on cancellation and ignores a late result", async () => {
  const controller = new AbortController();
  const pending = paintInWorker([text], {}, FONT, 80, 50, false, controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  const worker = FakeWorker.instances[0];
  controller.abort();
  expect(await pending).toBeNull();
  const late = bitmap();
  worker.onmessage!({ data: { art: late, mask: null } } as MessageEvent<PlateWorkerResponse>);
  expect(late.close).toHaveBeenCalledOnce();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds a worker which never replies", async () => {
  const pending = paintInWorker([text], {}, FONT, 80, 50, false, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await pending).toBeNull();
  expect(FakeWorker.instances[0].terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("falls back on worker message errors", async () => {
  const pending = paintInWorker([text], {}, FONT, 80, 50, false, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(0);
  FakeWorker.instances[0].onmessageerror!();
  expect(await pending).toBeNull();
  expect(FakeWorker.instances[0].terminate).toHaveBeenCalledOnce();
});

it("releases both partial output canvases when the mask upload fails", async () => {
  const canvases: { width: number; height: number }[] = [];
  vi.stubGlobal("document", { createElement: () => {
    const target = { width: 0, height: 0, getContext: () => ({
      drawImage() { if (canvases.length === 2) throw new Error("mask upload failed"); },
    }) };
    canvases.push(target);
    return target;
  } });
  const pending = paintInWorker([text], {}, FONT, 80, 50, true, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(0);
  const art = bitmap(), mask = bitmap();
  FakeWorker.instances[0].onmessage!({ data: { art, mask } } as MessageEvent<PlateWorkerResponse>);
  expect(await pending).toBeNull();
  expect(canvases.map(canvas => canvas.width * canvas.height)).toEqual([0, 0]);
  expect(art.close).toHaveBeenCalledOnce();
  expect(mask.close).toHaveBeenCalledOnce();
});

it("preserves aliased artwork IDs with one transferred clone and omits plates that cannot draw", async () => {
  const original = bitmap(), unused = bitmap(), copy = bitmap();
  vi.stubGlobal("createImageBitmap", vi.fn(async () => copy));
  const controller = new AbortController();
  const pending = paintInWorker([
    image, { ...image, id: "repeat", asset: "repeat" },
    { ...image, id: "white", asset: "white", printMask: { effect: "white", invert: false } },
    { kind: "page", id: "mask", role: "mask", asset: "mask", x: 0, y: 0, w: 20, h: 20 },
  ], { images: { logo: original, repeat: original, white: unused, mask: unused } },
  FONT, 80, 50, false, controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  const worker = FakeWorker.instances[0];
  const [request, transfers] = worker.postMessage.mock.calls[0];
  expect(request.images).toEqual({ logo: copy, repeat: copy });
  expect(transfers).toEqual([copy]);
  expect(createImageBitmap).toHaveBeenCalledExactlyOnceWith(original);
  controller.abort();
  expect(await pending).toBeNull();
  expect(original.close).not.toHaveBeenCalled();
  expect(unused.close).not.toHaveBeenCalled();
});

it("sends real face bytes and bleed, transfers only image copies and returns full-size plates", async () => {
  const original = bitmap(), copy = bitmap();
  vi.stubGlobal("createImageBitmap", vi.fn(async () => copy));
  const saved = liveGeometry().bleedIn;
  setBleed(0.2);
  try {
    const pending = paintInWorker([
      text, { ...text, id: "bold", face: "bold", fontFamily: "barlow-condensed" }, image,
    ], { images: { logo: original } }, FONT, 800, 500, true, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    const worker = FakeWorker.instances[0];
    const [request, transfers] = worker.postMessage.mock.calls[0];
    expect(request.fonts).toEqual([
      { css: FONT, weight: "600", bytes: fontBytes.semibold },
      { css: labelFontCss("barlow-condensed"), weight: "700", bytes: fontBytes.bold },
    ]);
    expect(request.bleedIn).toBe(0.2);
    expect(request.images.logo).toBe(copy);
    expect(transfers).toEqual([copy]);
    const art = bitmap(), mask = bitmap();
    worker.onmessage!({ data: { art, mask } } as MessageEvent<PlateWorkerResponse>);
    const result = await pending;
    expect(result?.art).toMatchObject({ width: 800, height: 500 });
    expect(result?.mask).toMatchObject({ width: 800, height: 500 });
    expect(art.close).toHaveBeenCalledOnce();
    expect(mask.close).toHaveBeenCalledOnce();
    expect(original.close).not.toHaveBeenCalled();
    expect(copy.close).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalledOnce();
  } finally {
    setBleed(saved);
  }
});
