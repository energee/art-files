// Paint visible plates, reclaim hidden ones and restore lost pixels.
// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PreviewCompare, type PreviewCompareHandle } from "../src/components/PreviewCompare";
import { drawPlate, type CanvasRenderSource } from "../src/canvas/draw";
import type { TextLayer } from "../src/model/layers";
import * as L from "../src/layout";
import { measure } from "./fixtures";

vi.mock("../src/canvas/draw", async (orig) => ({
  ...(await orig<typeof import("../src/canvas/draw")>()),
  drawPlate: vi.fn(),
}));


const GOLD = { fill: "#F3CD80", layer: "metallic" } as const;
const layer: TextLayer = {
  kind: "text", id: "t", name: "Title", enabled: true, anchor: "left", align: "left",
  x: 100, y: 50, size: 10, style: GOLD, lines: [{ text: "AB", ...GOLD }],
};
const source: CanvasRenderSource = {
  m: measure, planAssets: {}, drawAssets: {}, skip: new Set(), fontCss: "sans-serif",
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
const paintedModes = () => vi.mocked(drawPlate).mock.calls.map((c) => c[3]);

function mount() {
  const ref = createRef<PreviewCompareHandle>();
  act(() => {
    root.render(createElement(PreviewCompare, {
      ref, canvasRender: source, layers: [layer], editLayerOf: (l) => l, selected: [],
      onPick: vi.fn(), onEditText: vi.fn(), onEditUppercase: vi.fn(), onEditCommit: vi.fn(),
      onDrag: () => ({ x: null, y: null, dx: 0, dy: 0 }), onDragCancel: vi.fn(), onResize: vi.fn(),
      onEditSession: vi.fn(), cornerRadiusPct: 0, zoom: 1, bleedIn: L.SHIPPED_BLEED_IN, unit: "in",
    }));
  });
  return ref;
}

it("reuses the current art across split changes, recovers both plates and frees unused pixels", async () => {
  const ref = mount();
  await frame();
  const [art, mask] = container.querySelectorAll("canvas");
  expect(paintedModes()).toEqual(["art"]);
  expect(mask.width).toBe(0);

  vi.mocked(drawPlate).mockClear();
  act(() => ref.current!.showMask());
  await frame();
  expect(paintedModes()).toEqual(["mask"]);
  expect(mask.width).toBe(art.width);
  vi.mocked(drawPlate).mockClear();
  act(() => { art.dispatchEvent(new Event("contextrestored")); });
  expect(paintedModes()).toEqual(["art", "mask"]);

  vi.mocked(drawPlate).mockClear();
  act(() => ref.current!.showArt());
  await frame();
  expect(mask.width).toBe(0);
  expect(art.width).toBeGreaterThan(0);
  expect(paintedModes()).toEqual([]);
  act(() => root.render(null));
  expect(art.width).toBe(0);
});

it("paints a label opened while hidden and repaints the same source after visibility recovery", () => {
  let hidden = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.mocked(drawPlate).mockClear();
  mount();
  const art = container.querySelector<HTMLCanvasElement>('[data-preview-plate="art"]')!;
  expect(paintedModes()).toEqual(["art"]);
  expect(art.dataset.previewState).toBe("painted");
  const before = Number(art.dataset.previewFrame);
  vi.mocked(drawPlate).mockClear();
  hidden = false;
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(paintedModes()).toEqual(["art"]);
  expect(Number(art.dataset.previewFrame)).toBeGreaterThan(before);
  expect(art.dataset.previewState).toBe("painted");
});

it("does not report a failed recovery draw as a successful new frame", () => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  mount();
  const art = container.querySelector<HTMLCanvasElement>('[data-preview-plate="art"]')!;
  const before = art.dataset.previewFrame;
  vi.mocked(drawPlate).mockImplementationOnce(() => { throw new Error("Lost backing store"); });
  act(() => { art.dispatchEvent(new Event("contextrestored")); });
  expect(art.dataset.previewState).toBe("error");
  expect(art.dataset.previewFrame).toBe(before);
  act(() => { art.dispatchEvent(new Event("contextrestored")); });
  expect(art.dataset.previewState).toBe("painted");
  expect(Number(art.dataset.previewFrame)).toBeGreaterThan(Number(before));
});

it("resamples both visible plates when moving to a denser display and back at unchanged zoom", async () => {
  const queries = new Map<string, MediaQueryList>();
  const match = window.matchMedia.bind(window);
  vi.stubGlobal("matchMedia", (query: string) => {
    if (!queries.has(query)) queries.set(query, match(query));
    return queries.get(query)!;
  });
  vi.stubGlobal("devicePixelRatio", 1);
  const ref = mount();
  act(() => ref.current!.showMask());
  await frame();
  const widths = () => Array.from(container.querySelectorAll("canvas"), c => c.width);
  const initial = widths();
  expect(initial).toEqual([L.PREVIEW_MAX_W, L.PREVIEW_MAX_W]);
  for (const [from, to] of [[1, 2], [2, 1]]) {
    vi.stubGlobal("devicePixelRatio", to);
    act(() => { window.matchMedia(`(resolution: ${from}dppx)`).dispatchEvent(new Event("change")); });
    await frame();
    expect(widths()).toEqual(initial.map(width => width * to));
  }
});
