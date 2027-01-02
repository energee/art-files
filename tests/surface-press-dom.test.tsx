// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditSurface } from "../src/surface";
import { useSheetPress } from "../src/components/useSheetPress";
import { pageDrag } from "../src/components/surfacePress";
import { PAGE } from "../src/layout";

let root: Root, container: HTMLDivElement;
let surface: EditSurface;
const pick = vi.fn(), cancel = vi.fn(), open = vi.fn();
const drag = vi.fn(() => ({ x: null, y: null, dx: 8, dy: 12 }));
const resize = vi.fn(() => ({ x: null, y: null, dx: 0, dy: 0 }));
let hit: string | null;
let canvas: HTMLCanvasElement, sheet: HTMLDivElement, tick: HTMLSpanElement;
const orbit = vi.fn();
function Harness() {
  const pageElement = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<HTMLDivElement>(null), toolbarRef = useRef<HTMLDivElement>(null);
  const press = useSheetPress({ pageElement, sessionRef, toolbarRef, surface,
    boxesById: new Map([["a", { id: "a", x: 0, y: 0, w: 10, h: 10, locked: false }]]),
    editing: null, endEditing() {}, hitOf: () => hit, startEditing: open,
    selected: ["a", "b"], onPick: pick, onDrag: drag, onResize: resize, onDragCancel: cancel });
  return <div ref={pageElement} {...press.sheet}>
    <canvas /><span data-tick {...press.tick("a", { hx: 1, hy: 1 })} />
    <div data-surface-session><input /></div>
    {createPortal(<button data-portal>Inspector</button>, document.body)}
  </div>;
}
function pointer(target: Element, type: string, x: number, y: number, options: PointerEventInit = {}) {
  act(() => { target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true,
    button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, ...options,
  })); });
}
function click(target: Element) { act(() => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 })); }); }
beforeEach(() => {
  vi.clearAllMocks();
  hit = "a";
  surface = new EditSurface();
  surface.copy = 2;
  surface.projection = {
    copies: 4, pick: () => null, project: () => null,
    drag: vi.fn((x: number, y: number) => (nextX: number, nextY: number) => ({ x: (nextX - x) * 2, y: (nextY - y) * 3 })),
  };
  vi.spyOn(Element.prototype, "setPointerCapture").mockImplementation(() => {});
  vi.spyOn(Element.prototype, "hasPointerCapture").mockReturnValue(true);
  vi.spyOn(Element.prototype, "releasePointerCapture").mockImplementation(() => {});
  container = document.createElement("div"); document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
  sheet = container.firstElementChild as HTMLDivElement;
  canvas = sheet.querySelector("canvas")!;
  tick = sheet.querySelector("[data-tick]")!;
  canvas.addEventListener("pointerdown", orbit);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

it("moves a selected group in page space without starting native orbit or collapsing selection", () => {
  pointer(canvas, "pointerdown", 10, 20);
  surface.copy = 3;
  pointer(sheet, "pointermove", 14, 24);
  pointer(sheet, "pointerup", 14, 24);
  click(canvas);
  expect(orbit).not.toHaveBeenCalled();
  expect(surface.projection!.drag).toHaveBeenCalledWith(10, 20, 2);
  // A 6 px snap margin maps to different page distances on the two axes.
  expect(drag).toHaveBeenCalledWith("a", 8, 12, true, expect.objectContaining({ tolerance: { x: 12, y: 18 } }));
  expect(pick).not.toHaveBeenCalled();
});

it("resizes touch ticks using the locked curved projection", () => {
  hit = null;
  pointer(tick, "pointerdown", 10, 20, { pointerType: "touch" });
  surface.copy = 0;
  pointer(tick, "pointermove", 30, 40, { pointerType: "touch", shiftKey: true });
  expect(resize).toHaveBeenCalledWith("a", { hx: 1, hy: 1 }, 40, 60, true, true,
    expect.objectContaining({ tolerance: { x: 12, y: 18 } }));
  expect(surface.projection!.drag).toHaveBeenCalledWith(10, 20, 2);
  expect(orbit).not.toHaveBeenCalled();
});

it("hands both fingers to native pinch and cancels the layer's single undo step", () => {
  pointer(canvas, "pointerdown", 10, 20, { pointerType: "touch" });
  pointer(sheet, "pointermove", 30, 40, { pointerType: "touch" });
  pointer(canvas, "pointerdown", 80, 90, { pointerType: "touch", pointerId: 2, isPrimary: false });
  expect(cancel).not.toHaveBeenCalled();
  pointer(sheet, "pointermove", 94, 90, { pointerType: "touch", pointerId: 2, isPrimary: false });
  expect(cancel).toHaveBeenCalledOnce();
  expect(orbit.mock.calls.map(([e]) => e.pointerId)).toEqual([1, 2]);
  pointer(sheet, "pointermove", 50, 60, { pointerType: "touch" });
  pointer(sheet, "pointerup", 50, 60, { pointerType: "touch" });
  click(canvas);
  expect(drag).toHaveBeenCalledTimes(1);
  expect(pick).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("keeps a curved drag when a resting second finger lifts within tap slop", () => {
  const second = { pointerType: "touch", pointerId: 2, isPrimary: false };
  pointer(canvas, "pointerdown", 10, 20, { pointerType: "touch" });
  pointer(sheet, "pointermove", 30, 40, { pointerType: "touch" });
  pointer(canvas, "pointerdown", 80, 90, second);
  pointer(sheet, "pointermove", 82, 90, second);
  pointer(sheet, "pointerup", 82, 90, second);
  pointer(sheet, "pointermove", 50, 60, { pointerType: "touch" });
  pointer(sheet, "pointerup", 50, 60, { pointerType: "touch" });
  expect(drag.mock.lastCall?.slice(0, 4)).toEqual(["a", 80, 120, false]);
  expect(cancel).not.toHaveBeenCalled();
  expect(orbit).not.toHaveBeenCalled();
});

it("Escape cancels a curved drag without picking or reopening the layer", () => {
  pointer(canvas, "pointerdown", 10, 20);
  pointer(sheet, "pointermove", 30, 40);
  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
  pointer(sheet, "pointermove", 50, 60);
  pointer(sheet, "pointerup", 50, 60);
  click(canvas);
  expect(cancel).toHaveBeenCalledOnce();
  expect(drag).toHaveBeenCalledTimes(1);
  expect(pick).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("a resize already past tap slop keeps its finger instead of orbiting", () => {
  hit = null;
  pointer(tick, "pointerdown", 10, 20, { pointerType: "touch" });
  pointer(tick, "pointermove", 30, 40, { pointerType: "touch" });
  pointer(tick, "pointerdown", 80, 90, { pointerType: "touch", pointerId: 2, isPrimary: false });
  pointer(tick, "pointermove", 50, 60, { pointerType: "touch" });
  expect(cancel).not.toHaveBeenCalled();
  expect(orbit).not.toHaveBeenCalled();
  expect(resize.mock.lastCall?.slice(0, 6)).toEqual(["a", { hx: 1, hy: 1 }, 80, 120, false, false]);
});

it.each(["miss", "space", "right"])("leaves %s presses with native camera and suppresses their trailing click", (kind) => {
  if (kind === "miss") hit = null;
  if (kind === "space") act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { code: "Space" })); });
  pointer(canvas, "pointerdown", 10, 20, { button: kind === "right" ? 2 : 0 });
  pointer(canvas, "pointermove", 30, 40);
  pointer(canvas, "pointerup", 30, 40);
  click(canvas);
  expect(orbit).toHaveBeenCalledOnce();
  expect(drag).not.toHaveBeenCalled();
  expect(pick).not.toHaveBeenCalled();
  if (kind === "space") act(() => { document.dispatchEvent(new KeyboardEvent("keyup", { code: "Space" })); });
});

it("keeps native session and portal inspector controls out of picking and orbit", () => {
  for (const control of [sheet.querySelector("input")!, document.querySelector("[data-portal]")!]) {
    pointer(control, "pointerdown", 10, 20);
    pointer(control, "pointerup", 10, 20);
    click(control);
  }
  expect(pick).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled(); expect(orbit).not.toHaveBeenCalled();
});

it("preserves flat-sheet cumulative deltas", () => {
  vi.spyOn(sheet, "getBoundingClientRect").mockReturnValue({ width: PAGE.w * 2, height: PAGE.h * 4 } as DOMRect);
  const delta = pageDrag(undefined, sheet, 10, 20);
  expect(delta!(30, 60)).toEqual({ x: 10, y: 10 });
});

it("never substitutes flat coordinates while the scene is unavailable", () => {
  surface.projection = null;
  pointer(canvas, "pointerdown", 10, 20);
  pointer(sheet, "pointermove", 30, 40);
  expect(drag).not.toHaveBeenCalled();
  expect(pageDrag(surface, sheet, 10, 20)).toBeNull();
});
