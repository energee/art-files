// Exercise QR destination edits through the real inspector and layer resolver.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";

// Written against the Lolev layers and its "lolev" id (barcode, QR, Collab),
// so the shipped master is swapped for the Lolev fixture here.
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
let root: ReturnType<typeof createRoot>;
const trigger = () => document.getElementById("qr-content-src")!;
const input = () => document.getElementById("qr-content") as HTMLInputElement;
const preview = () => document.querySelector<HTMLAnchorElement>('a[target="_blank"]');
const mode = (label: string) => act(async () => {
  [...document.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
});
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
  input().dispatchEvent(new Event("input", { bubbles: true }));
});
// The displayed value alone, without the trigger's chevron.
const shown = () => trigger().querySelector('[data-slot="select-value"]')!.textContent;

beforeEach(async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(DocumentEditor, {
      active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta: vi.fn(),
      saveSlot: { current: null } as never, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
      onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
      onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
    }));
  });
  const row = container.querySelector('[data-layer-id="qr"]')!;
  await act(async () => {
    (row.querySelector('[data-slot="sidebar-menu-button"]') as HTMLButtonElement).click();
  });
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

it("names the feeding text layer by its layer name, not its id", () => {
  // The shipped QR is followed by {name|slug}: layer id "name", named "Name".
  expect(shown()).toBe("Name");
});

it("distinguishes a placeholder from a filled source and previews the resolved destination", async () => {
  expect(document.body.textContent).toContain("Name is empty. The QR uses the placeholder “name”.");
  expect(preview()?.href).toBe("https://lolev.beer/beer/name");
  await act(async () => { trigger().click(); });
  const brand = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((o) => o.textContent === "Brand")!;
  await act(async () => { brand.click(); });
  expect(shown()).toBe("Brand");
  expect(preview()?.href).toBe("https://lolev.beer/beer/lolev-beer");
  expect(document.body.textContent).toContain("Updates automatically when Brand changes.");
  await mode("Fixed URL");
  expect(trigger()).toBeNull();
  expect(preview()).toBeNull();
  expect(input().value).toBe("https://lolev.beer/beer/");
  await type("https://example.com/shop");
  expect(input().value).toBe("https://example.com/shop");
  await mode("Generate from field");
  expect(shown()).toBe("Brand");
  expect(preview()?.href).toBe("https://example.com/shop/lolev-beer");
});

it("joins paths once, leaves query values intact and never links non-web payloads", async () => {
  await type("https://example.com/products");
  expect(preview()?.href).toBe("https://example.com/products/name");
  await type("https://example.com/products/");
  expect(preview()?.href).toBe("https://example.com/products/name");
  await type("https://example.com/beer-");
  expect(preview()?.href).toBe("https://example.com/beer-name");
  await type("https://example.com/beer_");
  expect(preview()?.href).toBe("https://example.com/beer_name");
  await type("https://example.com/#beer");
  expect(preview()?.href).toBe("https://example.com/#beername");
  await type("https://example.com/?beer=");
  expect(preview()?.href).toBe("https://example.com/?beer=name");
  await type("file:///tmp/");
  expect(preview()).toBeNull();
});

it("previews valid links without URL.canParse and leaves malformed links inactive", async () => {
  const NativeURL = URL;
  vi.stubGlobal("URL", class extends NativeURL {});
  Object.defineProperty(URL, "canParse", { value: undefined });
  try {
    await type("https://example.com/shop");
    expect(preview()?.href).toBe("https://example.com/shop/name");
    await type("https://bad host/beer");
    expect(preview()).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
