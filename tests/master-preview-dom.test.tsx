// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MasterPreviewMode, MasterSnapshot } from "../src/components/masterPreviewRender";
import { starterMaster } from "../src/model/starterLayers";

const rendering = vi.hoisted(() => ({ requests: [] as {
  snapshot: MasterSnapshot; edge: number; mode: MasterPreviewMode; signal: AbortSignal; release: () => void;
  resolve: (value: HTMLCanvasElement) => void; reject: (error: Error) => void;
}[] }));
vi.mock("../src/components/masterPreviewRender", () => ({
  requestMasterPreview: (snapshot: MasterSnapshot, edge: number, signal: AbortSignal, mode: MasterPreviewMode = "label") => {
    let resolve!: (value: HTMLCanvasElement) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<HTMLCanvasElement>((yes, no) => { resolve = yes; reject = no; });
    const release = vi.fn();
    rendering.requests.push({ snapshot, edge, mode, signal, release, resolve, reject });
    return { promise, release };
  },
}));
import { MasterPreview, MasterComparison } from "../src/components/MasterPreview";

let root: Root;
let container: HTMLDivElement;
const intersections = new Set<(visible: boolean) => void>();
function intersect(visible: boolean) {
  for (const callback of intersections) callback(visible);
}
const paint = vi.fn();
beforeEach(() => {
  rendering.requests.length = 0;
  intersections.clear();
  paint.mockClear();
  vi.stubGlobal("IntersectionObserver", class {
    private callback: (visible: boolean) => void;
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      this.callback = (visible) => callback([{ isIntersecting: visible }]);
      intersections.add(this.callback);
    }
    observe() {}
    disconnect() { intersections.delete(this.callback); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: paint,
    createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    getImageData: (_x: number, _y: number, width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: vi.fn(),
  } as never);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function finished(width: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = 200;
  return canvas;
}

it("does not decode offscreen thumbnails, then releases their display backing store when hidden", async () => {
  await act(async () => root.render(<MasterPreview master={starterMaster()} alt="Library artwork" />));
  expect(rendering.requests).toHaveLength(0);
  await act(async () => intersect(true));
  const request = rendering.requests[0];
  expect(request.mode).toBe("label");
  await act(async () => request.resolve(finished(600)));
  const canvas = container.querySelector("canvas")!;
  expect(canvas.hidden).toBe(false);
  expect(canvas.getAttribute("aria-label")).toBe("Library artwork");
  expect(canvas.width).toBe(600);
  await act(async () => intersect(false));
  expect(request.signal.aborted).toBe(true);
  expect(request.release).toHaveBeenCalledOnce();
  expect(canvas.width).toBe(0);
  expect(canvas.hidden).toBe(true);
});

it("ignores a slow old snapshot after the selected master changes", async () => {
  const master = starterMaster();
  await act(async () => root.render(<MasterPreview master={master} alt="Selected artwork" />));
  await act(async () => intersect(true));
  const first = rendering.requests[0];
  const changed = { ...master, name: "Changed" };
  await act(async () => root.render(<MasterPreview master={changed} alt="Selected artwork" />));
  const second = rendering.requests[1];
  await act(async () => second.resolve(finished(700)));
  await act(async () => first.resolve(finished(300)));
  expect(container.querySelector("canvas")!.width).toBe(700);
  expect(paint).toHaveBeenCalledTimes(1);
  expect(first.signal.aborted).toBe(true);
});

it("replaces a failed preview with an accessible unavailable message, not old artwork", async () => {
  const master = starterMaster();
  await act(async () => root.render(<MasterPreview master={master} alt="Artwork" />));
  await act(async () => intersect(true));
  await act(async () => rendering.requests[0].resolve(finished(600)));
  await act(async () => root.render(<MasterPreview master={{ ...master }} alt="Artwork" />));
  expect(container.querySelector("canvas")!.hidden).toBe(true);
  await act(async () => rendering.requests[1].reject(new Error("Damaged font")));
  expect(container.querySelector('[role="status"]')!.textContent).toBe("Preview unavailable");
  expect(container.querySelector("canvas")!.hidden).toBe(true);
  expect(container.firstElementChild!.getAttribute("aria-busy")).toBe("false");
});

it("inspects revisions inline, releases smaller frames and returns keyboard focus without another dialog", async () => {
  const before = { master: starterMaster() };
  const after = { master: { ...before.master, name: "Revision" } };
  await act(async () => root.render(<MasterComparison before={before} after={after} inlineInspect />));
  await act(async () => intersect(true));
  const smaller = rendering.requests.slice();
  await act(async () => smaller.forEach((request) => request.resolve(finished(600))));
  const inspect = [...container.querySelectorAll("button")].find((button) => button.textContent === "Inspect comparison")!;
  await act(async () => inspect.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(container.querySelector('section[aria-label="Master comparison"]'));
  expect(smaller.every((request) => request.signal.aborted)).toBe(true);
  const enlarged = rendering.requests.slice(-2);
  await act(async () => enlarged.forEach((request) => request.resolve(finished(1600))));
  expect([...container.querySelectorAll("canvas")].map((canvas) => canvas.width)).toEqual([1600, 1600]);
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.activeElement).toBe(inspect);
  expect(inspect.textContent).toBe("Inspect comparison");
  expect(enlarged.every((request) => request.signal.aborted)).toBe(true);
  await act(async () => rendering.requests.slice(-2).forEach((request) => request.resolve(finished(600))));
  expect([...container.querySelectorAll("canvas")].map((canvas) => canvas.width)).toEqual([600, 600]);
});

it("changes both comparison sides together and discards late frames from a previous mode", async () => {
  const before = { master: starterMaster() };
  const after = { master: starterMaster() };
  await act(async () => root.render(<MasterComparison before={before} after={after} />));
  await act(async () => intersect(true));
  const label = rendering.requests.slice();
  await act(async () => label.forEach((request) => request.resolve(finished(600))));
  const group = container.querySelector('[aria-label="Comparison view"]')!;
  const mask = [...group.querySelectorAll("button")].find((button) => button.textContent === "Mask")!;
  await act(async () => mask.click());
  const masked = rendering.requests.slice(2);
  expect(masked.map((request) => [request.snapshot.master, request.mode])).toEqual([
    [before.master, "mask"], [after.master, "mask"],
  ]);
  expect([...container.querySelectorAll("canvas")].every((canvas) => canvas.hidden && canvas.width === 0)).toBe(true);
  expect(label.every((request) => request.signal.aborted)).toBe(true);
  const rendered = [...group.querySelectorAll("button")].find((button) => button.textContent === "Rendered")!;
  await act(async () => rendered.click());
  const foil = rendering.requests.slice(4);
  expect(foil.map((request) => request.mode)).toEqual(["rendered", "rendered"]);
  await act(async () => foil.forEach((request) => request.resolve(finished(700))));
  await act(async () => masked.forEach((request) => request.resolve(finished(300))));
  expect([...container.querySelectorAll("canvas")].map((canvas) => canvas.width)).toEqual([700, 700]);
  expect(masked.every((request) => request.signal.aborted)).toBe(true);
  expect(label.concat(masked).every((request) => vi.mocked(request.release).mock.calls.length === 1)).toBe(true);
  expect(rendered.getAttribute("aria-pressed")).toBe("true");
});

it("shares the selected mode with the inspector, zoom and replacement comparison snapshots", async () => {
  const before = { master: starterMaster() };
  const after = { master: starterMaster() };
  await act(async () => root.render(<MasterComparison before={before} after={after} />));
  await act(async () => intersect(true));
  const mask = [...container.querySelectorAll("button")].find((button) => button.textContent === "Mask")!;
  await act(async () => mask.click());
  const inspect = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Inspect comparison"))!;
  await act(async () => inspect.click());
  await act(async () => intersect(true));
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(rendering.requests.slice(-2).map((request) => [request.edge, request.mode])).toEqual([[1600, "mask"], [1600, "mask"]]);
  expect([...dialog.querySelectorAll("button")].find((button) => button.textContent === "Mask")!.getAttribute("aria-pressed")).toBe("true");
  const enlarge = [...dialog.querySelectorAll("button")].find((button) => button.textContent?.includes("Enlarge comparison"))!;
  await act(async () => enlarge.click());
  const rendered = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Rendered")!;
  await act(async () => rendered.click());
  expect(rendering.requests.slice(-4).map((request) => [request.edge, request.mode])).toEqual([
    [768, "rendered"], [768, "rendered"], [1600, "rendered"], [1600, "rendered"],
  ]);
  expect([...container.querySelectorAll("button")].find((button) => button.textContent === "Rendered")!.getAttribute("aria-pressed")).toBe("true");
  expect(enlarge.getAttribute("aria-pressed")).toBe("true");
  const old = rendering.requests.slice(-4);
  const replacement = { master: starterMaster() };
  await act(async () => root.render(<MasterComparison before={replacement} after={replacement} />));
  expect(old.every((request) => request.signal.aborted)).toBe(true);
  expect(rendering.requests.slice(-4).every((request) => request.mode === "rendered" && request.snapshot.master === replacement.master)).toBe(true);
  await act(async () => rendering.requests.slice(-4).forEach((request) => request.resolve(finished(900))));
  await act(async () => old.forEach((request) => request.resolve(finished(200))));
  expect([...document.querySelectorAll("canvas")].map((canvas) => canvas.width)).toEqual([900, 900, 900, 900]);
  const close = dialog.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!;
  await act(async () => close.click());
  expect(rendering.requests.slice(-2).every((request) => request.signal.aborted)).toBe(true);
  expect([...container.querySelectorAll("canvas")].map((canvas) => canvas.width)).toEqual([900, 900]);
});

it("labels both comparison panels and offers a larger accessible inspection dialog", async () => {
  const master = starterMaster();
  await act(async () => root.render(<MasterComparison before={{ master }} after={{ master: { ...master } }} />));
  expect([...container.querySelectorAll("figcaption")].map((el) => el.textContent)).toEqual(["Before", "After"]);
  const inspect = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Inspect comparison"))!;
  await act(async () => inspect.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Master comparison");
  expect(dialog.querySelector('[aria-label="Comparison artwork: Before"]')).not.toBeNull();
  const enlarge = [...dialog.querySelectorAll("button")].find((button) => button.textContent?.includes("Enlarge comparison"))!;
  await act(async () => enlarge.click());
  expect(enlarge.getAttribute("aria-pressed")).toBe("true");
  expect(enlarge.textContent).toContain("Fit comparison");
  const close = dialog.querySelector<HTMLButtonElement>('[data-slot="dialog-footer"] button')!;
  expect(close.textContent?.trim()).toBe("Close");
  await act(async () => close.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const fit = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Fit comparison")!;
  expect(fit.getAttribute("aria-pressed")).toBe("true");
});

it("gates readiness on both displayed current frames, never a partially loaded or obsolete pair", async () => {
  const onReady = vi.fn();
  const before = { master: starterMaster() };
  const after = { master: starterMaster() };
  await act(async () => root.render(<MasterComparison before={before} after={after} onReady={onReady} />));
  await act(async () => intersect(true));
  const initial = rendering.requests.slice();
  await act(async () => initial[0].resolve(finished(400)));
  expect(onReady).not.toHaveBeenCalledWith(true);
  expect([...container.querySelectorAll("canvas")].every((canvas) => canvas.hidden)).toBe(true);
  await act(async () => initial[1].resolve(finished(600)));
  expect(onReady).toHaveBeenLastCalledWith(true);
  expect([...container.querySelectorAll("canvas")].map((canvas) => [canvas.hidden, canvas.width])).toEqual([[false, 600], [false, 600]]);
  const replacement = { master: starterMaster() };
  await act(async () => root.render(<MasterComparison before={replacement} after={after} onReady={onReady} />));
  expect(onReady).toHaveBeenLastCalledWith(false);
  const pending = rendering.requests.slice(-2);
  await act(async () => pending[0].resolve(finished(300)));
  await act(async () => pending[1].reject(new Error("Missing image")));
  expect(onReady).toHaveBeenLastCalledWith(false);
  expect([...container.querySelectorAll('[role="status"]')].map((element) => element.textContent)).toEqual(["Preview unavailable", "Preview unavailable"]);
  expect([...container.querySelectorAll("canvas")].every((canvas) => canvas.hidden && canvas.width === 0)).toBe(true);
});

it("keeps the first copied frame when the renderer evicts its cache before the second frame settles", async () => {
  const before = { master: starterMaster() };
  const after = { master: starterMaster() };
  const onReady = vi.fn();
  await act(async () => root.render(<MasterComparison before={before} after={after} onReady={onReady} />));
  await act(async () => intersect(true));
  const source = finished(600);
  await act(async () => rendering.requests[0].resolve(source));
  source.width = source.height = 0;
  await act(async () => rendering.requests[1].resolve(finished(600)));
  expect(onReady).toHaveBeenLastCalledWith(true);
  expect([...container.querySelectorAll("canvas")].map((canvas) => [canvas.hidden, canvas.width])).toEqual([[false, 600], [false, 600]]);
});

it("does not mistake a missing raster or unavailable canvas for identical artwork", async () => {
  const before = { master: starterMaster() };
  const after = { master: starterMaster() };
  const onReady = vi.fn();
  await act(async () => root.render(<MasterComparison before={before} after={after} onReady={onReady} />));
  await act(async () => intersect(true));
  await act(async () => rendering.requests.forEach((request) => request.resolve(finished(0))));
  expect(container.textContent).toContain("Preview unavailable");
  expect(onReady).not.toHaveBeenCalledWith(true);
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
  await act(async () => root.render(<MasterComparison before={{ master: starterMaster() }} after={after} onReady={onReady} />));
  await act(async () => rendering.requests.slice(-2).forEach((request) => request.resolve(finished(300))));
  expect(container.textContent).toContain("Preview unavailable");
  expect(onReady).not.toHaveBeenCalledWith(true);
});

it("reuses the loaded pair for difference and wipe, releasing the difference backing store on exit", async () => {
  const snapshot = { master: starterMaster() };
  await act(async () => root.render(<MasterComparison before={snapshot} after={snapshot} />));
  await act(async () => intersect(true));
  await act(async () => rendering.requests.forEach((request) => request.resolve(finished(2))));
  const difference = [...container.querySelectorAll("button")].find((button) => button.textContent === "Difference overlay")!;
  await act(async () => difference.click());
  expect(container.textContent).toContain("No pixel differences");
  const overlay = container.querySelector<HTMLCanvasElement>('canvas[aria-label="Difference overlay"]')!;
  expect(overlay.hidden).toBe(false);
  const wipe = [...container.querySelectorAll("button")].find((button) => button.textContent === "Wipe")!;
  await act(async () => wipe.click());
  expect(overlay.width).toBe(0);
  expect(rendering.requests).toHaveLength(2);
  const slider = container.querySelector<HTMLInputElement>('input[aria-label="Wipe position"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(slider, "25");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    slider.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(slider.getAttribute("aria-valuetext")).toBe("Before 25% / After 75%");
  expect(container.querySelector('canvas[aria-label="After"]')!.parentElement!.parentElement!.style.clipPath).toBe("inset(0 0 0 25%)");
  await act(async () => difference.click());
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
  const side = [...container.querySelectorAll("button")].find((button) => button.textContent === "Side by side")!;
  await act(async () => side.click());
  await act(async () => difference.click());
  expect(container.textContent).toContain("Pixel comparison unavailable");
  expect(container.textContent).not.toContain("No pixel differences");
});

it("synchronizes mouse drag and two-finger pinch while preserving ordinary keyboard slider control", async () => {
  const snapshot = { master: starterMaster() };
  await act(async () => root.render(<MasterComparison before={snapshot} after={snapshot} />));
  const viewport = container.querySelector<HTMLElement>('[aria-label="Comparison artwork: Before"]')!;
  Object.defineProperty(viewport, "clientWidth", { value: 200 });
  Object.defineProperty(viewport, "clientHeight", { value: 200 });
  viewport.setPointerCapture = vi.fn();
  viewport.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200, toJSON() {} });
  const enlarge = [...container.querySelectorAll("button")].find((button) => button.textContent === "Enlarge comparison")!;
  await act(async () => enlarge.click());
  await act(async () => viewport.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 100, clientY: 100, bubbles: true })));
  await act(async () => viewport.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 120, clientY: 100, bubbles: true })));
  const transforms = () => [...container.querySelectorAll("canvas")].map((canvas) => canvas.parentElement!.style.transform);
  expect(transforms()).toEqual(["translate(10%, 0%) scale(2)", "translate(10%, 0%) scale(2)"]);
  await act(async () => viewport.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 2, clientX: 160, clientY: 100, pointerType: "touch", bubbles: true })));
  await act(async () => viewport.dispatchEvent(new PointerEvent("pointermove", { pointerId: 2, clientX: 180, clientY: 100, pointerType: "touch", bubbles: true })));
  expect(transforms()[0]).toContain("scale(3)");
  expect(transforms()[0]).toBe(transforms()[1]);
  await act(async () => viewport.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 2, bubbles: true })));
  await act(async () => viewport.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, bubbles: true })));
  const wipe = [...container.querySelectorAll("button")].find((button) => button.textContent === "Wipe")!;
  await act(async () => wipe.click());
  const slider = container.querySelector<HTMLInputElement>('input[type="range"]')!;
  const key = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
  await act(async () => slider.dispatchEvent(key));
  expect(key.defaultPrevented).toBe(false);
});

it("synchronizes keyboard and trackpad navigation across both panels without reacquiring frames", async () => {
  const snapshot = { master: starterMaster() };
  await act(async () => root.render(<MasterComparison before={snapshot} after={snapshot} />));
  const viewport = container.querySelector<HTMLElement>('[aria-label="Comparison artwork: Before"]')!;
  Object.defineProperty(viewport, "clientWidth", { value: 200 });
  Object.defineProperty(viewport, "clientHeight", { value: 200 });
  const transforms = () => [...container.querySelectorAll("canvas")].map((canvas) => canvas.parentElement!.style.transform);
  await act(async () => viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true })));
  await act(async () => viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(transforms()).toEqual(["translate(-10%, 0%) scale(1.25)", "translate(-10%, 0%) scale(1.25)"]);
  await act(async () => viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 10, bubbles: true, cancelable: true })));
  expect(transforms()[0]).toContain("-5%");
  expect(transforms()[0]).toBe(transforms()[1]);
  await act(async () => viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
  expect(transforms()).toEqual(["translate(0%, 0%) scale(1)", "translate(0%, 0%) scale(1)"]);
  expect(rendering.requests).toHaveLength(0);
});
