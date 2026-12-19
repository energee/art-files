// colorfield-dom.test.tsx — the ink swatch picker (src/components/ColorField.tsx):
// the toolbar's compact swatches and their picker controls, HEX and CMYK
// entry, and the phone sheet's inline rows.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InspectorInk } from "../src/components/InspectorInk";
import { Badge, type Ctx } from "../src/components/LayerInspectorControls";
import { DEFAULT_STROKE_PX, PX } from "../src/layout";
import type { BarcodeLayer, ImageLayer, Layer, QrLayer, TextLayer } from "../src/model/layers";
import { setSwatches } from "../src/settings";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setSwatches(() => []);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setSwatches(() => []);
});

const style = { fill: "#f3cd80", layer: "metallic" } as const;
const base = { id: "ink", name: "Ink", enabled: true, x: 0, y: 0, anchor: "left", style } as const;
const text = (patch: Partial<TextLayer> = {}): TextLayer => ({
  ...base, kind: "text", size: 12, align: "left", lines: [{ text: "Beer", ...style }], ...patch,
});
const barcode = (patch: Partial<BarcodeLayer> = {}): BarcodeLayer => ({
  ...base, kind: "barcode", symbology: "upc-a", value: "850051366224", h: 15, moduleW: 1, ...patch,
});
const qr = (): QrLayer => ({ ...base, kind: "qr", value: "https://lolev.beer", size: 50, qrStyle: "square" });
const image = (): ImageLayer => ({ ...base, kind: "image", asset: "art.png", w: 40, tintRaster: false });

function render(layer: Layer, extra: Partial<Ctx & { rasterArt?: boolean }> = {}) {
  const set = vi.fn();
  const props = {
    layer, floating: true, unit: "pt" as const, set, badge: () => null,
    more: { typography: false, position: false }, onMore: vi.fn(), overridden: () => false,
    ...extra,
  };
  act(() => root.render(createElement(InspectorInk, props)));
  return props;
}
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const click = (element: HTMLElement) => act(() => element.click());
async function open(label: string) {
  const trigger = byLabel(label);
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
      trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    trigger.click();
  });
}
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("opens an enabled stroke's width, plate and saved colors together with one toolbar click", async () => {
  setSwatches(() => ["cmyk(0,0,0,100)"]);
  const { set } = render(text({ style: { ...style, stroke: "#112233" } }));
  expect(document.getElementById("ink-stroke-width")).toBeNull();
  await open("Quick Stroke color");
  const width = document.getElementById("ink-stroke-width") as HTMLInputElement;
  expect(Number(width.value)).toBeCloseTo(DEFAULT_STROKE_PX * PX);
  type(width, "2.4");
  expect(set).toHaveBeenLastCalledWith({ style: { strokeWidth: 20 } });
  click(byLabel("Stroke: metallic"));
  expect(set).toHaveBeenLastCalledWith({ style: { strokeLayer: "metallic" } });
  click(byLabel("Saved color cmyk(0,0,0,100)"));
  expect(set).toHaveBeenLastCalledWith({ style: { stroke: "cmyk(0,0,0,100)" } });
  expect(document.querySelectorAll('[data-slot="popover-content"]')).toHaveLength(1);
  expect(host.querySelector("input")).toBeNull();
});

it("reports the stroke width in the current unit and drops the reading when switched off", () => {
  const layer = text({ style: { ...style, stroke: "#000000", strokeWidth: 20 } });
  render(layer, { unit: "px" });
  const swatch = byLabel("Quick Stroke color");
  expect(swatch.title).toContain("20 px");
  render(layer, { unit: "pt" });
  expect(swatch.getAttribute("aria-description")).toBe("2.4 pt");
  render(text({ style: { ...style, stroke: "none", strokeWidth: 20 } }));
  expect(swatch.title).not.toContain("2.4 pt");
  expect(swatch.getAttribute("aria-description")).toContain("No ink");
});

it.each([text(), barcode(), qr()])("enables the correct default stroke from the combined $kind picker", async (layer) => {
  const { set } = render(layer);
  await open("Quick Stroke color");
  click(byLabel("Outer stroke"));
  expect(set).toHaveBeenLastCalledWith({ style: { stroke: layer.kind === "text" ? "#000000" : "#FFFFFF" } });
});

it("keeps barcode backing and independent stroke resets inside its picker", async () => {
  const reset = vi.fn();
  const badge: Ctx["badge"] = (paths, label) => <Badge paths={paths} label={label}
    overridden={{ variant: new Set(), label: new Set(["style.stroke", "style.strokeWidth", "solidBackground"]) }}
    onReset={reset} />;
  const { set } = render(barcode({ style: { ...style, stroke: "#ffffff" } }), { badge });
  expect(document.querySelector('[aria-label="Reset Stroke Color to this label\'s master value"]')).toBeNull();
  await open("Quick Stroke color");
  click(byLabel("Solid background"));
  expect(set).toHaveBeenLastCalledWith({ solidBackground: true });
  click(byLabel("Reset Stroke Color to this label's master value"));
  expect(reset).toHaveBeenLastCalledWith("style.stroke", "label");
  click(byLabel("Reset Stroke Width to this label's master value"));
  expect(reset).toHaveBeenLastCalledWith("style.strokeWidth", "label");
  click(byLabel("Outer stroke"));
  expect(set).toHaveBeenLastCalledWith({ style: { stroke: "none" } });
});

it("keeps untinted raster ink controls reachable but refuses metallic fill", async () => {
  const { set } = render(image(), { rasterArt: true });
  const quickMetallic = byLabel("Metallic");
  expect(quickMetallic.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(quickMetallic.getAttribute("aria-describedby")!)!.textContent)
    .toBe("Raster art always prints on white ink. Use an SVG for metallic.");
  click(quickMetallic);
  expect(set).not.toHaveBeenCalled();
  await open("Quick Fill color");
  type(byLabel("Fill color") as HTMLInputElement, "#123456");
  expect(set).toHaveBeenLastCalledWith({ style: { fill: "#123456" } });
});

it("changes fill plate directly without opening a picker", () => {
  const { set } = render(text());
  click(byLabel("Metallic"));
  expect(set).toHaveBeenLastCalledWith({ style: { layer: "white" } });
  expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
});

it("keeps no-ink fill recoverable through saved colors while metallic stays disabled", async () => {
  setSwatches(() => ["#123456"]);
  const { set } = render(text({ style: { ...style, fill: "none" } }));
  expect((byLabel("Metallic") as HTMLButtonElement).disabled).toBe(true);
  await open("Quick Fill color");
  expect((byLabel("Fill color") as HTMLInputElement).disabled).toBe(true);
  click(byLabel("Saved color #123456"));
  expect(set).toHaveBeenLastCalledWith({ style: { fill: "#123456" } });
});

it.each([barcode(), qr()])("never offers no-fill ink for $kind symbols", async (layer) => {
  render(layer);
  await open("Quick Fill color");
  expect(document.querySelector('[aria-label="Use no fill ink"]')).toBeNull();
});

it("commits short hex by keyboard and saves exact CMYK in the combined picker", async () => {
  const { set } = render(text());
  await open("Quick Fill color");
  const input = byLabel("Fill color") as HTMLInputElement;
  type(input, "#abc");
  expect(set).not.toHaveBeenCalled();
  act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(set).toHaveBeenLastCalledWith({ style: { fill: "#aabbcc" } });
  render(text({ style: { ...style, fill: "cmyk(12,34,56,7)" } }));
  const save = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Save")!;
  click(save);
  expect(byLabel("Saved color cmyk(12,34,56,7)")).not.toBeNull();
});

it("keeps phone fields inline and the stroke width absent until enabled", () => {
  const { set } = render(text(), { floating: false });
  expect(host.querySelector("#ink-fill")).not.toBeNull();
  expect(document.getElementById("ink-stroke-width")).toBeNull();
  expect(document.querySelector('[aria-label="Quick Fill color"]')).toBeNull();
  click(byLabel("Outer stroke"));
  expect(set).toHaveBeenLastCalledWith({ style: { stroke: "#000000" } });
});

// Review #858 (ColorField.tsx:158): with the stroke off, the switch turned
// it on in HEX even when the picker's format menu read CMYK.
it("turns a stroke on in the format its picker shows", async () => {
  const { set } = render(text({ style: { ...style, stroke: "none" } }));
  await open("Quick Stroke color");
  await open("Stroke color format");
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === "CMYK")!;
  await act(async () => {
    option.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    option.click();
  });
  expect(byLabel("Stroke color format").textContent).toContain("CMYK");
  click(byLabel("Outer stroke"));
  expect(set).toHaveBeenLastCalledWith({ style: { stroke: "cmyk(0,0,0,100)" } });
});
