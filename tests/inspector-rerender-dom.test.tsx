// Inspector fields must keep up with edits and dispatch to the current label.
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import type { Layer, TextLayer } from "../src/model/layers";

const preview = vi.hoisted(() => ({
  canvasRender: null as unknown,
  onDrag: vi.fn(),
  onDragCancel: vi.fn(),
}));
vi.mock("../src/components/PreviewCompare", () => ({
  SNAP_PT: 6,
  PreviewCompare: (p: typeof preview) => { Object.assign(preview, p); return null; },
}));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadFonts: async () => {
    const regular = new Uint8Array(readFileSync("src/assets/fonts/Poppins-Regular.ttf"));
    return { regular, semibold: regular, bold: regular };
  },
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
  FONT_URLS: { poppins: {}, "barlow-condensed": {} },
}));
import { DocumentEditor } from "../src/App";
import { LayerInspector } from "../src/components/LayerInspector";
import { setLanguage, t } from "../src/i18n";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

describe("in the app", () => {
  const mount = async () => {
    const onMeta = vi.fn();
    await act(async () => {
      root.render(createElement(DocumentEditor, {
        active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta,
        saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
        onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
        onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
      }));
    });
    await act(async () => {
      (container.querySelector('[data-layer-id="name"] [data-slot="sidebar-menu-button"]') as HTMLButtonElement).click();
    });
    return () => onMeta.mock.lastCall?.[0].title;
  };

  it("keeps the draft title current without interrupting an ongoing name edit", async () => {
    const title = await mount();
    await act(async () => { document.getElementById("name-content")!.click(); });
    const editor = document.querySelector('[contenteditable="true"]') as HTMLElement;
    const typeText = (text: string) => act(async () => {
      editor.innerHTML = `<div>${text}</div>`;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    for (const text of ["P", "Pe", "Per", "Pere"]) {
      await typeText(text);
      expect(title()).toBe(text);
      expect(document.activeElement).toBe(editor);
    }
  });

  it("tracks horizontal movement in Position and restores the original coordinates on cancel", async () => {
    await mount();
    // Gestures measure boxes off the canvas assets, which load after mount.
    await vi.waitFor(() => expect(preview.canvasRender).not.toBeNull(), { timeout: 30_000 });
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Position"]')!.click(); });
    const coordinate = (axis: string) => Number(document.querySelector<HTMLInputElement>(`#name-${axis}`)!.value);
    const x = coordinate("x");
    const y = coordinate("y");
    for (const dx of [18, 36]) {
      await act(async () => { preview.onDrag("name", dx, 0, dx === 18, { snap: false }); });
      expect(coordinate("x") - x).toBeCloseTo(dx / 72, 3);
      expect(coordinate("y")).toBe(y);
    }
    await act(async () => { preview.onDragCancel(); });
    expect(coordinate("x")).toBe(x);
    expect(coordinate("y")).toBe(y);
  }, 60_000);
});

describe("after updating the inspector", () => {
  const STYLE = { fill: "#F3CD80", layer: "metallic" } as const;
  const layer = (over: Partial<TextLayer> = {}): TextLayer => ({
    id: "name", name: "Name", kind: "text", enabled: true, x: 100, anchor: "center", y: 20,
    lines: [{ text: "Hazy", ...STYLE }], size: 15.83, align: "center", style: STYLE, ...over,
  });
  type Props = Parameters<typeof LayerInspector>[0];
  /** Fresh closures and Sets on every call, the way App renders the inspector. */
  const show = (l: Layer, over: Partial<Props> = {}) => {
    const props: Props = {
      layer: l, layerNames: [{ id: "name", name: "Name" }, { id: "logo", name: "Logo" }],
      overridden: { variant: new Set<string>(), label: new Set<string>() },
      onChange: vi.fn(), onReset: vi.fn(), onUnbind: vi.fn(), onBind: vi.fn(),
      onPickGuide: vi.fn(), onDetachGuide: vi.fn(), ...over,
    };
    act(() => { root.render(createElement(LayerInspector, props)); });
    return props;
  };
  const type = (selector: string, value: string) => {
    const input = container.querySelector(selector) as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const click = (selector: string) => act(() => {
    container.querySelector(selector)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  it("offers widening only while the current text exceeds its box, without changing type size", async () => {
    const short = layer({ width: 50 });
    const widen = () => Array.from(container.querySelectorAll("button")).find(b => b.textContent === "Widen to fit text");
    show(short);
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(widen()).toBeUndefined();
    const long = layer({ width: 50, lines: [{ text: "HOPFENWEISSE", ...STYLE }] });
    const props = show(long);
    expect(container.textContent).toContain("Text exceeds wrap width");
    act(() => widen()!.click());
    const [repair] = vi.mocked(props.onChange).mock.lastCall!;
    expect(repair).toEqual({ width: expect.any(Number) });
    show({ ...long, ...repair } as TextLayer);
    expect(widen()).toBeUndefined();
    show(long);
    expect(widen()).toBeDefined();
    show(short);
    expect(container.textContent).not.toContain("Text exceeds wrap width");
    expect(widen()).toBeUndefined();
  });

  it("a size edit applies to the current label", () => {
    const first = show(layer());
    const second = show(layer({ lines: [{ text: "Hazy IPA", ...STYLE }] }));
    type("#name-size", "20");
    expect(second.onChange).toHaveBeenLastCalledWith({ size: 20 });
    expect(first.onChange).not.toHaveBeenCalled();
  });

  it("a badge resets the current label's override", () => {
    const overridden = () => ({ variant: new Set<string>(), label: new Set(["size"]) });
    const first = show(layer(), { overridden: overridden() });
    const second = show(layer(), { overridden: overridden() });
    click('[aria-label="Reset Size to this label\'s master value"]');
    expect(second.onReset).toHaveBeenCalledWith("size", "label");
    expect(first.onReset).not.toHaveBeenCalled();
  });

  it("Unbind and Side update the current binding", () => {
    const bound = layer({ binding: { to: "logo", side: "bottom", gap: 4 } });
    const first = show(bound);
    const second = show(bound);
    click('[aria-label="Unbind"]');
    expect(second.onUnbind).toHaveBeenCalledTimes(1);
    expect(first.onUnbind).not.toHaveBeenCalled();
    click('[aria-label="Binding side"]');
    const right = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent === "Right")!;
    act(() => {
      right.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
      right.click();
    });
    expect(second.onBind).toHaveBeenCalledExactlyOnceWith("logo", "right");
    expect(first.onBind).not.toHaveBeenCalled();
  });

  it("guide actions target the current selection", () => {
    const anchored = layer({ guideX: "left" });
    const first = show(anchored);
    const second = show(anchored);
    const anchor = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Anchor to guide")!;
    act(() => anchor.click());
    click('[aria-label="Detach X from guide"]');
    expect(second.onPickGuide).toHaveBeenCalledTimes(1);
    expect(second.onDetachGuide).toHaveBeenCalledWith("x");
    expect(first.onPickGuide).not.toHaveBeenCalled();
    expect(first.onDetachGuide).not.toHaveBeenCalled();
  });

  it("a language change relabels the sections though their props did not change", async () => {
    show(layer());
    expect(container.textContent).toContain("Typography");
    try {
      await act(async () => { await setLanguage("es"); });
      expect(t("Typography")).not.toBe("Typography");
      expect(container.textContent).toContain(t("Typography"));
      expect(container.textContent).toContain(t("Color"));
      expect(container.textContent).not.toContain("Typography");
    } finally {
      await act(async () => { await setLanguage("en"); });
    }
  });

  it("still shows every change to what a section reads", () => {
    show(layer());
    const fill = '[aria-label="Fill color"]';
    show(layer({ style: { ...STYLE, fill: "#112233" } }));
    expect((container.querySelector(fill) as HTMLInputElement).value.toLowerCase()).toBe("#112233");
    show(layer({ size: 30 }));
    expect((container.querySelector("#name-size") as HTMLInputElement).value).toBe("30");
    show(layer({ x: 44 }));
    expect((container.querySelector("#name-x") as HTMLInputElement).value).toBe("44");
    show(layer({ x: 72 }), { unit: "in" });
    expect((container.querySelector("#name-x") as HTMLInputElement).value).toBe("1");
    show(layer(), { overridden: { variant: new Set<string>(), label: new Set(["size"]) } });
    expect(container.querySelector('[aria-label="Reset Size to this label\'s master value"]')).not.toBeNull();
    show(layer(), { overridden: { variant: new Set(["size"]), label: new Set<string>(), variantName: "Collab" } });
    expect(container.querySelector('[aria-label="Reset Size in Collab"]')?.getAttribute("title")).toContain("Collab");
    show(layer(), { fontFamily: "barlow-condensed" });
    expect(container.textContent).toContain("Barlow Condensed");
    const bound = layer({ binding: { to: "logo", side: "bottom", gap: 4 } });
    show(bound);
    show(bound, { layerNames: [{ id: "name", name: "Name" }, { id: "logo", name: "Laurel" }] });
    expect(container.textContent).toContain("Laurel");
    show(layer({ title: "Beer name", choices: [{ value: "Lager" }] }));
    expect((container.querySelector("#name-title") as HTMLInputElement).value).toBe("Beer name");
    show(layer({ choices: [{ value: "Pilsner" }] }));
    expect((container.querySelector("#name-choice-0-value") as HTMLInputElement).value).toBe("Pilsner");
  });
});
