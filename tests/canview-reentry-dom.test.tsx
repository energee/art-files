// canview-reentry-dom.test.tsx — a short visit to 2D keeps the scene.
// Eviction releases its CPU plates too; an unchanged label rebuilds on the next
// entry instead of retaining full-size rasters indefinitely. A
// changed label also rebuilds. The scene and texture build are faked;
// happy-dom has no WebGL.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CanvasRenderSource } from "../src/canvas/draw";
import type { Layer } from "../src/model/layers";
import { measure } from "./fixtures";

const applied = vi.hoisted(() => [] as unknown[]);
const lifetime = vi.hoisted(() => ({ created: vi.fn(), dispose: vi.fn(), pause: vi.fn(() => true), pan: vi.fn() }));
const buildLabelTextures = vi.hoisted(() => vi.fn(() => ({})));
const releaseLabelTextures = vi.hoisted(() => vi.fn());
const active = vi.hoisted(() => ({ scene: null as { onDraw?: (zoom: number) => void } | null }));
vi.mock("../src/three/canScene", () => ({
  CanScene: class {
    onZoomChange?: unknown;
    applyTextures(tex: unknown) { applied.push(tex); }
    onDraw?: (zoom: number) => void;
    constructor() { lifetime.created(); active.scene = this; }
    pause = lifetime.pause;
    dispose = lifetime.dispose;
    setPan = lifetime.pan;
    setZoom() {} resize() {} setMode() {} setCurve() {} setLight() {} setLabelOptions() {}
  },
}));
vi.mock("../src/three/labelTextures", () => ({ buildLabelTextures, releaseLabelTextures }));
vi.mock("../src/planLayers", () => ({ planLayers: () => [] }));
import { CanView } from "../src/components/CanView";

const newSource = (): CanvasRenderSource => ({
  m: measure, planAssets: {}, drawAssets: {}, skip: new Set(), fontCss: "sans-serif",
});

let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  container = document.createElement("div");
  document.body.appendChild(container);
  applied.length = 0;
  vi.useFakeTimers();
  buildLabelTextures.mockClear();
  releaseLabelTextures.mockClear();
  for (const fn of Object.values(lifetime)) fn.mockClear();
});
afterEach(() => {
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["flat", "can"] as const)("starts %s immediately and coalesces edits", async (mode) => {
  const root = createRoot(container);
  const source = newSource();
  const show = () => act(() => root.render(createElement(CanView, {
    layers: [], source, bleedIn: 0.125, mode, cornerRadiusPct: 0, edgeSoftnessPct: 0,
    curvePct: 0, lightDeg: 0, onRenderError: () => undefined,
  })));
  try {
    show();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(buildLabelTextures).toHaveBeenCalledTimes(1);
    show();
    await act(() => vi.advanceTimersByTimeAsync(100));
    show();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(applied).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(applied).toHaveLength(2);
  } finally {
    act(() => root.unmount());
  }
});

it("prepares without claiming 2D feedback, then promotes the same scene and art", async () => {
  const root = createRoot(container);
  const source = newSource();
  const layers: Layer[] = [];
  const onRenderError = vi.fn();
  const show = (visible: boolean) => act(() => root.render(createElement(CanView, {
    layers, source, bleedIn: 0.125, mode: visible ? "flat" : null, prepare: visible ? null : "flat",
    cornerRadiusPct: 0, edgeSoftnessPct: 0, curvePct: 0, lightDeg: 0, onRenderError,
    initialView: { zoom: 2, pan: { x: 0.1, y: 0 } },
  })));
  try {
    show(false);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(applied).toHaveLength(1);
    expect(onRenderError).not.toHaveBeenCalled();
    expect(lifetime.pan).not.toHaveBeenCalled();
    expect(container.querySelector("[role=region]")!.closest("[inert]")).not.toBeNull();
    show(true);
    expect(lifetime.pan).toHaveBeenCalledWith({ x: 0.1, y: 0 });
    expect(lifetime.created).toHaveBeenCalledTimes(1);
    expect(buildLabelTextures).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[role=region]")!.closest("[inert]")).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

function editor() {
  const root = createRoot(container);
  const source = newSource();
  const original: Layer[] = [];
  return {
    async show(mode: "can" | "flat" | null, layers = original, x = 0) {
      act(() => root.render(createElement(CanView, {
        layers, source, bleedIn: 0.125, mode, cornerRadiusPct: 0, edgeSoftnessPct: 0,
        curvePct: 0, lightDeg: 0, onRenderError: () => undefined, initialView: { zoom: 2, pan: { x, y: 0 } },
      })));
      await act(() => vi.advanceTimersByTimeAsync(0));
    },
    close() { act(() => root.unmount()); },
  };
}

it("reuses one scene on a short 2D visit, carries the new pan, then releases it on idle", async () => {
  const view = editor();
  try {
    await view.show("flat");
    await view.show(null);
    expect(container.querySelector("[role=region]")!.closest("[hidden]")).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(29_999));
    await view.show("can", undefined, 0.2);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(lifetime.pan).toHaveBeenLastCalledWith({ x: 0.2, y: 0 });
    expect(lifetime.created).toHaveBeenCalledTimes(1);
    expect(lifetime.dispose).not.toHaveBeenCalled();
    expect(buildLabelTextures).toHaveBeenCalledTimes(1);
    expect(releaseLabelTextures.mock.calls.every(([previous, next]) => previous === null || previous === next)).toBe(true);
    await view.show(null);
    const parkedTextures = applied.at(-1);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(lifetime.dispose).toHaveBeenCalledTimes(1);
    expect(releaseLabelTextures).toHaveBeenLastCalledWith(parkedTextures);
    await view.show("flat");
    expect(lifetime.created).toHaveBeenCalledTimes(2);
    expect(buildLabelTextures).toHaveBeenCalledTimes(2);
    const lastBuild = buildLabelTextures.mock.calls.at(-1) as unknown[];
    expect(lastBuild[3]).toBeNull();
  } finally {
    view.close();
  }
  expect(lifetime.dispose).toHaveBeenCalledTimes(2);
  expect(releaseLabelTextures).toHaveBeenLastCalledWith(applied.at(-1));
});

it("drops stale textures on a 2D edit, rebuilds on return and frees the replacement when closed", async () => {
  const view = editor();
  await view.show("can");
  await view.show(null);
  const edited: Layer[] = [];
  await view.show(null, edited);
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(applied).toHaveLength(1);
  expect(releaseLabelTextures).toHaveBeenLastCalledWith(applied[0]);
  expect(lifetime.dispose).toHaveBeenCalledTimes(1);
  await view.show("can", edited);
  expect(applied).toHaveLength(2);
  expect(applied[1]).not.toBe(applied[0]);
  await view.show(null, edited);
  view.close();
  expect(releaseLabelTextures).toHaveBeenLastCalledWith(applied[1]);
  expect(lifetime.dispose).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(lifetime.dispose).toHaveBeenCalledTimes(2);
});

it.each(["idle", "zoom", "park", "edit"] as const)("only refines the current first frame on %s", async action => {
  vi.stubGlobal("requestIdleCallback", undefined);
  const view = editor();
  const detail = document.createElement("canvas");
  const refine = vi.fn(() => ({ art: detail, mask: null }));
  const draft = { art: document.createElement("canvas"), detail: { finish: refine, plan: [], width: 300, height: 150 }, mask: null };
  buildLabelTextures.mockReturnValueOnce(draft);
  try {
    await view.show("flat");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(refine).not.toHaveBeenCalled();
    active.scene!.onDraw!(1);
    if (action === "zoom") {
      active.scene!.onDraw!(1.5);
      expect(applied.at(-1)).toEqual({ art: detail, mask: null });
    }
    if (action === "park") await view.show(null);
    if (action === "edit") await view.show("flat", []);
    await act(() => vi.advanceTimersByTimeAsync(100));
    if (action === "park" || action === "edit") {
      expect(refine).not.toHaveBeenCalled();
      expect(applied).toEqual([draft]);
    } else {
      expect(refine).toHaveBeenCalledTimes(1);
      await view.show(null);
      await view.show("can");
      expect(applied.at(-1)).toEqual({ art: detail, mask: null });
      active.scene!.onDraw?.(1);
      expect(refine).toHaveBeenCalledTimes(1);
    }
  } finally {
    view.close();
  }
});

it("discards an incomplete scene instead of retaining a failed asset load", async () => {
  const view = editor();
  lifetime.pause.mockReturnValueOnce(false);
  try {
    await view.show("flat");
    await view.show(null);
    expect(lifetime.dispose).toHaveBeenCalledTimes(1);
    expect(releaseLabelTextures).toHaveBeenLastCalledWith(applied[0]);
    await view.show("flat");
    expect(lifetime.created).toHaveBeenCalledTimes(2);
    expect(buildLabelTextures).toHaveBeenCalledTimes(2);
  } finally {
    view.close();
  }
});

/** One 2D to 3D entry, without waiting for the edit debounce. */
async function enter(layers: Layer[], source: CanvasRenderSource) {
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(CanView, {
      layers, source, bleedIn: 0.125, mode: "can", cornerRadiusPct: 0, edgeSoftnessPct: 0,
      curvePct: 0, lightDeg: 0, onRenderError: () => undefined,
    }));
  });
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(async () => { root.unmount(); });
}

it("does not borrow a previous mounted view's plates, even for unchanged inputs", async () => {
  const layers: Layer[] = [], source = newSource();
  await enter(layers, source);
  await enter(layers, source);
  expect(buildLabelTextures).toHaveBeenCalledTimes(2);
  expect(buildLabelTextures.mock.calls.map((call) => (call as unknown[])[3])).toEqual([null, null]);
  expect(applied).toHaveLength(2);
  expect(applied[1]).not.toBe(applied[0]);
});

it("rebuilds on entry when the label changed while in 2D", async () => {
  const source = newSource();
  await enter([], source);
  await enter([], source); // a new layers array: an edit happened
  expect(buildLabelTextures).toHaveBeenCalledTimes(2);
  expect(applied[1]).not.toBe(applied[0]);
});
