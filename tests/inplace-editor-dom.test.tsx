// inplace-editor-dom.test.tsx — the on-canvas text editor
// (src/components/PreviewCompare.tsx) sets its type the way the preview
// under it paints: unkerned, like drawPlate and the PDF (#86, #144). Mounted
// through react-dom/client + act, matching tests/rulers-dom.test.tsx.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewCompare } from "../src/components/PreviewCompare";
import { paneBounds, toolbarPosition } from "../src/components/inspectorPlacement";
import { inkOf, textStroke } from "../src/components/previewOverlay";
import { strokeSpec } from "../src/plan";
import type { CanvasRenderSource } from "../src/canvas/draw";
import { PAGE } from "../src/layout";
import type { Layer, TextLine } from "../src/model/layers";
import type { Patch } from "../src/components/LayerInspectorControls";
import { boxOfLayer, lolevLayers, measure, planAssets } from "./fixtures";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
});

const W = 800;
const H = (W * PAGE.h) / PAGE.w;
const rect = { x: 0, y: 0, left: 0, top: 0, right: W, bottom: H, width: W, height: H, toJSON: () => ({}) } as DOMRect;

/** Mount the preview and double-click the centre of one text layer's box.
 *  `editLayerOf` stands in for App's shownLayer (what the label holds). */
function openEditor(id: string, opts: {
  layers?: Layer[]; editLayerOf?: (l: Layer) => Layer;
  drawAssets?: CanvasRenderSource["drawAssets"];
  onEditText?: (id: string, lines: TextLine[], first: boolean) => void;
  onEditCommit?: (id: string) => void;
  onTabOut?: (id: string) => boolean;
  onEditType?: (id: string, patch: Patch, first: boolean) => boolean;
} = {}) {
  const layers = opts.layers ?? lolevLayers();
  const source: CanvasRenderSource = {
    m: measure, planAssets, drawAssets: opts.drawAssets ?? {}, skip: new Set<string>(), fontCss: "Test",
  };
  const noop = () => {};
  const snap = () => ({ x: null, y: null, dx: 0, dy: 0 });
  const render = (nextLayers: Layer[]) => act(() => {
    root.render(createElement(PreviewCompare, {
      canvasRender: source, layers: nextLayers, editLayerOf: opts.editLayerOf ?? ((l) => l), selected: [], onPick: noop,
      onEditText: opts.onEditText ?? noop, onEditUppercase: noop,
      onEditCommit: opts.onEditCommit ?? noop,
      onEditType: opts.onEditType,
      onTabOut: opts.onTabOut,
      onDrag: snap, onDragCancel: noop, onResize: snap, onEditSession: noop,
      cornerRadiusPct: 0, zoom: 1, bleedIn: 0, unit: "in",
    } as Parameters<typeof PreviewCompare>[0]));
  });
  render(layers);
  const sheet = container.querySelector<HTMLDivElement>('[data-slot="label-sheet"]')!;
  sheet.getBoundingClientRect = () => rect;
  const b = boxOfLayer(id, layers, measure, planAssets)!;
  act(() => {
    sheet.dispatchEvent(new MouseEvent("dblclick", {
      bubbles: true,
      clientX: ((b.x + b.w / 2) / PAGE.w) * W,
      clientY: ((b.y + b.h / 2) / PAGE.h) * H,
    }));
  });
  return render;
}

describe("in-place soft proof", () => {
  it("proofs editing fills and outer strokes independently of their white-ink assignments", () => {
    const style = { fill: "#F3CD80", layer: "white", stroke: "#112233", strokeLayer: "white" } as const;
    const proof = { color: vi.fn((fill: unknown) => fill === style.fill ? "#123456" : "#654321") };
    expect(inkOf(style, proof)).toBe("#123456");
    expect(textStroke(strokeSpec(style), proof)?.WebkitTextStroke).toContain("#654321");
    expect(inkOf(style)).toBe("#FFFFFF");
    expect(textStroke(strokeSpec(style))?.WebkitTextStroke).toContain("#112233");
  });

  it("repaints rich runs when the active proof changes, including white-underlay runs", () => {
    const proof = { color: vi.fn(() => "#123456") };
    const drawAssets: CanvasRenderSource["drawAssets"] = { proof };
    const layers = lolevLayers().map((layer) => layer.id === "name" && layer.kind === "text"
      ? { ...layer, lines: [{ ...layer.lines[0], text: "Aurora _White_" }] } : layer);
    const render = openEditor("name", { layers, drawAssets });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    expect(field.firstElementChild!.getAttribute("style")).toContain("color: #123456");
    expect(field.querySelector<HTMLElement>('span[data-white="true"]')!.style.color).toBe("#123456");
    drawAssets.proof = { color: vi.fn(() => "#654321") };
    render(layers);
    expect(field.firstElementChild!.getAttribute("style")).toContain("color: #654321");
  });

  it("proofs plain field artwork but leaves its document fill intact", () => {
    const proof = { color: vi.fn(() => "#123456") };
    const onEditText = vi.fn();
    const layers = lolevLayers();
    const storedFill = layers.filter((layer) => layer.kind === "text").find((layer) => layer.id === "styleLine")!.style.fill;
    openEditor("styleLine", { layers, drawAssets: { proof }, onEditText });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit style text"]')!;
    expect(input.parentElement!.parentElement!.style.color).toBe("#123456");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Lager");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onEditText.mock.lastCall?.[1][0].fill).toBe(storedFill);
  });
});

describe("rich session type controls", () => {
  const withName = (layer: Layer) => layer.kind === "text"
    ? { ...layer, lines: [{ ...layer.lines[0], text: "Aurora" }] } : layer;
  const selectText = (field: HTMLElement, start: number, end: number) => act(() => {
    const node = document.createTreeWalker(field.firstElementChild!, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const sel = window.getSelection()!;
    sel.removeAllRanges(); sel.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });

  it("types size without replacing text nodes, then formats the remembered selection in the same undo session", () => {
    const onEditText = vi.fn(), onEditType = vi.fn(() => true), onEditCommit = vi.fn();
    openEditor("name", {
      onEditText, onEditType, onEditCommit,
      editLayerOf: withName,
    });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    const node = field.firstElementChild!.firstChild!;
    selectText(field, 1, 4);
    const size = document.querySelector<HTMLInputElement>("#inline-name-size")!;
    act(() => {
      size.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0, isPrimary: true }));
      size.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(size, "42");
      size.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.activeElement).toBe(size);
    expect(field.firstElementChild!.firstChild).toBe(node);
    expect(onEditType.mock.lastCall).toEqual(["name", { size: 42 }, true]);
    expect(onEditCommit).not.toHaveBeenCalled();
    act(() => { document.querySelector<HTMLButtonElement>('[aria-label="Toggle bold"]')!.click(); });
    expect(document.activeElement).toBe(field);
    expect(window.getSelection()!.toString()).toBe("uro");
    expect(onEditText.mock.lastCall?.[1][0].text).toBe("A**uro**ra");
    expect(onEditText.mock.lastCall?.[2]).toBe(false);
    act(() => { document.querySelector<HTMLButtonElement>('[aria-label="Toggle bold"]')!.click(); });
    expect(window.getSelection()!.toString()).toBe("uro");
    expect(onEditText.mock.lastCall?.[1][0].text).toBe("Aurora");
    act(() => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onEditCommit.mock.calls).toEqual([["name"]]);
  });

  it("keeps portaled font choices inside the session and restores the text selection after choosing", async () => {
    const onEditType = vi.fn(() => true), onEditCommit = vi.fn();
    openEditor("name", {
      onEditType, onEditCommit,
      editLayerOf: withName,
    });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    selectText(field, 1, 4);
    act(() => {
      const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Quick Font"]')!;
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0, isPrimary: true }));
      trigger.click();
    });
    const popup = document.querySelector<HTMLElement>('[data-slot="inline-font-list"]')!;
    expect(popup).not.toBeNull();
    const option = Array.from(popup.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((el) => el.textContent === "Barlow Condensed")!;
    act(() => {
      option.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0, isPrimary: true }));
      option.click();
    });
    expect(container.querySelector("[contenteditable]")).toBe(field);
    expect(onEditType.mock.lastCall).toEqual(["name", { fontFamily: "barlow-condensed" }, true]);
    expect(onEditCommit).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
    expect(window.getSelection()!.toString()).toBe("uro");
    act(() => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
    expect(onEditCommit.mock.calls).toEqual([["name"]]);
  });

  it("Escape dismisses the font list before it ends the rich session", async () => {
    const onEditCommit = vi.fn();
    openEditor("name", { onEditType: vi.fn(() => true), onEditCommit, editLayerOf: withName });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    selectText(field, 0, 2);
    act(() => { document.querySelector<HTMLButtonElement>('[aria-label="Quick Font"]')!.click(); });
    const popup = document.querySelector<HTMLElement>('[data-slot="inline-font-list"]')!;
    const search = popup.querySelector<HTMLInputElement>("input")!;
    act(() => {
      search.focus();
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
    expect(container.querySelector("[contenteditable]")).toBe(field);
    expect(window.getSelection()!.toString()).toBe("Au");
    expect(onEditCommit).not.toHaveBeenCalled();
    act(() => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(container.querySelector("[contenteditable]")).toBeNull();
  });

  it("places the caret at the clicked point when continuing into another text layer", () => {
    openEditor("name");
    const original = document.caretPositionFromPoint;
    let queried: { x: number; y: number } | undefined;
    document.caretPositionFromPoint = ((x: number, y: number) => {
      queried = { x, y };
      const field = container.querySelector<HTMLElement>('[aria-label="Edit description text"]')!;
      const node = document.createTreeWalker(field, NodeFilter.SHOW_TEXT).nextNode()!;
      return { offsetNode: node, offset: 3 };
    }) as typeof document.caretPositionFromPoint;
    try {
      const b = boxOfLayer("description", lolevLayers(), measure, planAssets)!;
      const x = ((b.x + b.w / 2) / PAGE.w) * W;
      const y = ((b.y + b.h / 2) / PAGE.h) * H;
      const sheet = container.querySelector<HTMLElement>('[data-slot="label-sheet"]')!;
      const init = { bubbles: true, clientX: x, clientY: y, pointerType: "mouse", button: 0, isPrimary: true };
      act(() => { sheet.dispatchEvent(new PointerEvent("pointerdown", init)); });
      act(() => { sheet.dispatchEvent(new PointerEvent("pointerup", init)); });
      act(() => { sheet.dispatchEvent(new MouseEvent("click", init)); });
      const field = container.querySelector<HTMLElement>('[aria-label="Edit description text"]')!;
      expect(document.activeElement).toBe(field);
      expect(queried).toEqual({ x, y });
      expect(field.contains(window.getSelection()!.anchorNode)).toBe(true);
      expect(window.getSelection()!.anchorOffset).toBe(3);
    } finally {
      document.caretPositionFromPoint = original;
    }
  });

  // Undo with focus in the pill changes the layer under an open session: the
  // field must show it, or the next keystroke sends the undone text back.
  it("shows an undo made from the pill and keeps the remembered selection", () => {
    const named = (text: string) => lolevLayers().map((layer) => layer.id === "name" && layer.kind === "text"
      ? { ...layer, lines: [{ ...layer.lines[0], text, bold: false, header: false }] } : layer);
    let emitted: TextLine[] | undefined;
    const render = openEditor("name", { layers: named("Aurora"), onEditType: vi.fn(() => true), onEditText: (_id, lines) => { emitted = lines; } });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    // A keystroke echoed back by the document does not reseed the field.
    act(() => {
      field.firstElementChild!.firstChild!.textContent = "Auroras";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const node = field.firstElementChild!.firstChild!;
    render(named(emitted![0].text));
    expect(field.firstElementChild!.firstChild).toBe(node);
    selectText(field, 1, 4);
    const size = document.querySelector<HTMLInputElement>("#inline-name-size")!;
    act(() => { size.focus(); });
    render(named("Borealis"));
    expect(field.textContent).toBe("Borealis");
    act(() => { document.querySelector<HTMLButtonElement>('[aria-label="Toggle bold"]')!.click(); });
    expect(window.getSelection()!.toString()).toBe("ore");
    expect(emitted![0].text).toBe("B**ore**alis");
  });

  // Tab from Size reaches the pill's next control; only a commit or a picker
  // closing hands focus back to the text.
  it("lets focus move from the pill's Size field to its next control", () => {
    openEditor("name", { onEditType: vi.fn(() => true), editLayerOf: withName });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    selectText(field, 1, 4);
    const size = document.querySelector<HTMLInputElement>("#inline-name-size")!;
    const finish = document.querySelector<HTMLButtonElement>('[aria-label="Finish editing"]')!;
    act(() => { size.focus(); });
    // happy-dom's focus() sends no relatedTarget, so send the browser's focusout.
    act(() => { size.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: finish })); });
    expect(document.activeElement).not.toBe(field);
  });

  // Text that grows (or a layer that moves) under the pill mid-session moves
  // the pill off it; elsewhere the pill holds still.
  it("moves the pill off the layer's box only when the box runs under it", () => {
    const layers = lolevLayers();
    const render = openEditor("name", { layers, onEditType: vi.fn(() => true) });
    const pill = document.querySelector<HTMLElement>('[aria-label="Finish editing"]')!.closest<HTMLElement>(".fixed")!;
    pill.getBoundingClientRect = () => {
      const left = parseFloat(pill.style.left), top = parseFloat(pill.style.top);
      return { left, top, right: left + 200, bottom: top + 40, width: 200, height: 40, x: left, y: top, toJSON: () => ({}) } as DOMRect;
    };
    const movedBy = (dy: number) => layers.map((layer) => layer.id === "name" && layer.kind === "text"
      ? { ...layer, y: (typeof layer.y === "number" ? layer.y : 0) + dy } : layer);
    const start = pill.style.top;
    // Away from the pill (it sits above): it holds still.
    render(movedBy(50));
    expect(pill.style.top).toBe(start);
    // Up into the pill: it moves off.
    render(movedBy(-30));
    expect(pill.style.top).not.toBe(start);
    // Scrubbing the pill's own Size holds it under the pointer.
    const moved = pill.style.top;
    act(() => { document.querySelector<HTMLInputElement>("#inline-name-size")!.focus(); });
    render(movedBy(-60));
    expect(pill.style.top).toBe(moved);
  });

  // A same-value type patch (re-picking the current font) records no undo
  // step, so the session's next edit must still open one.
  it("opens the undo step on the first real edit after a no-op type change", () => {
    const onEditText = vi.fn();
    openEditor("name", { onEditText, onEditType: vi.fn(() => false), editLayerOf: withName });
    const size = document.querySelector<HTMLInputElement>("#inline-name-size")!;
    act(() => {
      size.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(size, "42");
      size.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    act(() => {
      field.innerHTML = "<div>Peregrine</div>";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onEditText.mock.lastCall?.[2]).toBe(true);
  });

  // Before Safari 17, getRangeAt returns a copy: the new run must still end
  // up selected, so the toggle reads pressed and a second press undoes it.
  it("selects a new bold run where getRangeAt returns a copy", () => {
    const onEditText = vi.fn();
    openEditor("name", { onEditText, editLayerOf: withName });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    selectText(field, 1, 4);
    const real = Selection.prototype.getRangeAt;
    const copy = vi.spyOn(Selection.prototype, "getRangeAt").mockImplementation(function (this: Selection, i: number) {
      return real.call(this, i).cloneRange();
    });
    try {
      act(() => { document.querySelector<HTMLButtonElement>('[aria-label="Toggle bold"]')!.click(); });
      expect(onEditText.mock.lastCall?.[1][0].text).toBe("A**uro**ra");
      copy.mockRestore();
      expect(window.getSelection()!.toString()).toBe("uro");
    } finally {
      copy.mockRestore();
    }
  });

  it("names the field by the layer's title, like the plain box and the T button", () => {
    openEditor("name", { editLayerOf: (l) => ({ ...withName(l), title: "Beer Name" }) });
    expect(container.querySelector('[aria-label="Edit beer name text"]')?.getAttribute("contenteditable")).toBe("true");
  });

  it("repaints face weights without replacing the focused run or its selection", () => {
    const layers = lolevLayers().filter((layer) => layer.id === "name").map((layer) => layer.kind === "text"
      ? { ...layer, lines: [{ ...layer.lines[0], text: "Aurora", bold: false, header: false }] } : layer);
    const render = openEditor("name", { layers });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    const line = field.firstElementChild as HTMLElement;
    const node = line.firstChild!;
    selectText(field, 0, 2);
    render(layers.map((layer) => layer.kind === "text"
      ? { ...layer, fontFamily: "barlow-condensed" as const, faces: { base: "regular", bold: "bold" } as const } : layer));
    expect(field.firstElementChild).toBe(line);
    expect(line.firstChild).toBe(node);
    expect(line.style.fontWeight).toBe("400");
    expect(field.parentElement!.style.fontFamily).toBe("LabelFont-barlow-condensed");
    expect(window.getSelection()!.toString()).toBe(node.textContent!.slice(0, 2));
  });
});

describe("soft wrapping in the in-place editor", () => {
  it.each([0, 90] as const)("keeps a justified paragraph editable as one value at %i degrees", (rotation) => {
    const warning = lolevLayers().find((l) => l.id === "warning")!;
    if (warning.kind !== "text") throw new Error("Expected a text warning");
    const onEditText = vi.fn();
    const layer = { ...warning, rotation, width: 100, x: 100, y: 180 };
    openEditor(layer.id, { layers: [layer], onEditText });
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    const paragraph = field.firstElementChild!;
    for (const part of [paragraph, paragraph.querySelector("span")!]) {
      expect(getComputedStyle(part).whiteSpace).toBe("pre-wrap");
      expect(getComputedStyle(part).textAlign).toBe("justify");
    }
    act(() => {
      paragraph.append(" More text.");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onEditText.mock.lastCall?.[1].map((line: TextLine) => line.text))
      .toEqual([`${warning.lines[0].text} More text.`]);
  });

  it("does not wrap a layer with no width at the sheet edge", () => {
    openEditor("description");
    const field = container.querySelector<HTMLElement>("[contenteditable]")!;
    expect(getComputedStyle(field.firstElementChild!).whiteSpace).toBe("pre");
  });
});

it("shows the opening line's formatting and toggles it before any caret movement", () => {
  const onEditText = vi.fn();
  openEditor("name", {
    editLayerOf: (layer) => layer.kind === "text"
      ? { ...layer, lines: [{ ...layer.lines[0], text: "Aurora", bold: true }] } : layer,
    onEditText,
  });
  const bold = document.querySelector<HTMLButtonElement>('[aria-label="Toggle bold"]')!;
  expect(bold.getAttribute("aria-pressed")).toBe("true");
  act(() => { bold.click(); });
  expect(bold.getAttribute("aria-pressed")).toBe("false");
  const line = onEditText.mock.lastCall?.[1][0];
  expect(line.text).toBe("Aurora");
  expect(line.bold).toBeFalsy();
});

it("keeps the touch toolbar below top-edge text and inside the right edge", () => {
  const sheet = new DOMRect(window.innerWidth - PAGE.w, 0, PAGE.w, PAGE.h);
  const layer = { x: PAGE.w - 40, y: 10, w: 36, h: 25 };
  const pill = new DOMRect(0, 0, 194, 54);
  const pos = toolbarPosition(sheet, layer, paneBounds(), pill.width, pill.height);
  expect(pos.top).toBeGreaterThan(layer.y + layer.h);
  expect(pos.left + pill.width).toBeLessThan(window.innerWidth);
});

describe("in-place text editor kerning (#144)", () => {
  it("the rich-text field sets its type unkerned", () => {
    openEditor("name");
    const field = document.querySelector<HTMLElement>('[aria-label="Edit name text"]');
    expect(field).not.toBeNull();
    expect(field!.parentElement!.getAttribute("style")).toContain("font-kerning: none");
  });

  it("the single-line input field sets its type unkerned", () => {
    openEditor("abv");
    const input = container.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
    expect(input!.closest<HTMLElement>("[style*='font-family']")!.getAttribute("style")).toContain("font-kerning: none");
  });
});

// UX audit #17 — the canvas box stripped anything but digits and "." and never
// showed the error the sidebar does, so 150% ABV looked accepted.
describe("in-place number/code field validation", () => {
  /** The ABV layer as the label holds it: `text`, optionally re-typed. */
  const holding = (text: string, extra: Partial<Layer> = {}) => (l: Layer): Layer =>
    l.id === "abv" && l.kind === "text"
      ? { ...l, ...extra, lines: [{ ...l.lines[0], text }] } as Layer : l;

  it("selects the number, keeps its fraction on arrow steps and tabs to the next layer", () => {
    const onEditText = vi.fn(), onTabOut = vi.fn(() => true);
    openEditor("abv", { editLayerOf: holding("5.8"), onEditText, onTabOut });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    act(() => { input.focus(); });
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
    expect(onEditText.mock.lastCall?.[1][0].text).toBe("6.8");
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })); });
    expect(onTabOut).toHaveBeenCalledWith("abv");
    expect(input.isConnected).toBe(false);
  });

  it("accepts a comma decimal without a validation error", () => {
    openEditor("abv", { editLayerOf: holding("5,8") });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    expect(input.value).toBe("5,8");
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBeNull();
  });

  it.each([
    ["5,8", "ArrowUp", {}, "6,8"],
    ["5,80", "ArrowDown", {}, "4,80"],
    ["5,00", "ArrowUp", {}, "6,00"],
    ["5,80", "ArrowUp", { max: 6.25 }, "6,25"],
    ["5,80", "ArrowDown", { min: 5.25 }, "5,25"],
    ["5,80", "ArrowUp", { max: 6 }, "6,00"],
    ["5,8", "ArrowUp", { max: 6.125 }, "6,125"],
  ] as const)("steps %s with %s within %j to %s keeping comma precision", (value, key, bounds, expected) => {
    const onEditText = vi.fn();
    openEditor("abv", { editLayerOf: holding(value, bounds), onEditText });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    expect(onEditText.mock.lastCall?.[1][0].text).toBe(expected);
  });

  it.each(["5,8.0", "5.8,0", "5,,8", "5,", "1e1", "0x10"])(
    "leaves invalid decimal %s unchanged on an arrow step", (value) => {
      const onEditText = vi.fn();
      openEditor("abv", { editLayerOf: holding(value), onEditText });
      const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
      expect(input.getAttribute("aria-invalid")).toBe("true");
      act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
      expect(onEditText).not.toHaveBeenCalled();
    },
  );

  it("keeps the typed precision on an arrow step (5.0 → 6.0)", () => {
    const onEditText = vi.fn();
    openEditor("abv", { editLayerOf: holding("5.0"), onEditText });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
    expect(onEditText.mock.lastCall?.[1][0].text).toBe("6.0");
  });

  it("steps to a fractional bound as authored rather than rounding past it", () => {
    const onEditText = vi.fn();
    openEditor("abv", { editLayerOf: holding("9", { max: 9.5 }), onEditText });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
    expect(onEditText.mock.lastCall?.[1][0].text).toBe("9.5");
  });

  // WebKit sends the Enter that confirms an IME candidate after compositionend,
  // with isComposing false but keyCode 229: it must not end the session.
  it("keeps the session open on WebKit's IME-confirming Enter", () => {
    openEditor("styleLine");
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit style text"]')!;
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true })); });
    expect(input.isConnected).toBe(true);
  });

  it("flags an out-of-range number under the box, like the sidebar", () => {
    openEditor("abv", { editLayerOf: holding("150") });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(input.getAttribute("aria-describedby")!);
    expect(error?.textContent).toBe("Must be at most 20.");
    // Outside the rotated row, so it reads level whatever the layer's turn.
    expect(input.parentElement!.contains(error)).toBe(false);
    // Room below a box near the top-left: the chip hangs under it.
    expect(error!.className).toMatch(/\btop-full\b.*\bleft-0\b/);
  });

  it("keeps a rotated layer's error level, outside the turned row", () => {
    // Turned, the ABV column runs down over the description: stack it on top
    // so the double-click lands on it.
    const layers = lolevLayers();
    const abv = { ...layers.find((l) => l.id === "abv")!, rotation: 90 } as Layer;
    openEditor("abv", {
      layers: [...layers.filter((l) => l.id !== "abv"), abv], editLayerOf: holding("150", { rotation: 90 }),
    });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    const row = input.parentElement!;
    expect(row.getAttribute("style")).toContain("rotate(-90deg)");
    const error = document.getElementById(input.getAttribute("aria-describedby")!)!;
    expect(error.textContent).toBe("Must be at most 20.");
    expect(row.contains(error)).toBe(false);
    expect(error.closest("[style*='rotate']")).toBeNull();
  });

  it("flips the error above the box at the sheet's bottom-right, where below would clip", () => {
    const moved = (l: Layer): Layer =>
      (l.id === "abv" ? { ...l, x: PAGE.w * 0.75, y: PAGE.h - 12 } as Layer : l);
    openEditor("abv", { layers: lolevLayers().map(moved), editLayerOf: (l) => holding("150")(moved(l)) });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    const error = document.getElementById(input.getAttribute("aria-describedby")!)!;
    expect(error.className).toMatch(/\bbottom-full\b.*\bright-0\b/);
    expect(error.className).not.toMatch(/\btop-full\b|\bleft-0\b/);
  });

  it("keeps what was typed instead of stripping it", () => {
    const onEditText = vi.fn();
    openEditor("abv", { onEditText });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "5,8");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onEditText.mock.lastCall?.[1][0].text).toBe("5,8");
  });

  it("flags a bad code and says nothing while the box is empty", () => {
    openEditor("abv", { editLayerOf: holding("123", { input: "code", symbology: "upc-a" }) });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(container.textContent).toMatch(/12 digits/);
    act(() => { root.unmount(); });
    root = createRoot(container);
    openEditor("abv", { editLayerOf: holding("") });
    const empty = container.querySelector<HTMLInputElement>('[aria-label="Edit abv text"]')!;
    expect(empty.getAttribute("aria-invalid")).toBeNull();
    expect(empty.getAttribute("aria-describedby")).toBeNull();
  });
});

// UX audit (2026-10) #2 — Style (a layer with choices) opened the rich lines
// field on the canvas, which applies every keystroke, and every apply learned
// a choice. The canvas now opens the plain box the sidebar's picker field is,
// and reports the session's COMMIT once, when it ends, so App learns only the
// final value.
describe("in-place session on a choice field (Style)", () => {
  const type = (input: HTMLInputElement, text: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("opens the plain box, as the sidebar does, not the rich lines field", () => {
    openEditor("styleLine");
    expect(container.querySelector('[aria-label="Edit style text"]')?.tagName).toBe("INPUT");
    expect(container.querySelector("[contenteditable]")).toBeNull();
  });

  it("switches to the rich field when the open layer turns rich mid-session", () => {
    const layers = lolevLayers();
    const render = openEditor("styleLine", { layers });
    const rich = layers.map((layer) => layer.id === "styleLine" && layer.kind === "text"
      ? { ...layer, choices: undefined } : layer);
    render(rich);
    expect(container.querySelector('[aria-label="Edit style text"]')?.getAttribute("contenteditable")).toBe("true");
  });

  // A press in the box beside the narrow input must not drop focus to <body>,
  // where Backspace is Remove Layer.
  it("keeps focus in the input on a press inside the box but off the input", () => {
    openEditor("styleLine");
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit style text"]')!;
    const box = input.parentElement!.parentElement!;
    const down = (target: Element) => {
      const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      act(() => { target.dispatchEvent(e); });
      return e.defaultPrevented;
    };
    act(() => { input.blur(); });
    expect(down(box)).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(down(input.parentElement!)).toBe(true);
    // A press on the value itself still places the caret.
    expect(down(input)).toBe(false);
  });

  it.each(["#123456", "none"] as const)("preserves the outer stroke setting (%s) while editing", (stroke) => {
    openEditor("styleLine", {
      editLayerOf: (layer) => layer.kind === "text" ? {
        ...layer, style: { ...layer.style, stroke },
        lines: [{ ...layer.lines[0], text: "Lager" }],
      } : layer,
    });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit style text"]')!;
    // happy-dom drops -webkit-text-stroke but exposes the stroke-before-fill order.
    expect(input.parentElement!.style.paintOrder).toBe(stroke === "none" ? "" : "stroke fill");
  });

  it("commits once when the session ends, however many keystrokes it took", () => {
    const onEditText = vi.fn();
    const onEditCommit = vi.fn();
    openEditor("styleLine", { onEditText, onEditCommit });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit style text"]')!;
    for (const t of ["L", "La", "Lag", "Lage", "Lager"]) type(input, t);
    expect(onEditText).toHaveBeenCalledTimes(5);
    expect(onEditCommit).not.toHaveBeenCalled();
    act(() => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
    expect(onEditCommit.mock.calls).toEqual([["styleLine"]]);
  });

});

// UX decision (2026-10): Escape in a canvas text editor used to cancel the
// session and throw the typing away. Like Figma and Illustrator it now KEEPS
// the text and leaves the editor — the same end as Enter or a click away, so
// the session commits once and stays one undo step (App's side of that is in
// tests/app-v3-dom.test.tsx).
describe("Escape ends an in-place session keeping the text", () => {
  const escape = (el: Element) => act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

  it("in the plain box: the typing stays and the session commits once", () => {
    const onEditText = vi.fn();
    const onEditCommit = vi.fn();
    openEditor("styleLine", { onEditText, onEditCommit });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Edit style text"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Lager");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    escape(input);
    expect(container.querySelector('[aria-label="Edit style text"]')).toBeNull();
    expect(onEditText.mock.lastCall?.[1][0].text).toBe("Lager");
    expect(onEditCommit.mock.calls).toEqual([["styleLine"]]);
  });

  it("in the rich field: the typing stays and the session commits once", () => {
    const onEditText = vi.fn();
    const onEditCommit = vi.fn();
    openEditor("name", { onEditText, onEditCommit });
    const field = container.querySelector<HTMLElement>('[aria-label="Edit name text"]')!;
    act(() => {
      field.innerHTML = "<div>Peregrine</div>";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    escape(field);
    expect(container.querySelector('[aria-label="Edit name text"]')).toBeNull();
    expect(onEditText.mock.lastCall?.[1][0].text).toBe("Peregrine");
    expect(onEditCommit.mock.calls).toEqual([["name"]]);
  });

  it("with nothing typed: the editor closes and commits nothing", () => {
    const onEditCommit = vi.fn();
    openEditor("styleLine", { onEditCommit });
    escape(container.querySelector('[aria-label="Edit style text"]')!);
    expect(container.querySelector('[aria-label="Edit style text"]')).toBeNull();
    expect(onEditCommit).not.toHaveBeenCalled();
  });
});
