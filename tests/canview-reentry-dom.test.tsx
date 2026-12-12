// canview-reentry-dom.test.tsx — CanView remounts on every 2D to 3D entry.
// Coming back to an unchanged label reuses the textures the last entry built,
// instead of redrawing both plates and re-classifying the mask (#733). A
// changed label still rebuilds. The scene and texture build are faked;
// happy-dom has no WebGL.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CanvasRenderSource } from "../src/canvas/draw";
import type { Layer } from "../src/model/layers";
import { measure } from "./fixtures";

const applied = vi.hoisted(() => [] as unknown[]);
const drawPlates = vi.hoisted(() => vi.fn(() => ({})));
const buildLabelTextures = vi.hoisted(() => vi.fn(async () => ({ id: Math.random() })));
vi.mock("../src/three/canScene", () => ({
  CanScene: class {
    onZoomChange?: unknown;
    applyTextures(tex: unknown) { applied.push(tex); }
    setZoom() {} setPan() {} resize() {} dispose() {} setMode() {} setCurve() {} setLight() {} setLabelOptions() {}
  },
}));
vi.mock("../src/three/labelTextures", () => ({ drawPlates, buildLabelTextures }));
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
  drawPlates.mockClear();
});
afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
});

/** One 2D to 3D entry: mount, let the debounced rebuild run, unmount. */
async function enter(layers: Layer[], source: CanvasRenderSource) {
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(CanView, {
      layers, source, bleedIn: 0.125, mode: "can", cornerRadiusPct: 0, edgeSoftnessPct: 0,
      curvePct: 0, lightDeg: 0, onRenderError: () => undefined,
    }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  await act(async () => { root.unmount(); });
}

it("reuses the last entry's textures when the label hasn't changed", async () => {
  const layers: Layer[] = [], source = newSource();
  await enter(layers, source);
  await enter(layers, source);
  expect(drawPlates).toHaveBeenCalledTimes(1);
  expect(applied).toHaveLength(2);
  expect(applied[1]).toBe(applied[0]);
});

it("rebuilds on entry when the label changed while in 2D", async () => {
  const source = newSource();
  await enter([], source);
  await enter([], source); // a new layers array: an edit happened
  expect(drawPlates).toHaveBeenCalledTimes(2);
  expect(applied[1]).not.toBe(applied[0]);
});
