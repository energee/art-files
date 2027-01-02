// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { InspectorAlignment } from "../src/components/InspectorAlignment";
import { LayerInspector } from "../src/components/LayerInspector";
import { selectionAlignment } from "../src/model/selectionAlignment";
import { placeLayers } from "../src/model/place";
import { resolveLayers } from "../src/model/resolveLayers";
import type { ImageLayer } from "../src/model/layers";
import { newLabel, useDocumentEdits } from "../src/useDocumentEdits";
import { lolevMaster } from "./fixtures/lolevMaster";

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let edits: ReturnType<typeof useDocumentEdits>;
let count = 2;
let available = true;
function Harness() {
  edits = useDocumentEdits(() => {}, "alignment-test");
  const layers = resolveLayers(edits.doc.master, [], edits.doc.label.values, edits.doc.label.overrides).layers;
  const boxes = placeLayers(layers, layer => ({ w: (layer as ImageLayer).w, h: (layer as ImageLayer).h! }));
  return <InspectorAlignment count={count} available={available} onAlign={(action, target) => {
    edits.patchMany(selectionAlignment(layers, boxes, ["a", "b"], action, target), false);
  }} />;
}
const layer = (id: string, x: number): ImageLayer => ({ id, name: id, kind: "image", asset: "test", enabled: true,
  x, y: 30, anchor: "left", vAnchor: "top", guideX: "none", guideY: "none", w: 20, h: 30,
  style: { fill: "#ffffff", layer: "metallic" } });
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const current = () => resolveLayers(edits.doc.master, [], edits.doc.label.values, edits.doc.label.overrides).layers;
const key = (element: HTMLElement, key: string) => act(() => element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
beforeEach(async () => {
  count = 2;
  available = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const master = { ...lolevMaster(), layers: [layer("a", 50), layer("b", 150)] };
  await act(async () => root.render(createElement(Harness)));
  act(() => edits.resetDoc({ master, label: newLabel(master) }));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("aligns the whole selection in one undo step and keeps label-only names intact", () => {
  act(() => edits.patch("a", { name: "Private name" }));
  act(() => button("Center horizontally").click());
  expect(current().map(layer => layer.x)).toEqual([100, 100]);
  expect(edits.past).toHaveLength(2);
  expect(edits.doc.master.layers[0].name).toBe("a");
  expect(current()[0].name).toBe("Private name");
  act(() => edits.undo());
  expect(current().map(layer => layer.x)).toEqual([50, 150]);
  expect(current()[0].name).toBe("Private name");
  act(() => edits.redo());
  expect(current().map(layer => layer.x)).toEqual([100, 100]);
});

it("moves focus through the alignment grid without nudging or applying a transform", () => {
  button("Align left").focus();
  key(button("Align left"), "ArrowRight");
  expect(document.activeElement).toBe(button("Center horizontally"));
  key(button("Center horizontally"), "ArrowDown");
  expect(document.activeElement).toBe(button("Center vertically"));
  key(button("Center vertically"), "Home");
  expect(document.activeElement).toBe(button("Align left"));
  key(button("Align left"), "End");
  expect(document.activeElement).toBe(button("Align bottom"));
  expect(edits.canUndo).toBe(false);
});

it("keeps alignment reachable when page art is the last-picked member of a mixed selection", () => {
  act(() => root.render(<LayerInspector layer={{ ...layer("page", 0), role: "background" }}
    others={[{ layer: layer("a", 50) }]} layerNames={[]} overridden={{ variant: new Set(), label: new Set() }}
    onChange={() => {}} onReset={() => {}} onUnbind={() => {}}
    alignment={{ count: 1, available: true, onAlign: () => {} }} />));
  expect(button("Align right").disabled).toBe(false);
  expect(host.querySelector("#page-x")).toBeNull();
});

it("offers label-edge alignment for one layer and disables transforms without movable members", () => {
  count = 1;
  available = false;
  act(() => root.render(createElement(Harness)));
  expect(host.textContent).not.toContain("Selection bounds");
  expect(host.textContent).toContain("Label edges");
  for (const action of host.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')) expect(action.disabled).toBe(true);
  act(() => button("Align right").click());
  expect(edits.canUndo).toBe(false);
});
