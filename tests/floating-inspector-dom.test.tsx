// floating-inspector-dom.test.tsx — where FloatingInspectorGrip places the
// desktop inspector: beside the selection, following zoom and pan, held still
// while in use, and moved by drag or the arrow keys.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FloatingInspectorGrip, type InspectorAnchor } from "../src/components/FloatingInspectorGrip";
import { PAGE } from "../src/layout";
import type { LiveView } from "../src/useZoomPan";

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, x: left, y: top, right: left + width,
    bottom: top + height, toJSON: () => ({}) } as DOMRect;
}

function Harness({ anchor }: { anchor: InspectorAnchor | undefined }) {
  return <>{anchor && <FloatingInspectorGrip anchor={anchor} />}<input aria-label="Layer width" /></>;
}

let root: Root;
let popup: HTMLDivElement;
let pane: HTMLDivElement;
let page: HTMLDivElement;
let anchor: InspectorAnchor;
let paneRect: DOMRect;
let pageRect: DOMRect;
let popupWidth: number;
let popupHeight: number;
let listeners: Set<() => void>;
let resize: () => void;
let frames: Map<number, FrameRequestCallback>;

beforeEach(() => {
  vi.stubGlobal("innerWidth", 1400);
  vi.stubGlobal("innerHeight", 1000);
  vi.stubGlobal("visualViewport", undefined);
  frames = new Map();
  let nextFrame = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  paneRect = rect(100, 50, 1000, 700);
  pageRect = rect(200, 100, PAGE.w, PAGE.h);
  popupWidth = 300;
  popupHeight = 160;
  pane = document.createElement("div");
  page = document.createElement("div");
  popup = document.createElement("div");
  popup.dataset.slot = "sheet-content";
  popup.dataset.side = "floating";
  pane.getBoundingClientRect = () => paneRect;
  page.getBoundingClientRect = () => pageRect;
  popup.getBoundingClientRect = () => rect(
    Number.parseFloat(popup.style.left) || 0, Number.parseFloat(popup.style.top) || 0,
    Math.min(popupWidth, Number.parseFloat(popup.style.maxWidth) || popupWidth),
    Math.min(popupHeight, Number.parseFloat(popup.style.maxHeight) || popupHeight),
  );
  document.body.append(pane, page, popup);
  root = createRoot(popup);
  listeners = new Set();
  const liveView: LiveView = {
    get: () => ({ z: 1, x: 0, y: 0 }),
    set: () => { for (const listener of listeners) listener(); },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  anchor = { pane: { current: pane }, page: () => page, liveView,
    box: { x: 200, y: 300, w: 200, h: 50 }, layerId: "title" };
});

afterEach(() => {
  act(() => { root.unmount(); });
  popup.remove();
  pane.remove();
  page.remove();
  vi.unstubAllGlobals();
});

function render(next: InspectorAnchor | undefined = anchor): void {
  act(() => { root.render(createElement(Harness, { anchor: next })); });
}

function flushFrames(): void {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback(0);
  });
}

function position(): { left: number; top: number } {
  return { left: Number.parseFloat(popup.style.left), top: Number.parseFloat(popup.style.top) };
}

it("centers above the PAGE-space selection and follows live view changes without rendering", () => {
  render();
  expect(position()).toEqual({ left: 350, top: 220 });
  expect(popup.dataset.placement).toBe("above");
  pageRect = rect(300, 130, PAGE.w * 1.2, PAGE.h * 1.2);
  act(() => { anchor.liveView.set({ z: 1.2, x: 100, y: 30 }); });
  expect(position()).toEqual({ left: 510, top: 310 });
  // Canvas drags and in-place editing can hide, but do not unmount, the popup.
  popup.style.visibility = "hidden";
  pageRect = rect(200, 100, PAGE.w, PAGE.h);
  act(() => { anchor.liveView.set({ z: 1, x: 0, y: 0 }); });
  expect(position()).toEqual({ left: 350, top: 220 });
});

it("flips below and then beside a tall selection rather than covering its resize ticks", () => {
  anchor = { ...anchor, box: { x: 200, y: 0, w: 200, h: 50 } };
  render();
  expect(popup.dataset.placement).toBe("below");
  expect(position()).toEqual({ left: 350, top: 170 });
  anchor = { ...anchor, box: { x: 400, y: 0, w: 100, h: 600 } };
  render();
  expect(popup.dataset.placement).toBe("left");
  expect(position()).toEqual({ left: 280, top: 320 });
});

it("uses the pane's top right when the box disappears or leaves the visible pane", () => {
  render();
  render({ ...anchor, box: undefined });
  expect(popup.dataset.placement).toBe("free");
  expect(position()).toEqual({ left: 788, top: 62 });
  render({ ...anchor, box: { x: -1000, y: 20, w: 10, h: 10 } });
  expect(position()).toEqual({ left: 788, top: 62 });
});

it("constrains intrinsic size to the pane, with viewport fallback for a hidden pane", () => {
  paneRect = rect(100, 50, 420, 240);
  popupWidth = 600;
  popupHeight = 700;
  render({ ...anchor, box: undefined });
  expect(popup.style.maxWidth).toBe("396px");
  expect(popup.style.maxHeight).toBe("216px");
  expect(position()).toEqual({ left: 112, top: 62 });
  paneRect = rect(0, 0, 0, 0);
  resize();
  flushFrames();
  expect(popup.style.getPropertyValue("--inspector-max-width")).toBe("1376px");
  expect(popup.style.maxHeight).toBe("976px");
  expect(position()).toEqual({ left: 788, top: 12 });
});

it("moves an expanded panel beside the selection even with its toggle focused", () => {
  anchor = { ...anchor, box: { x: 400, y: 280, w: 100, h: 100 } };
  popupHeight = 42;
  render();
  act(() => { popup.querySelector("button")!.focus(); });
  expect(popup.dataset.placement).toBe("above");
  popupHeight = 460;
  resize();
  flushFrames();
  expect(position().left + popupWidth).toBeLessThan(600);
  popupHeight = 42;
  resize();
  flushFrames();
  expect(position()).toEqual({ left: 500, top: 318 });
});

it("pins keyboard movement across edits and live pan, without nudging the artwork", () => {
  render();
  const button = popup.querySelector("button")!;
  const artworkKey = vi.fn();
  window.addEventListener("keydown", artworkKey);
  try {
    act(() => {
      button.focus();
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true,
        bubbles: true, cancelable: true }));
    });
    expect(artworkKey).not.toHaveBeenCalled();
    expect(position()).toEqual({ left: 360, top: 220 });
    anchor = { ...anchor, box: { x: 300, y: 350, w: 100, h: 20 } };
    render();
    pageRect = rect(250, 100, PAGE.w, PAGE.h);
    act(() => { anchor.liveView.set({ z: 1, x: 50, y: 0 }); });
    expect(position()).toEqual({ left: 360, top: 220 });
    act(() => { button.click(); });
    expect(position()).toEqual({ left: 450, top: 270 });
    expect(popup.dataset.placement).toBe("above");
  } finally {
    window.removeEventListener("keydown", artworkKey);
  }
});

it("re-anchors after a pane resize with focus in a field and leaves the rulers clear", () => {
  render();
  act(() => { popup.querySelector("input")!.focus(); });
  pane.dataset.rulers = "";
  paneRect = rect(100, 50, 600, 520);
  pageRect = rect(-100, -180, PAGE.w, PAGE.h);
  resize();
  flushFrames();
  expect(position()).toEqual({ left: 132, top: 190 });
});

it("keeps up with zoom even if a toolbar button still has keyboard focus", () => {
  render();
  act(() => { popup.querySelector("button")!.focus(); });
  pageRect = rect(50, -350, PAGE.w * 2, PAGE.h * 2);
  act(() => { anchor.liveView.set({ z: 2, x: -150, y: -450 }); });
  expect(position()).toEqual({ left: 500, top: 70 });
});

it("does not chase a control while it is focused, and resumes anchoring after focus leaves", () => {
  render();
  act(() => { popup.querySelector("input")!.focus(); });
  anchor = { ...anchor, box: { x: 300, y: 350, w: 100, h: 20 } };
  render();
  expect(position()).toEqual({ left: 350, top: 220 });
  act(() => { popup.querySelector("input")!.blur(); });
  flushFrames();
  expect(position()).toEqual({ left: 400, top: 270 });
});

it("clamps grip drags, ignores their trailing click, and resets pins for a new selection", () => {
  render();
  const button = popup.querySelector("button")!;
  button.setPointerCapture = () => {};
  button.hasPointerCapture = () => false;
  const fire = (type: string, clientX: number, clientY: number) => act(() => {
    button.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true,
      isPrimary: true, pointerId: 1, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX, clientY }));
  });
  fire("pointerdown", 360, 230);
  fire("pointermove", 2000, 2000);
  fire("pointerup", 2000, 2000);
  act(() => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); });
  expect(position()).toEqual({ left: 788, top: 578 });
  render({ ...anchor, layerId: "subtitle" });
  expect(position()).toEqual({ left: 350, top: 220 });
  expect(popup.dataset.placement).toBe("above");
});

it("removes floating geometry and subscriptions when switching to the phone inspector", () => {
  render();
  act(() => { root.render(createElement(Harness, { anchor: undefined })); });
  expect(popup.style.left).toBe("");
  expect(popup.style.top).toBe("");
  expect(popup.style.width).toBe("");
  expect(popup.style.maxHeight).toBe("");
  expect(popup.style.getPropertyValue("--inspector-max-height")).toBe("");
  expect(popup.dataset.placement).toBeUndefined();
  expect(listeners.size).toBe(0);
});

// CSSOM rounds a written length ("713.333333px" reads back "713.333px"), so a
// fractional pane must not read as resized on every update and drop the hold.
it("holds still for a field in use when the pane's size is fractional", () => {
  paneRect = rect(100, 50, 1000.3333333, 700.6666667);
  // happy-dom keeps every digit; read back the way Chromium and WebKit do.
  const style = popup.style;
  const round = (v: string) => v.replace(/\d+\.\d+/, (n) => String(Number(Number(n).toFixed(3))));
  Object.defineProperty(popup, "style", {
    configurable: true,
    value: new Proxy(style, {
      get: (target, key) => {
        const v = Reflect.get(target, key, target);
        if (key === "maxWidth" || key === "maxHeight") return round(v);
        return typeof v === "function" ? v.bind(target) : v;
      },
      set: (target, key, v) => Reflect.set(target, key, v, target),
    }),
  });
  render();
  const start = position();
  act(() => { popup.querySelector("input")!.focus(); });
  render({ ...anchor, box: { x: 300, y: 350, w: 100, h: 20 } });
  expect(position()).toEqual(start);
});
