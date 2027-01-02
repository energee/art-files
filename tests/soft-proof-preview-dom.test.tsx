// @vitest-environment happy-dom
// soft-proof-preview-dom.test.tsx — useSoftProof: conversion, caching,
// failures and the toolbar state.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { CanvasRenderSource } from "../src/canvas/draw";
import type { PrinterProfile } from "../src/icc";
import { PAGE_ART_ID } from "../src/model/layers";
import { notify } from "../src/notify";
import { readPrinterProfile } from "../src/printerProfiles";
import { useSoftProof, type ProofPreview } from "../src/useSoftProof";
import { measure } from "./fixtures";

vi.mock("../src/printerProfiles", () => ({ readPrinterProfile: vi.fn() }));
vi.mock("../src/notify", () => ({ notify: { error: vi.fn() } }));
vi.mock("../src/softProof", () => ({
  createSoftProof: ({ bytes }: { bytes: Uint8Array }) => ({
    color: () => bytes[0] === 1 ? "#113355" : "#224466",
    rgba: (pixels: Uint8ClampedArray) => { pixels[0] = bytes[0]; },
  }),
}));

const profile = { id: "one", name: "Press.icc" };
const original: CanvasRenderSource = {
  m: measure, planAssets: {}, drawAssets: {}, skip: new Set(), fontCss: "sans-serif",
};
let root: Root;
let result: ProofPreview;
function mount(source: CanvasRenderSource | null = original) {
  root = createRoot(document.createElement("div"));
  let active = true;
  let selected = profile.id;
  function Probe({ id }: { id: string }) {
    result = useSoftProof(source, active, id ? { ...profile, id } : undefined);
    return null;
  }
  const select = (id: string) => {
    selected = id;
    return act(() => { root.render(createElement(Probe, { id })); });
  };
  select(profile.id);
  return Object.assign(select, {
    setSource(next: CanvasRenderSource | null) { source = next; select(selected); },
    setActive(next: boolean) { active = next; select(selected); },
  });
}
async function toggle() {
  await act(async () => { result.toggle(); });
  await act(async () => { await vi.dynamicImportSettled(); });
}
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("keeps the decoded originals and mask untouched and reuses converted artwork when comparing", async () => {
  const texture = { width: 1, height: 1 } as ImageBitmap;
  const mask = { width: 1, height: 1 } as ImageBitmap;
  const images = { [PAGE_ART_ID.background]: texture, [PAGE_ART_ID.mask]: mask };
  const source = { ...original, drawAssets: { images } };
  const drawImage = vi.fn();
  const pixel = new Uint8ClampedArray([250, 21, 13, 99]);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage, getImageData: () => ({ data: pixel }), putImageData: vi.fn(),
  } as never);
  vi.mocked(readPrinterProfile).mockResolvedValue({ name: profile.name, bytes: new Uint8Array([1]) });
  const select = mount(source);
  expect(readPrinterProfile).not.toHaveBeenCalled();
  await toggle();
  const assets = result.canvasSource!.drawAssets;
  expect(assets.images).toBe(images);
  expect(assets.proofImages?.[PAGE_ART_ID.background]).toBeInstanceOf(HTMLCanvasElement);
  expect(assets.proofImages?.[PAGE_ART_ID.mask]).toBeUndefined();
  expect([...pixel]).toEqual([1, 21, 13, 99]);
  await toggle();
  expect(result.canvasSource).toBe(source);
  await toggle();
  expect(drawImage).toHaveBeenCalledTimes(1);
  select("");
  expect(result.enabled).toBe(false);
  expect(result.canvasSource).toBe(source);
});

it("cannot apply a late profile after replacing it with a different file of the same name", async () => {
  let finish!: (value: PrinterProfile) => void;
  vi.mocked(readPrinterProfile).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce({ name: profile.name, bytes: new Uint8Array([2]) });
  const select = mount();
  await toggle();
  expect(result.pending).toBe(true);
  expect(result.canvasSource).toBe(original);
  await select("two");
  await act(async () => { await vi.dynamicImportSettled(); });
  const color = () => result.canvasSource?.drawAssets.proof?.color("#00ff00");
  expect(color()).toBe("#224466");
  await act(async () => { finish({ name: profile.name, bytes: new Uint8Array([1]) }); });
  expect(color()).toBe("#224466");
  expect(result.pending).toBe(false);
});

it("returns to original colors on a missing profile and retries on the next click", async () => {
  vi.mocked(readPrinterProfile).mockRejectedValueOnce(new Error("missing"))
    .mockResolvedValueOnce({ name: profile.name, bytes: new Uint8Array([1]) });
  mount();
  await toggle();
  expect(result.enabled).toBe(false);
  expect(result.canvasSource).toBe(original);
  expect(notify.error).toHaveBeenCalledWith(expect.stringContaining("Showing original colors"));
  await toggle();
  expect(result.canvasSource?.drawAssets.proof?.color("#00ff00")).toBe("#113355");
});

// Review #858 useSoftProof.ts:117: with no render source (its assets failed
// to load) there is nothing to convert, so no spinner.
it("is not pending without a render source", async () => {
  vi.mocked(readPrinterProfile).mockResolvedValue({ name: profile.name, bytes: new Uint8Array([1]) });
  mount(null);
  await toggle();
  expect(result.enabled).toBe(true);
  expect(result.pending).toBe(false);
});

it("retires replaced and evicted proof images without clearing shared committed canvases", async () => {
  const shared = { width: 2, height: 1 } as ImageBitmap;
  const replaced = { width: 2, height: 1 } as ImageBitmap;
  const next = { width: 2, height: 1 } as ImageBitmap;
  vi.mocked(readPrinterProfile).mockResolvedValue({ name: profile.name, bytes: new Uint8Array([1]) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(8) }), putImageData() {},
  } as never);
  const select = mount({ ...original, drawAssets: { images: { shared, replaced } } });
  await toggle();
  const first = result.canvasSource!.drawAssets.proofImages!;
  const sharedCanvas = first.shared as HTMLCanvasElement;
  const replacedCanvas = first.replaced as HTMLCanvasElement;
  select.setSource({ ...original, drawAssets: { images: { shared, replaced: next } } });
  await act(async () => {});
  const second = result.canvasSource!.drawAssets.proofImages!;
  expect(second.shared).toBe(sharedCanvas);
  expect(sharedCanvas.width).toBe(2);
  expect(replacedCanvas.width).toBe(0);
  const nextCanvas = second.replaced as HTMLCanvasElement;
  expect(nextCanvas.width).toBe(2);
  select.setSource(null);
  expect(sharedCanvas.width).toBe(0);
  expect(nextCanvas.width).toBe(0);
});

it("keeps brief tab switches cheap but releases idle proof backing stores and rebuilds on return", async () => {
  const bitmap = { width: 2, height: 1 } as ImageBitmap;
  vi.mocked(readPrinterProfile).mockResolvedValue({ name: profile.name, bytes: new Uint8Array([1]) });
  const draw = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: draw, getImageData: () => ({ data: new Uint8ClampedArray(8) }), putImageData() {},
  } as never);
  const select = mount({ ...original, drawAssets: { images: { image: bitmap } } });
  await toggle();
  const first = result.canvasSource!.drawAssets.proofImages!.image as HTMLCanvasElement;
  vi.useFakeTimers();
  try {
    select.setActive(false);
    await act(() => vi.advanceTimersByTimeAsync(29_999));
    expect(first.width).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(first.width).toBe(0);
    select.setActive(true);
    await act(async () => {});
    const second = result.canvasSource!.drawAssets.proofImages!.image as HTMLCanvasElement;
    expect(second).not.toBe(first);
    expect(second.width).toBe(2);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(readPrinterProfile).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("releases an interrupted proof conversion without committing a cancelled canvas", async () => {
  vi.mocked(readPrinterProfile).mockResolvedValue({ name: profile.name, bytes: new Uint8Array([1]) });
  const select = mount();
  await toggle(); // Load the transform without an image or a conversion timer.
  await toggle();
  const canvases: HTMLCanvasElement[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    canvases.push(this);
    return { drawImage() {}, getImageData: vi.fn(), putImageData() {} } as never;
  });
  select.setSource({ ...original, drawAssets: { images: { image: { width: 16, height: 8192 } as ImageBitmap } } });
  vi.useFakeTimers();
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now += 9);
  try {
    await act(async () => { result.toggle(); });
    expect(canvases).toHaveLength(1);
    expect(canvases[0].width).toBe(16);
    await act(async () => { result.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(canvases[0].width * canvases[0].height).toBe(0);
    expect(result.canvasSource!.drawAssets.proofImages).toBeUndefined();
  } finally { vi.useRealTimers(); }
});

it("releases partial proof conversions when a later raster fails", async () => {
  const canvases: HTMLCanvasElement[] = [];
  vi.mocked(readPrinterProfile).mockResolvedValue({ name: profile.name, bytes: new Uint8Array([1]) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    canvases.push(this);
    return {
      drawImage() {},
      getImageData() {
        if (canvases.length === 2) throw new Error("Readback failed");
        return { data: new Uint8ClampedArray(8) };
      },
      putImageData() {},
    } as never;
  });
  mount({ ...original, drawAssets: { images: {
    one: { width: 2, height: 1 } as ImageBitmap, two: { width: 2, height: 1 } as ImageBitmap,
  } } });
  await toggle();
  expect(result.enabled).toBe(false);
  expect(canvases).toHaveLength(2);
  expect(canvases.map((canvas) => canvas.width * canvas.height)).toEqual([0, 0]);
});

// Returning to a tab reuses its profile and converted artwork.
it("keeps the proof cache across a tab switch", async () => {
  vi.mocked(readPrinterProfile).mockResolvedValue({ name: profile.name, bytes: new Uint8Array([1]) });
  root = createRoot(document.createElement("div"));
  function Probe({ active }: { active: boolean }) {
    result = useSoftProof(original, active, profile);
    return null;
  }
  const show = (active: boolean) => act(async () => { root.render(createElement(Probe, { active })); });
  await show(true);
  await toggle();
  const proofed = result.canvasSource;
  await show(false);
  await show(true);
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(readPrinterProfile).toHaveBeenCalledTimes(1);
  expect(result.pending).toBe(false);
  expect(result.canvasSource?.drawAssets).toBe(proofed?.drawAssets);
});
