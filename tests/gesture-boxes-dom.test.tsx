// gesture-boxes-dom.test.tsx — a pointer move in a resize or guide drag reuses
// the draw list's boxes instead of re-placing every layer (#732): the mounted
// DocumentEditor counts full place passes, which are what cost measureText.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { layerBoxes } from "../src/planLayers";
import { BLEED_SHIFT } from "../src/layout";
import { DEFAULT_RENDER } from "../src/settings";

type PreviewProps = import("react").ComponentProps<typeof import("../src/components/PreviewCompare").PreviewCompare>;
type RulersProps = import("react").ComponentProps<typeof import("../src/components/Rulers").Rulers>;
const probe = vi.hoisted(() => ({ preview: null as PreviewProps | null, rulers: null as RulersProps | null }));
vi.mock("../src/planLayers", async (original) => {
  const actual = await original<typeof import("../src/planLayers")>();
  return { ...actual, layerBoxes: vi.fn(actual.layerBoxes) };
});
vi.mock("../src/model/starterLayers", async () => ({ starterMaster: (await import("./fixtures/lolevMaster")).lolevMaster }));
vi.mock("../src/components/PreviewCompare", () => ({
  SNAP_PT: 6, PreviewCompare: (props: PreviewProps) => { probe.preview = props; return null; },
}));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({
  Rulers: (props: RulersProps) => { probe.rulers = props; return null; },
}));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));
import { DocumentEditor } from "../src/App";

let unmount = async () => {};
afterEach(async () => { await unmount(); });

async function mountEditor() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(DocumentEditor, {
      active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta: vi.fn(),
      saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
      onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
      onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
    }));
  });
  unmount = async () => { await act(async () => { root.unmount(); }); container.remove(); };
  await vi.waitFor(() => expect(probe.preview!.canvasRender).not.toBeNull());
}

it("a resize move pays one place pass, the render's own (#732)", async () => {
  await mountEditor();
  const handle = { hx: 1, hy: 1 } as const;
  await act(async () => { probe.preview!.onResize("name", handle, 0, 0, false, true); });
  vi.mocked(layerBoxes).mockClear();
  for (let i = 1; i <= 5; i++) {
    await act(async () => { probe.preview!.onResize("name", handle, i * 7, i * 3, false, false); });
  }
  expect(layerBoxes).toHaveBeenCalledTimes(5);
});

it("a guide drag move pays no place pass", async () => {
  await mountEditor();
  vi.mocked(layerBoxes).mockClear();
  for (let i = 1; i <= 5; i++) probe.rulers!.onSnapGuide!("x", 100 + i, undefined);
  expect(layerBoxes).not.toHaveBeenCalled();
});

function measured(id: string) {
  const { layers, canvasRender } = probe.preview!;
  return layerBoxes(layers, canvasRender!.m, canvasRender!.planAssets).get(id)!;
}

async function startPicking() {
  const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Anchor to guide")!;
  await act(async () => button.click());
  return probe.rulers!.picker!;
}

it("previews an independent edge without committing it, then cancels back to Position", async () => {
  await mountEditor();
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  const before = measured("name");
  const picker = await startPicking();
  await act(async () => picker.onPreview({ axis: "x", line: "center", edge: "left" }));
  expect(measured("name").x).toBeCloseTo(picker.guides.center);
  expect(measured("name").y).toBe(before.y);
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  expect(probe.rulers!.picker).toBeUndefined();
  expect(measured("name")).toEqual(before);
  expect(probe.preview!.selected).toEqual(["name"]);
  expect(document.getElementById("name-x")).not.toBeNull();
});

it("moves and deletes a shared ruler guide without losing offsets or changing the other axis", async () => {
  await mountEditor();
  await act(async () => probe.rulers!.onAddManual("x", 220));
  const { id, point } = probe.rulers!.manual[0];
  const line = { id, point: point - BLEED_SHIFT };
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  const first = await startPicking();
  await act(async () => first.onChoose({ axis: "x", line, edge: "right" }));
  const other = await startPicking();
  await act(async () => other.onChoose({ axis: "y", line: "middle", edge: "top" }));
  const top = (other.guides.top + other.guides.bottom) / 2;
  for (const shiftKey of [false, true]) await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey, bubbles: true }));
  });
  const oldWidth = measured("name").w;
  await act(async () => probe.preview!.onEditText("name", [{ text: "New name", fill: "#ffffff", layer: "metallic" }], true));
  const name = measured("name");
  expect(name.w).not.toBe(oldWidth);
  expect(name.x + name.w).toBeCloseTo(line.point + 11);
  expect(name.y).toBeCloseTo(top);
  await act(async () => probe.preview!.onPick("volume", {}));
  const second = await startPicking();
  await act(async () => second.onChoose({ axis: "x", line, edge: "left" }));
  await act(async () => probe.rulers!.onMoveManual(id, 235));
  expect(measured("volume").x).toBeCloseTo(line.point + 15);
  expect(measured("name").x).toBeCloseTo(name.x + 15);
  expect(measured("name").y).toBeCloseTo(top);
  await act(async () => probe.rulers!.onRemoveManual(id));
  expect(probe.rulers!.manual).toEqual([]);
  expect(measured("volume").x).toBeCloseTo(line.point + 15, 1);
  expect(measured("name").x).toBeCloseTo(name.x + 15, 1);
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
  });
  expect(probe.rulers!.manual).toEqual([{ id, axis: "x", point: 235 }]);
  await act(async () => probe.rulers!.onMoveManual(id, 220));
  expect(measured("name").x).toBeCloseTo(name.x);
  expect(measured("volume").x).toBeCloseTo(line.point);
});

it("detaches a selection at each layer's own dragged position and keeps the custom guide available", async () => {
  await mountEditor();
  await act(async () => probe.rulers!.onAddManual("y", 110));
  const { id, point } = probe.rulers!.manual[0];
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => probe.preview!.onPick("volume", { toggle: true }));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  const picker = await startPicking();
  await act(async () => picker.onChoose({ axis: "y", line: { id, point: point - BLEED_SHIFT }, edge: "bottom" }));
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => { probe.preview!.onDrag("name", 0, 32, true); });
  const nameY = measured("name").y;
  const volumeY = measured("volume").y;
  expect(nameY + measured("name").h).toBeGreaterThan(point - BLEED_SHIFT);
  expect(volumeY + measured("volume").h).toBeCloseTo(point - BLEED_SHIFT);
  await act(async () => probe.rulers!.onMoveManual(id, point + 15));
  expect(measured("name").y).toBeCloseTo(nameY + 15);
  await act(async () => probe.preview!.onPick("volume", { toggle: true }));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Detach Y from guide"]')!.click());
  expect(probe.rulers!.manual).toEqual([{ id, axis: "y", point: point + 15 }]);
  await act(async () => probe.rulers!.onMoveManual(id, point + 40));
  expect(measured("name").y).toBeCloseTo(nameY + 15, 1);
  expect(measured("volume").y).toBeCloseTo(volumeY + 15, 1);
});
