// @vitest-environment happy-dom
import { act, createElement, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ART, BLEED_SHIFT, PAGE } from "../src/layout";
import type { ImageLayer, Layer, TextLayer } from "../src/model/layers";
import type { LayerBox } from "../src/hittestLayers";
import { resolveLayers } from "../src/model/resolveLayers";
import { useDocumentEdits } from "../src/useDocumentEdits";
import { useLayerGestures } from "../src/useLayerGestures";
import { useSheetPress } from "../src/components/useSheetPress";
import { CanvasPositionControls } from "../src/components/CanvasPositionControls";
import { useEditorShortcuts } from "../src/useEditorShortcuts";
import type { SnapLines } from "../src/components/previewOverlay";
import { resolveSelect, type Selection } from "../src/selection";

vi.mock("../src/model/starterLayers", async () => {
  // Vitest hoists this factory before static fixture imports are initialized.
  const { lolevMaster } = await import("./fixtures/lolevMaster");
  const image = (id: string, x: number, y: number, locked = false): ImageLayer => ({
    id, name: id, kind: "image", enabled: true, asset: "", x, y, anchor: "left", vAnchor: "top",
    guideX: "none", guideY: "none", w: 20, h: 20, locked, style: { fill: "#ffffff", layer: "metallic" },
  });
  return { starterMaster: () => ({ ...lolevMaster(), layers: [image("a", 50, 50), image("b", 170, 80), image("c", 220, 120, true)] }) };
});

let api: {
  layers: Layer[];
  edits: ReturnType<typeof useDocumentEdits>;
  gestures: ReturnType<typeof useLayerGestures>;
  press: ReturnType<typeof useSheetPress>;
  pick: (id: string, mods?: { shift?: boolean; toggle?: boolean }) => void;
};
let zoom = 1;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const capture = Element.prototype.setPointerCapture;
const boxOf = (layer: Layer): LayerBox => ({
  id: layer.id, x: layer.x + BLEED_SHIFT, y: Number(layer.y) + BLEED_SHIFT,
  w: layer.kind === "text" ? layer.rotation === 90 ? layer.size : layer.width! : (layer as ImageLayer).w,
  h: layer.kind === "text" ? layer.rotation === 90 ? layer.width! : layer.size : (layer as ImageLayer).h!,
  locked: !!layer.locked,
});
function Harness() {
  const edits = useDocumentEdits(() => {}, "position-test");
  const layers = resolveLayers(edits.doc.master, [], edits.doc.label.values, edits.doc.label.overrides).layers;
  const [selection, setSelection] = useState<Selection>({ ids: ["a"], anchor: "a" });
  const [snapEnabled, setSnapEnabled] = useState(true);
  const boxes = new Map(layers.map(layer => [layer.id, boxOf(layer)]));
  const gestures = useLayerGestures({ layers, selected: selection.ids, boxes,
    guides: { left: -1000, center: 100, right: 1000, top: -1000, bottom: 1000 },
    anchors: { manual: [], attached: new Map() }, edits, undo: edits.undo });
  const pageElement = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const pick = (id: string | null, mods = {}) => setSelection(old => id
    ? resolveSelect(old, id, mods, layers.map(layer => layer.id)) : { ids: [], anchor: null });
  const press = useSheetPress({ pageElement, sessionRef, toolbarRef, editing: null, endEditing() {},
    boxesById: boxes, hitOf: () => "a", startEditing() {}, selected: selection.ids,
    onPick: pick, onDrag: gestures.onDrag, onResize: gestures.onResize, onDragCancel: gestures.cancelGesture, snapEnabled });
  const commands = useRef([{ id: "undo", label: "Undo", run: edits.undo }]);
  useEditorShortcuts({ active: true, commands, editing: false, nudge: gestures.nudge, editSelected: () => false });
  api = { layers, edits, gestures, press, pick };
  return <div ref={pageElement} data-sheet {...press.sheet}>
    <span data-handle {...press.tick("a", { hx: 1, hy: 1 })} />
    <CanvasPositionControls boxes={selection.ids.map(id => boxes.get(id)!)} layers={layers}
      onDrag={gestures.onDrag} onResize={gestures.onResize} snapEnabled={snapEnabled}
      onSnapEnabled={setSnapEnabled} snap={press.snap} />
  </div>;
}
beforeEach(async () => {
  zoom = 1;
  Element.prototype.setPointerCapture = () => {};
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(Harness)));
  const sheet = host.querySelector<HTMLElement>("[data-sheet]")!;
  sheet.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: PAGE.w * zoom,
    height: PAGE.h * zoom, right: PAGE.w * zoom, bottom: PAGE.h * zoom, toJSON() {} });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  Element.prototype.setPointerCapture = capture;
});
const layer = (id = "a") => api.layers.find(layer => layer.id === id)! as ImageLayer;
const pointer = (type: string, x: number, y: number, init: PointerEventInit = {}, handle = false) => act(() => {
  host.querySelector(handle ? "[data-handle]" : "[data-sheet]")!.dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, clientX: x, clientY: y, ...init,
  }));
});
const key = (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event.defaultPrevented;
};
const button = (label: string) => Array.from(host.querySelectorAll("button")).find(button => button.getAttribute("aria-label") === label || button.textContent === label)!;
const click = (label: string) => act(() => button(label).click());

it.each([0.5, 1, 4])("snaps within six screen pixels at zoom %s and Alt releases the snap", scale => {
  zoom = scale;
  // a's right edge starts at 70. Stop four SCREEN px short of the guide.
  pointer("pointerdown", 0, 0);
  pointer("pointermove", 30 * zoom - 4, 0);
  expect(layer().x).toBe(80);
  expect(host.querySelector("[data-snap-feedback]")?.textContent).toContain("X: Guide alignment");
  pointer("pointermove", 30 * zoom - 4, 0, { altKey: true });
  expect(layer().x).toBeCloseTo(80 - 4 / zoom);
  expect(host.querySelector("[data-snap-feedback]")).toBeNull();
  pointer("pointerup", 30 * zoom - 4, 0);
  act(() => api.edits.undo());
  expect(layer().x).toBe(50);
});

it.each([0.5, 4])("resizes with screen-space snapping at zoom %s, keeps proportions and undoes once", scale => {
  zoom = scale;
  pointer("pointerdown", 0, 0, {}, true);
  pointer("pointermove", 30 * zoom - 4, 0, { shiftKey: true }, true);
  expect(layer()).toMatchObject({ w: 50, h: 50 });
  pointer("pointermove", 30 * zoom - 4, 0, { shiftKey: true, altKey: true }, true);
  expect(layer().w).toBeCloseTo(50 - 4 / zoom);
  expect(layer().h).toBe(layer().w);
  pointer("pointerup", 30 * zoom - 4, 0, {}, true);
  act(() => api.edits.undo());
  expect(layer()).toMatchObject({ w: 20, h: 20 });
  expect(api.edits.canUndo).toBe(false);
});

it("does not snap outside six screen pixels at high zoom", () => {
  zoom = 4;
  pointer("pointerdown", 0, 0);
  pointer("pointermove", 30 * zoom - 7, 0);
  expect(layer().x).toBe(78.25);
  expect(api.press.snap.x).toBeNull();
});

it("Shift holds the first dominant axis until released, and Escape restores both axes", () => {
  pointer("pointerdown", 0, 0);
  pointer("pointermove", 14, 7, { shiftKey: true, altKey: true });
  expect(layer()).toMatchObject({ x: 64, y: 50 });
  pointer("pointermove", 16, 40, { shiftKey: true, altKey: true });
  expect(layer()).toMatchObject({ x: 66, y: 50 });
  pointer("pointermove", 16, 40, { altKey: true });
  expect(layer()).toMatchObject({ x: 66, y: 90 });
  expect(key("Escape")).toBe(true);
  expect(layer()).toMatchObject({ x: 50, y: 50 });
  expect(api.edits.canUndo).toBe(false);
});

it("centers the movable selection as a group, preserves spacing and the locked member, and undoes once", () => {
  act(() => { api.pick("b", { toggle: true }); api.pick("c", { toggle: true }); });
  click("Center horizontally");
  const a = layer(), b = layer("b");
  expect(b.x - a.x).toBe(120);
  expect((a.x + b.x + b.w) / 2 + BLEED_SHIFT).toBeCloseTo(ART.x + ART.w / 2, 2);
  expect(layer("c").x).toBe(220);
  expect(api.edits.past).toHaveLength(1);
  act(() => api.edits.undo());
  expect(layer().x).toBe(50);
  expect(layer("b").x).toBe(170);
});

it("offers unsnapped fractional nudge and size controls without changing selection or arming a drag", () => {
  click("Nudge: 1 pt");
  click("Move selection right");
  expect(layer().x).toBe(50.1);
  click("Change Width by 0.1 pt");
  expect(layer().w).toBe(20.1);
  expect(layer().h).toBe(20);
  expect(api.press.gesture.layerGestureArmed()).toBe(false);
  act(() => api.edits.undo());
  expect(layer().w).toBe(20);
  expect(layer().x).toBe(50.1);
});

it("keeps keyboard nudge and Undo available while a positioning control has focus", () => {
  click("Move selection right");
  const control = button("Move selection right");
  control.focus();
  expect(key("ArrowRight", { altKey: true }, control)).toBe(true);
  expect(layer().x).toBe(51.1);
  expect(key("z", { metaKey: true }, control)).toBe(true);
  expect(layer().x).toBe(51);
  expect(key("z", { metaKey: true }, control)).toBe(true);
  expect(layer().x).toBe(50);
});

it("keeps all transforms inert for an entirely locked selection", () => {
  act(() => api.pick("c"));
  expect(button("Move selection right").disabled).toBe(true);
  expect(button("Center horizontally").disabled).toBe(true);
  expect(button("Change Width by 1 pt")).toBeUndefined();
  key("ArrowRight", { altKey: true });
  expect(layer("c").x).toBe(220);
  expect(api.edits.canUndo).toBe(false);
});

it("uses a selected locked layer as a stationary snap target without moving it", () => {
  act(() => api.pick("c", { toggle: true }));
  act(() => api.gestures.onDrag("a", 146, 0, true));
  expect(layer().x).toBe(200);
  expect(layer("c").x).toBe(220);
  act(() => api.edits.undo());
  expect(layer().x).toBe(50);
});

it("toggles pointer snapping explicitly and keeps exact movement undoable", () => {
  click("Snapping");
  expect(button("Snapping").getAttribute("aria-pressed")).toBe("false");
  pointer("pointerdown", 0, 0);
  pointer("pointermove", 26, 0);
  expect(layer().x).toBe(76);
  expect(api.press.snap.x).toBeNull();
  pointer("pointerup", 26, 0);
  act(() => api.edits.undo());
  expect(layer().x).toBe(50);
});

it("does not nudge artwork when the Layers list has no further row to move to", () => {
  const row = document.body.appendChild(document.createElement("li"));
  row.dataset.layerId = "a";
  const name = row.appendChild(document.createElement("button"));
  try {
    expect(key("ArrowUp", { altKey: true }, name)).toBe(false);
    expect(key("ArrowDown", { altKey: true }, name)).toBe(false);
    expect(api.edits.canUndo).toBe(false);
  } finally {
    row.remove();
  }
});

it("uses Alt arrows for 0.1 pt, preserves 1/10 pt shortcuts, groups held repeats, and leaves fields alone", () => {
  expect(key("ArrowRight", { altKey: true })).toBe(true);
  key("ArrowRight", { altKey: true, repeat: true });
  expect(layer().x).toBe(50.2);
  act(() => api.edits.undo());
  expect(layer().x).toBe(50);
  key("ArrowRight");
  key("ArrowDown", { shiftKey: true });
  expect(layer()).toMatchObject({ x: 51, y: 60 });
  const input = document.body.appendChild(document.createElement("input"));
  expect(key("ArrowLeft", { altKey: true }, input)).toBe(false);
  expect(key("ArrowRight", { metaKey: true, altKey: true })).toBe(false);
  expect(layer()).toMatchObject({ x: 51, y: 60 });
  input.remove();
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("data-slot", "dialog-content");
  expect(key("ArrowLeft", { altKey: true })).toBe(false);
  expect(layer().x).toBe(51);
  dialog.remove();
  expect(key("ArrowRight", { altKey: true, isComposing: true })).toBe(false);
  expect(layer().x).toBe(51);
});

it("does not report a snapped edge that aspect-locked resizing did not reach", () => {
  let snap!: SnapLines;
  act(() => { snap = api.gestures.onResize("a", { hx: 1, hy: 1 }, 28, 13, true, true); });
  expect(layer()).toMatchObject({ w: 50, h: 50 });
  expect(snap.x?.at).toBe(100);
  // b's top (80) catches the raw bottom edge (70 + 13), but preserving
  // proportions moves the bottom to 100 instead. No false alignment mark.
  expect(snap.y).toBeNull();
  act(() => api.edits.undo());
  expect(layer()).toMatchObject({ w: 20, h: 20 });
});

it.each([false, true])("offers only the text wrap axis and ignores the inactive snap axis (rotated: %s)", rotated => {
  const text: TextLayer = {
    id: "a", name: "a", kind: "text", enabled: true, x: 50, y: 50, anchor: "left", vAnchor: "top",
    guideX: "none", guideY: "none", width: 20, size: 10, align: "left",
    lines: [{ text: "AB", fill: "#ffffff", layer: "metallic" }],
    style: { fill: "#ffffff", layer: "metallic" }, ...(rotated ? { rotation: 90 as const } : {}),
  };
  act(() => api.edits.resetDoc({ ...api.edits.doc, master: { ...api.edits.doc.master, layers: [text, ...api.edits.doc.master.layers.slice(1)] } }));
  expect(button(rotated ? "Change Width by 1 pt" : "Change Height by 1 pt")).toBeUndefined();
  click(rotated ? "Change Height by 1 pt" : "Change Width by 1 pt");
  expect((api.layers[0] as TextLayer).width).toBe(21);
  act(() => api.edits.undo());
  let snap!: SnapLines;
  act(() => { snap = api.gestures.onResize("a", rotated ? { hx: 1, hy: 0 } : { hx: 0, hy: 1 }, 28, 18, false, true); });
  expect(snap.x).toBeNull();
  expect(snap.y).toBeNull();
  expect((api.layers[0] as TextLayer).width).toBe(20);
  expect(api.edits.canUndo).toBe(false);
});

it("does not mark an unreachable clamped resize edge", () => {
  let snap!: SnapLines;
  act(() => { snap = api.gestures.onResize("a", { hx: -1, hy: 0 }, 170, 0, false, true); });
  expect(layer().w).toBe(1);
  expect(snap.x).toBeNull();
});
