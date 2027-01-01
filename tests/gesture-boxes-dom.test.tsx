// gesture-boxes-dom.test.tsx — a pointer move in a resize or guide drag reuses
// the draw list's boxes instead of re-placing every layer (#732): the mounted
// DocumentEditor counts full place passes, which are what cost measureText.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { layerBoxes } from "../src/planLayers";
import { BLEED_SHIFT, OUTPUT_DPI } from "../src/layout";
import { DEFAULT_RENDER } from "../src/settings";
import { PT_STEP, roundToStep } from "../src/numeric";
import { layerTarget } from "../src/model/guideAnchor";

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

it("a render that moves no layer pays no place pass", async () => {
  await mountEditor();
  vi.mocked(layerBoxes).mockClear();
  await act(async () => probe.preview!.onPick("name", {}));
  expect(probe.preview!.selected).toEqual(["name"]);
  expect(layerBoxes).not.toHaveBeenCalled();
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
  // A guide lands on the nearest whole output pixel (72 / OUTPUT_DPI pt).
  const px = 72 / OUTPUT_DPI;
  const snapped = Math.round((235 - BLEED_SHIFT) / px) * px + BLEED_SHIFT;
  expect(probe.rulers!.manual).toEqual([{ id, axis: "x", point: expect.closeTo(snapped, 9) }]);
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

// Reset offset belongs to the guide row: a selected peer with no guide on
// that axis keeps its position (detachSelected's filter), not x: 0.
it("resets the guide offset only on selected layers anchored on that axis", async () => {
  await mountEditor();
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  const picker = await startPicking();
  await act(async () => picker.onChoose({ axis: "x", line: "center", edge: "center" }));
  await act(async () => { probe.preview!.onDrag("name", 12, 0, true); });
  const volumeX = measured("volume").x;
  await act(async () => probe.preview!.onPick("volume", {}));
  await act(async () => probe.preview!.onPick("name", { toggle: true }));
  expect(probe.preview!.selected).toEqual(["volume", "name"]);
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Reset X offset to zero"]')!.click());
  expect(measured("name").x + measured("name").w / 2).toBeCloseTo(picker.guides.center);
  expect(measured("volume").x).toBeCloseTo(volumeX);
});

// A held arrow on a guide handle auto-repeats; like a nudge, the repeats fold
// into the press's one undo step instead of flooding the 100-step history.
it("folds a held guide key's repeats into one undo step", async () => {
  await mountEditor();
  await act(async () => probe.rulers!.onAddManual("x", 220));
  const { id, point } = probe.rulers!.manual[0];
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  const picker = await startPicking();
  await act(async () => picker.onChoose({ axis: "x", line: { id, point: point - BLEED_SHIFT }, edge: "left" }));
  const start = measured("name").x;
  for (let i = 1; i <= 5; i++) await act(async () => probe.rulers!.onMoveManual(id, point + i, i > 1));
  expect(measured("name").x).toBeCloseTo(start + 5);
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
  });
  expect(measured("name").x).toBeCloseTo(start);
});

// A bleed change sends a custom guide's point through a page/document round
// trip, which can come back one ulp off. Two layers on what is visibly one
// line must stay one guide that drags them together, under the stored id.
it("keeps layers on one custom guide when their stored points differ by float noise", async () => {
  await mountEditor();
  await act(async () => probe.rulers!.onAddManual("x", 220));
  const { id, point } = probe.rulers!.manual[0];
  const line = { id, point: point - BLEED_SHIFT };
  const drifted = { id, point: line.point * (1 + Number.EPSILON) };
  expect(drifted.point).not.toBe(line.point);
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  await act(async () => (await startPicking()).onChoose({ axis: "x", line, edge: "left" }));
  await act(async () => probe.preview!.onPick("volume", {}));
  await act(async () => (await startPicking()).onChoose({ axis: "x", line: drifted, edge: "left" }));
  expect(probe.rulers!.manual.map((g) => g.id)).toEqual([id]);
  await act(async () => probe.rulers!.onMoveManual(id, point + 15));
  expect(measured("name").x).toBeCloseTo(line.point + 15);
  expect(measured("volume").x).toBeCloseTo(line.point + 15);
});

// The guide row's ≠ gives every selected layer the shown layer's guide. Like
// a constraint change, each layer stays where it is: its offset is converted
// to the new guide instead of being copied or kept as a number.
it("matching a mixed guide anchors the peers to it without moving them", async () => {
  await mountEditor();
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  const picker = await startPicking();
  await act(async () => picker.onChoose({ axis: "x", line: "left", edge: "left" }));
  await act(async () => { probe.preview!.onDrag("name", 12, 0, true); });
  await act(async () => probe.preview!.onPick("volume", {}));
  await act(async () => probe.preview!.onPick("name", { toggle: true }));
  const before = measured("volume");
  const match = document.querySelector<HTMLButtonElement>('[aria-label="Selected layers differ. Click to set Vertical guide on all of them."]')!;
  await act(async () => match.click());
  const volume = probe.preview!.layers.find((l) => l.id === "volume")!;
  expect(volume.guideX).toEqual({ line: "left", edge: "left" });
  expect(measured("volume").x).toBeCloseTo(before.x, 2);
});

it("matching a mixed guide to none detaches the peers in place", async () => {
  await mountEditor();
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  const picker = await startPicking();
  await act(async () => picker.onChoose({ axis: "x", line: "left", edge: "left" }));
  await act(async () => probe.preview!.onPick("volume", { toggle: true }));
  const before = measured("name");
  const match = document.querySelector<HTMLButtonElement>('[aria-label="Selected layers differ. Click to set Vertical guide on all of them."]')!;
  await act(async () => match.click());
  const name = probe.preview!.layers.find((l) => l.id === "name")!;
  expect(layerTarget(name, "x")).toBeUndefined();
  expect(measured("name").x).toBeCloseTo(before.x, 1);
});

// The ruler keeps a free copy of a guide under its owners. Moving the owned
// guide must move that copy too, or removing the last owner brings the line
// back at its pre-move point.
it("keeps a moved guide where it was moved once its last layer is removed", async () => {
  await mountEditor();
  await act(async () => probe.rulers!.onAddManual("x", 220));
  const { id, point } = probe.rulers!.manual[0];
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  await act(async () => (await startPicking()).onChoose({ axis: "x", line: { id, point: point - BLEED_SHIFT }, edge: "left" }));
  await act(async () => probe.rulers!.onMoveManual(id, point + 15));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Remove layer"]')!.click());
  expect(probe.rulers!.manual).toEqual([{ id, axis: "x", point: point + 15 }]);
});

// A locked layer cannot be moved on the canvas; dragging or stepping the
// guide it hangs from must not move it either.
it("does not move a locked layer by moving its guide", async () => {
  await mountEditor();
  await act(async () => probe.rulers!.onAddManual("x", 220));
  const { id, point } = probe.rulers!.manual[0];
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  await act(async () => (await startPicking()).onChoose({ axis: "x", line: { id, point: point - BLEED_SHIFT }, edge: "left" }));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Locked"]')!.click());
  const before = measured("name").x;
  await act(async () => probe.rulers!.onMoveManual(id, point + 15));
  expect(measured("name").x).toBeCloseTo(before);
});


// Hovering a guide only previews: the past-the-edge warning describes the
// document, which has not changed until a guide is chosen.
it("does not flag a layer past the edge for a guide it is only previewing", async () => {
  await mountEditor();
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  const picker = await startPicking();
  await act(async () => picker.onPreview({ axis: "x", line: "right", edge: "left" }));
  expect(measured("name").x).toBeCloseTo(picker.guides.right);
  expect(document.body.textContent).not.toContain("Runs past the label edge");
});

// A dragged guide lands on whole output pixels (72 / OUTPUT_DPI pt, 0.12pt
// at 600 DPI), in model points, not wherever the pointer's float landed:
// the #130 rule for drags, on a grid that is also the 0.01pt model grid.
it("snaps added and moved guides to whole output pixels", async () => {
  const px = 72 / OUTPUT_DPI;
  const onGrid = (v: number) => {
    expect(v / px).toBeCloseTo(Math.round(v / px), 9);
    expect(v).toBe(roundToStep(v, PT_STEP));
  };
  await mountEditor();
  await act(async () => probe.rulers!.onAddManual("x", 220.0567));
  const { id, point } = probe.rulers!.manual[0];
  expect((point - BLEED_SHIFT) / px).toBeCloseTo(Math.round((point - BLEED_SHIFT) / px), 6);
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  await act(async () => (await startPicking()).onChoose({ axis: "x", line: { id, point: point - BLEED_SHIFT }, edge: "left" }));
  await act(async () => probe.rulers!.onMoveManual(id, point + 15.123456789));
  const saved = probe.preview!.layers.find((l) => l.id === "name")!.guideX as { line: { point: number } };
  onGrid(saved.line.point);
});

// Arrow keys step a guide by exact points (1, or 10 with Shift); only a
// pointer drop snaps to output pixels.
it("moves a guide by exact points from the keyboard", async () => {
  await mountEditor();
  await act(async () => probe.rulers!.onAddManual("x", 220));
  const { id, point } = probe.rulers!.manual[0];
  await act(async () => probe.preview!.onPick("name", {}));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click());
  await act(async () => (await startPicking()).onChoose({ axis: "x", line: { id, point: point - BLEED_SHIFT }, edge: "left" }));
  const line = () => (probe.preview!.layers.find((l) => l.id === "name")!.guideX as { line: { point: number } }).line.point;
  const start = line();
  await act(async () => probe.rulers!.onMoveManual(id, probe.rulers!.manual[0].point + 1, false));
  expect(line()).toBe(roundToStep(start + 1, PT_STEP));
});
