// inspector-tab-dom.test.tsx — Tab between layers' fields in the inspector.
// In a layer's text, barcode or QR field, Tab selects the next layer down the
// Layers list that has one of those fields and focuses it. Hidden layers,
// images and page art are passed over. Shift+Tab is left alone (it reaches the
// text toolbar, #120), and so is Tab past the last field and a key that is
// part of an IME composition. A choice field's open list does not hold Tab:
// the list closes, keeping what was typed, and Tab moves on.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";

// Written against the Lolev layers. From the front of the list: … Barcode, QR,
// Store cold, Warning, Info, Style, Name, Logo (image), Brand, Description, ABV,
// Volume, then the page art.
vi.mock("../src/model/starterLayers", async () => ({ starterMaster: (await import("./fixtures/lolevMaster")).lolevMaster }));
vi.mock("../src/components/PreviewCompare", () => ({ PreviewCompare: () => null }));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));
import { DocumentEditor } from "../src/App";

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(DocumentEditor, {
      active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta: vi.fn(),
      saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
      onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
      onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
    }));
  });
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

const rowButton = (id: string) => container.querySelector(
  `[data-layer-id="${id}"] [data-slot="sidebar-menu-button"]`) as HTMLButtonElement;
const isSelected = (id: string) => rowButton(id).getAttribute("data-active") !== null;
// The inspector is a Sheet portalled to document.body.
const field = (id: string) => document.getElementById(`${id}-content`);

/** Selects a layer from its row and puts focus in its inspector field. */
const editLayer = async (id: string) => {
  await act(async () => { rowButton(id).click(); });
  await act(async () => {
    const target = field(id)!;
    if (target instanceof HTMLButtonElement) target.click();
    else target.focus();
  });
  expect(document.activeElement).toBe(field(id));
};

/** Presses Tab where focus is; true when something took the key. */
const tab = async (init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, ...init });
  await act(async () => { document.activeElement!.dispatchEvent(e); });
  return e.defaultPrevented;
};

const expectEditing = async (id: string) => {
  await vi.waitFor(() => expect(document.activeElement).toBe(field(id)), { timeout: 5_000 });
  expect(isSelected(id)).toBe(true);
  expect(document.querySelectorAll('[id$="-content"]')).toHaveLength(1);
};

it("Tab moves from Name to the next layer's text, passing over the Logo image", async () => {
  await editLayer("name");
  expect(await tab()).toBe(true);
  await expectEditing("wordmark");
  // The field shows Brand's own text, not what Name's field held.
  expect(field("wordmark")!.textContent).toBe("Lolev Beer");
  expect(isSelected("name")).toBe(false);
});

it("Shift+Tab is left to the browser, so it reaches the text toolbar", async () => {
  await editLayer("name");
  expect(await tab({ shiftKey: true })).toBe(false);
  expect(isSelected("name")).toBe(true);
});

it("Tab from a number box moves on too", async () => {
  await editLayer("abv");
  expect(await tab()).toBe(true);
  await expectEditing("volume");
});

it("Tab on the last field is left to the browser", async () => {
  await editLayer("volume");
  expect(await tab()).toBe(false);
  expect(isSelected("volume")).toBe(true);
});

it("passes over a hidden layer", async () => {
  await act(async () => {
    (container.querySelector('[aria-label="Brand: enabled"]') as HTMLButtonElement).click();
  });
  await editLayer("name");
  expect(await tab()).toBe(true);
  await expectEditing("description");
});

it("leaves Tab alone during an IME composition", async () => {
  await editLayer("name");
  expect(await tab({ isComposing: true })).toBe(false);
  expect(isSelected("name")).toBe(true);
});

it("Tab from a choice field closes its list, keeps what was typed and moves on", async () => {
  await editLayer("styleLine");
  const input = field("styleLine") as HTMLInputElement;
  expect(document.querySelectorAll("[data-choice]").length).toBeGreaterThan(0);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Mild Ale");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(await tab()).toBe(true);
  await expectEditing("name");
  expect(document.querySelectorAll("[data-choice], [data-novel]")).toHaveLength(0);
  await act(async () => { rowButton("styleLine").click(); });
  expect((field("styleLine") as HTMLInputElement).value).toBe("Mild Ale");
});

it("Tab from a barcode moves on to the QR", async () => {
  await editLayer("barcode");
  expect(await tab()).toBe(true);
  await expectEditing("qr");
});

it("Tab from the QR's link reaches its picker, and from the picker moves on", async () => {
  await editLayer("qr");
  expect(await tab()).toBe(false);
  const picker = document.getElementById("qr-content-src")!;
  await act(async () => { picker.focus(); });
  expect(await tab()).toBe(true);
  await expectEditing("storeCold");
});
