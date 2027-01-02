// render-source-dom.test.tsx — the preview's render source (useRenderSource):
// assembly is debounced, a success makes the preview ready and clears only
// its own error toast, a failure reports through that toast and flags
// assetsFailed (which hides the "rendering label…" spinner), a background
// tab drops its decoded source unless the shell keeps it (keepSource), a tab
// coming to the front assembles at once, and a kept tab coming back with
// unchanged inputs reuses its source without assembling.
// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

const loadLabelFaces = vi.fn();
vi.mock("../src/fonts", () => ({ importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined, loadLabelFaces: (...a: unknown[]) => loadLabelFaces(...a), labelFontCss: () => "" }));

const { useRenderSource } = await import("../src/useRenderSource");
import type { CustomFile } from "../src/assets/io";
import { drawPlate } from "../src/canvas/draw";

const raster = { a: { image: { kind: "png", bytes: new Uint8Array(1) }, name: "a.png", previewUrl: "", aspect: 1 } } as Record<string, CustomFile>;

beforeEach(() => { vi.useFakeTimers(); });

// Stable like App's memoized inputs, so only `active` changes between renders.
const noOverrides: never[] = [];
const pageArt = () => ({ texture: undefined, maskPng: undefined });

function mount(active = true, liveImages: Record<string, CustomFile> = {}, strict = false) {
  const assetError = { set: vi.fn(), clear: vi.fn() };
  let out!: ReturnType<typeof useRenderSource>;
  const Probe = (p: { active: boolean; keepSource: boolean }) => {
    out = useRenderSource({
      active: p.active, keepSource: p.keepSource, family: "poppins", fontOverrides: noOverrides, liveImages, texture: null, mask: null,
      bgOn: false, maskOn: false, guides: undefined, editSession: null,
      pageArt,
      planAssets: () => ({ custom: {} }), assetError,
    });
    return null;
  };
  const root = createRoot(document.createElement("div"));
  const rerender = (a: boolean, keepSource = false) => act(() => {
    const probe = createElement(Probe, { active: a, keepSource });
    root.render(strict ? createElement(StrictMode, null, probe) : probe);
  });
  rerender(active);
  /** Swaps the images for the next render, as an edit while hidden would. */
  const setImages = (next: Record<string, CustomFile>) => { liveImages = next; };
  return { get: () => out, assetError, rerender, setImages, root };
}

it.each([false, true])("assembles its first source immediately and clears its own error (StrictMode: %s)", async (strict) => {
  loadLabelFaces.mockResolvedValue({});
  const h = mount(true, {}, strict);
  expect(h.get().previewReady).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(h.get().previewReady).toBe(true);
  expect(h.get().assetsFailed).toBe(false);
  expect(h.assetError.clear).toHaveBeenCalled();
  h.rerender(false);
  expect(h.get().previewReady).toBe(false);
  act(() => h.root.unmount());
});

it("debounces asset edits after the initial source is ready", async () => {
  loadLabelFaces.mockResolvedValue({});
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ close: vi.fn() })));
  const h = mount();
  await act(() => vi.advanceTimersByTimeAsync(0));
  const source = h.get().canvasAssets;
  h.setImages(raster);
  h.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(149));
  expect(h.get().canvasAssets).toBe(source);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(h.get().canvasAssets).not.toBe(source);
  expect(h.get().previewReady).toBe(true);
  act(() => h.root.unmount());
});

it("reports a failed assembly", async () => {
  loadLabelFaces.mockRejectedValue(new Error("font gone"));
  const h = mount();
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(h.get().assetsFailed).toBe(true);
  expect(h.get().previewReady).toBe(false);
  expect(h.assetError.set).toHaveBeenCalledWith("font gone");
  act(() => h.root.unmount());
});

it("assembles at once when a tab comes to the front", async () => {
  loadLabelFaces.mockResolvedValue({});
  const h = mount(false);
  h.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(h.get().previewReady).toBe(true);
  act(() => h.root.unmount());
});

it("the last tab shown keeps its bitmaps, so going back decodes nothing and never unreadies", async () => {
  loadLabelFaces.mockResolvedValue({});
  const decode = vi.fn(async () => ({ close: vi.fn() }));
  vi.stubGlobal("createImageBitmap", decode);
  const h = mount(true, raster);
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(decode).toHaveBeenCalledTimes(1);
  h.rerender(false, true);
  expect(h.get().previewReady).toBe(true);
  h.rerender(true);
  expect(h.get().previewReady).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(decode).toHaveBeenCalledTimes(1);
  act(() => h.root.unmount());
});

it("parks large art for a quick switch, then drops its bitmap and decodes fresh pixels on return", async () => {
  loadLabelFaces.mockResolvedValue({});
  const decode = vi.fn(async () => ({ width: 2400, height: 1600, close: vi.fn() }));
  vi.stubGlobal("createImageBitmap", decode);
  const h = mount(true, raster);
  await act(() => vi.advanceTimersByTimeAsync(150));
  const first = await decode.mock.results[0].value;
  h.rerender(false, true);
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  h.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(h.get().canvasSource?.drawAssets.images?.a).toBe(first);
  expect(first.close).not.toHaveBeenCalled();
  h.rerender(false, true);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(first.close).toHaveBeenCalledOnce();
  expect(h.get().canvasSource).toBeNull();
  h.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(h.get().canvasSource?.drawAssets.images?.a).toBe(await decode.mock.results[1].value);
  act(() => h.root.unmount());
});

it("a kept tab coming back with unchanged inputs doesn't assemble again", async () => {
  loadLabelFaces.mockResolvedValue({});
  const decode = vi.fn(async () => ({ close: vi.fn() }));
  vi.stubGlobal("createImageBitmap", decode);
  const h = mount(true, raster);
  await act(() => vi.advanceTimersByTimeAsync(150));
  const source = h.get().canvasAssets;
  const loads = loadLabelFaces.mock.calls.length;
  h.rerender(false, true);
  h.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(loadLabelFaces.mock.calls.length).toBe(loads);
  expect(h.get().canvasAssets).toBe(source);
  expect(decode).toHaveBeenCalledTimes(1);
  act(() => h.root.unmount());
});

it("a kept tab whose inputs changed while hidden assembles at once on return", async () => {
  loadLabelFaces.mockResolvedValue({});
  const decode = vi.fn(async () => ({ close: vi.fn() }));
  vi.stubGlobal("createImageBitmap", decode);
  const h = mount(true, raster);
  await act(() => vi.advanceTimersByTimeAsync(150));
  h.rerender(false, true);
  h.setImages({ b: { ...raster.a, image: { kind: "png", bytes: new Uint8Array(2) } } });
  h.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(decode).toHaveBeenCalledTimes(2);
  act(() => h.root.unmount());
});

it("re-decodes after an overnight suspension even if background timers never ran", async () => {
  loadLabelFaces.mockResolvedValue({});
  const decode = vi.fn(async () => ({ close: vi.fn() }));
  vi.stubGlobal("createImageBitmap", decode);
  const h = mount(true, raster);
  await act(() => vi.advanceTimersByTimeAsync(150));
  const first = await decode.mock.results[0].value;
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(decode).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("blur"));
  vi.setSystemTime(Date.now() + 8 * 3600_000);
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(first.close).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(first.close).toHaveBeenCalledOnce();
  expect(h.get().canvasSource?.drawAssets.images?.a).toBe(await decode.mock.results[1].value);
  act(() => h.root.unmount());
});

it("defers a hidden graphics reset until visible and refreshes kept tabs only on activation", async () => {
  loadLabelFaces.mockResolvedValue({});
  const decode = vi.fn(async () => ({ close: vi.fn() }));
  vi.stubGlobal("createImageBitmap", decode);
  const h = mount(true, raster);
  await act(() => vi.advanceTimersByTimeAsync(150));
  h.rerender(false, true);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  document.body.dispatchEvent(new Event("contextrestored"));
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  hidden.mockRestore();
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(decode).toHaveBeenCalledOnce();
  h.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(decode).toHaveBeenCalledTimes(2);
  act(() => h.root.unmount());
});

it("keeps the displayed generation but releases new decodes when assembly fails", async () => {
  loadLabelFaces.mockResolvedValue({});
  const held = { width: 4, height: 2, close: vi.fn() };
  const unused = { width: 4, height: 2, close: vi.fn() };
  const decode = vi.fn().mockResolvedValueOnce(held).mockResolvedValueOnce(unused)
    .mockRejectedValueOnce(new Error("invalid image"));
  vi.stubGlobal("createImageBitmap", decode);
  const h = mount(true, raster);
  await act(() => vi.advanceTimersByTimeAsync(150));
  h.setImages({
    ...raster,
    c: { ...raster.a, image: { kind: "png", bytes: new Uint8Array([2]) } },
    bad: { ...raster.a, image: { kind: "png", bytes: new Uint8Array([3]) } },
  });
  h.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(h.get().canvasSource?.drawAssets.images?.a).toBe(held);
  expect(h.get().assetsFailed).toBe(true);
  expect(held.close).not.toHaveBeenCalled();
  expect(unused.close).toHaveBeenCalledOnce();
  act(() => h.root.unmount());
});

it("closes a cancelled generation's late decode while retaining the displayed generation", async () => {
  loadLabelFaces.mockResolvedValue({});
  const held = { close: vi.fn() };
  const late = { close: vi.fn() };
  // The project's ES2022 library does not include Promise.withResolvers.
  let finish!: (bitmap: typeof late) => void;
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValueOnce(held)
    .mockReturnValueOnce(new Promise<typeof late>((resolve) => { finish = resolve; })));
  const h = mount(true, raster);
  await act(() => vi.advanceTimersByTimeAsync(150));
  h.setImages({ ...raster, b: { ...raster.a, image: { kind: "png", bytes: new Uint8Array([2]) } } });
  h.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(150));
  h.rerender(false, true);
  await act(async () => { finish(late); });
  expect(held.close).not.toHaveBeenCalled();
  expect(late.close).toHaveBeenCalledOnce();
  expect(h.get().canvasSource?.drawAssets.images?.a).toBe(held);
  act(() => h.root.unmount());
});

it.each(["kept", "evicted", "closed"] as const)("releases derived scratch canvases for a %s tab", async (reason) => {
  loadLabelFaces.mockResolvedValue({});
  const bitmap = { width: 4, height: 2, close: vi.fn() };
  const decode = vi.fn(async () => bitmap);
  vi.stubGlobal("createImageBitmap", decode);
  const contexts = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return { canvas: this, setTransform() {}, translate() {}, fillRect() {}, drawImage() {} } as never;
  });
  const h = mount(true, raster);
  try {
    await act(() => vi.advanceTimersByTimeAsync(150));
    const source = h.get().canvasSource!;
    const plate = document.createElement("canvas");
    drawPlate(plate.getContext("2d")!, [{
      kind: "image", id: "a", asset: "a", x: 0, y: 0, w: 4, h: 2, tint: "#112233",
    }], source.drawAssets, "art", source.fontCss);
    const scratch = contexts.mock.contexts.find((canvas) => canvas !== plate) as HTMLCanvasElement;
    expect(scratch.width).toBe(4);
    if (reason === "closed") act(() => h.root.unmount());
    else h.rerender(false, reason === "kept");
    if (reason === "kept") {
      await act(() => vi.advanceTimersByTimeAsync(29_999));
      expect(scratch.width).toBe(4);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(bitmap.close).not.toHaveBeenCalled();
      h.rerender(true);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(decode).toHaveBeenCalledOnce();
      expect(h.get().canvasSource?.drawAssets.images?.a).toBe(bitmap);
    } else {
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(bitmap.close).toHaveBeenCalledOnce();
    }
    expect(scratch.width).toBe(0);
  } finally {
    if (reason !== "closed") act(() => h.root.unmount());
    contexts.mockRestore();
  }
});

it("bounds concurrent image decoders and stops queued decodes when its tab is evicted", async () => {
  loadLabelFaces.mockResolvedValue({});
  const late = { close: vi.fn() };
  let finish!: (bitmap: typeof late) => void;
  const decode = vi.fn(() => new Promise<typeof late>((resolve) => { finish = resolve; }));
  vi.stubGlobal("createImageBitmap", decode);
  const h = mount(true, {
    one: { ...raster.a, image: { kind: "png", bytes: new Uint8Array([1]) } },
    two: { ...raster.a, image: { kind: "png", bytes: new Uint8Array([2]) } },
    three: { ...raster.a, image: { kind: "png", bytes: new Uint8Array([3]) } },
  });
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(decode).toHaveBeenCalledOnce();
  h.rerender(false);
  await act(async () => { finish(late); });
  expect(late.close).toHaveBeenCalledOnce();
  expect(decode).toHaveBeenCalledOnce();
  expect(h.get().previewReady).toBe(false);
  act(() => h.root.unmount());
});

it("drops the kept source once another tab takes its place", async () => {
  loadLabelFaces.mockResolvedValue({});
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", async () => ({ close }));
  const h = mount(true, raster);
  await act(() => vi.advanceTimersByTimeAsync(150));
  h.rerender(false, true);
  expect(close).not.toHaveBeenCalled();
  h.rerender(false, false);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(h.get().previewReady).toBe(false);
  expect(close).toHaveBeenCalledTimes(1);
  act(() => h.root.unmount());
});
