// settings-focus-dom.test.tsx — Settings loads its fields on first open
// (#410). The page must still open focused on its first field once they
// arrive. The first field is the Language picker (Language leads).
// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import type { Command } from "../src/components/CommandMenu";

const menu = vi.hoisted(() => ({ actions: [] as Command[] }));
vi.mock("../src/components/PreviewCompare", () => ({ SNAP_PT: 6, PreviewCompare: () => null }));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/components/AppMenu", () => ({
  AppMenu: (props: { actions: Command[] }) => { menu.actions = props.actions; return null; },
}));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));
import { DocumentEditor } from "../src/App";

it("keeps a settings field focused while its value is edited", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let savedDpi = DEFAULT_RENDER.dpi;
  function Harness() {
    const [render, setRender] = useState({ ...DEFAULT_RENDER });
    savedDpi = render.dpi;
    return createElement(DocumentEditor, {
      active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta: vi.fn(),
      saveSlot: { current: null }, render, onRenderChange: setRender,
      onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
      onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
    });
  }
  try {
    await act(async () => { root.render(createElement(Harness)); });
    await act(async () => { menu.actions.find((c) => c.id === "settings")!.run(); });
    await vi.waitFor(() => expect(container.querySelector("#doc-dpi")).not.toBeNull());
    const field = container.querySelector<HTMLInputElement>("#doc-dpi")!;
    await act(async () => { field.focus(); });
    for (const value of ["700", "720", "725"]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(document.activeElement).toBe(field);
    }
    await act(async () => { field.blur(); });
    expect(field.value).toBe("725");
    expect(savedDpi).toBe(725);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

it("Settings opens focused on its first field the first time", async () => {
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
  try {
    await act(async () => { menu.actions.find((c) => c.id === "settings")!.run(); });
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Language"), { timeout: 5000 });
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});
