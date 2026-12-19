// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useOpeningFrame } from "../src/useOpeningFrame";
import { PreviewCompare } from "../src/components/PreviewCompare";
import type { CanvasRenderSource } from "../src/canvas/draw";
import type { Layer } from "../src/model/layers";
import { measure } from "./fixtures";

vi.mock("../src/canvas/draw", () => ({ drawPlate: vi.fn() }));

it.each(["current", "new layers", "proof change", "new bleed"])("holds only a matching 2D paint during 3D startup: %s", async change => {
  const source: CanvasRenderSource = { m: measure, drawAssets: {}, fontCss: "serif", planAssets: {}, skip: new Set() };
  const layers: Layer[] = [];
  function Host({ visible }: { visible: boolean }) {
    const { cover, frame, dismiss } = useOpeningFrame(visible, visible && change === "proof change" ? { ...source } : source,
      visible && change === "new layers" ? [] : layers, visible && change === "new bleed" ? 0.2 : 0.1);
    return <>
      {createElement(PreviewCompare, {
        canvasRender: visible ? null : source, painted: frame, layers, editLayerOf: l => l, selected: [],
        onPick: vi.fn(), onEditText: vi.fn(), onEditUppercase: vi.fn(), onEditCommit: vi.fn(),
        onDrag: () => ({ x: null, y: null, dx: 0, dy: 0 }), onDragCancel: vi.fn(), onResize: vi.fn(),
        onEditSession: vi.fn(), cornerRadiusPct: 0, zoom: 1, bleedIn: 0.1, unit: "in",
      })}
      {visible && <div data-cover ref={cover} />}
      <button data-ready onClick={dismiss}>First frame</button>
    </>;
  }
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() => root.render(<Host visible={false} />));
    await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    const art = container.querySelector("canvas")!;
    expect(art.width).toBeGreaterThan(300);
    act(() => root.render(<Host visible />));
    expect(container.querySelector("[data-cover] canvas")).toBe(change === "current" ? art : null);
    act(() => container.querySelector<HTMLButtonElement>("[data-ready]")!.click());
    expect(container.querySelector("[data-cover] canvas")).toBeNull();
    act(() => root.render(<Host visible={false} />));
    expect(container.querySelector("canvas")).not.toBe(art);
    expect(art.width).toBeGreaterThan(300);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
