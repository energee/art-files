// default-master-dom.test.tsx — an untitled editor boots onto the last
// master this operator applied (layers and positions), without that master's
// fill values or raster art. With nothing remembered it opens on the shipped
// Starter master, not the Lolev design.
// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import { lolevMaster } from "./fixtures/lolevMaster";
import { packLabel, packMaster, unpackLabel } from "../src/model/files";
import { starterMaster } from "../src/model/starterLayers";
import { defaultConfig } from "../src/defaults";
import { strToU8, zipSync } from "fflate";
import { memoryFileHandle } from "./memory-file-handle";

const cache = new Map<string, Uint8Array>();
vi.mock("../src/masterCache", () => ({
  cacheMaster: async (id: string, bytes: Uint8Array) => { cache.set(id, bytes); },
  cachedMaster: async (id: string) => cache.get(id) ?? null,
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../src/components/PreviewCompare", () => ({ PreviewCompare: () => null }));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));

const { rememberMaster } = await import("../src/masters");
const { DocumentEditor } = await import("../src/App");

const editorProps = {
  active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta: vi.fn(),
  saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
  onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
  onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
};

beforeEach(() => { cache.clear(); localStorage.clear(); });

afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); });

async function waitFor(pred: () => boolean, tries = 30) {
  for (let i = 0; i < tries; i++) {
    if (pred()) return;
    await act(async () => { await Promise.resolve(); });
  }
}

async function mountEditor(props: ComponentProps<typeof DocumentEditor>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(DocumentEditor, props));
  });
  return {
    container,
    async rerender(next: ComponentProps<typeof DocumentEditor>) {
      await act(async () => { root.render(createElement(DocumentEditor, next)); });
    },
    async unmount() {
      await act(async () => { root.unmount(); });
      container.remove();
    },
  };
}

function pickerText(container: HTMLElement) {
  return container.querySelector("#master-picker")?.textContent ?? "";
}

it("opens a fresh tab on the Starter master when nothing is remembered", async () => {
  const { container, unmount } = await mountEditor(editorProps);
  try {
    await waitFor(() => pickerText(container).includes("Starter"));
    expect(pickerText(container)).toContain("Starter");
    expect(pickerText(container)).not.toContain("Lolev");
  } finally {
    await unmount();
  }
});

it("loads the last master's layers without its fill values or art", async () => {
  const base = lolevMaster();
  const mine = {
    ...base,
    id: "master-mine",
    name: "Mine",
    layers: base.layers.map((layer) =>
      layer.id === "name" && layer.kind === "text"
        ? { ...layer, lines: [{ ...layer.lines[0], text: "Old Beer" }] }
        : layer),
  };
  const texture = { name: "old.png", bytes: new Uint8Array([137, 80, 78, 71]) };
  await rememberMaster(mine, "mine.master", packMaster(mine, { texture }));
  await act(async () => { await Promise.resolve(); });

  let written: Uint8Array | undefined;
  vi.stubGlobal("showSaveFilePicker", async () => memoryFileHandle("Untitled.label", {
    write: (bytes) => { written = bytes; },
  }));
  const saveSlot: { current: (() => Promise<boolean>) | null } = { current: null };
  const onMeta = vi.fn();
  const { container, unmount } = await mountEditor({ ...editorProps, onMeta, saveSlot });
  try {
    await waitFor(() => pickerText(container).includes("Mine"));
    expect(pickerText(container)).toContain("Mine");
    expect(pickerText(container)).not.toContain("Lolev");
    // Check the actual field, not only a title that may have changed case.
    await act(async () => {
      (container.querySelector('[data-layer-id="name"] [data-slot="sidebar-menu-button"]') as HTMLElement).click();
    });
    await act(async () => { document.getElementById("name-content")!.click(); });
    const field = document.querySelector('#name-content[contenteditable="true"]')!;
    expect(field).not.toBeNull();
    expect(field.textContent).toBe("");
    for (const layer of base.layers) {
      expect(container.querySelector(`[data-layer-id="${layer.id}"]`)).not.toBeNull();
    }
    await act(async () => { expect(await saveSlot.current!()).toBe(true); });
    const saved = unpackLabel(written!);
    expect(saved.label?.masterId).toBe("master-mine");
    expect(saved.assets.texture).toBeUndefined();
    expect(saved.assets.mask).toBeUndefined();
    expect(JSON.stringify(saved.label?.values)).not.toContain("Old Beer");
  } finally {
    await unmount();
  }
});

it("shows the last applied master on a fresh untitled document", async () => {
  const mine = { ...lolevMaster(), id: "master-mine", name: "Mine" };
  await rememberMaster(mine, "mine.master", packMaster(mine, {}));
  await act(async () => { await Promise.resolve(); });

  const { container, unmount } = await mountEditor(editorProps);
  try {
    await waitFor(() => pickerText(container).includes("Mine"));
    expect(pickerText(container)).toContain("Mine");
    expect(pickerText(container)).not.toContain("Lolev");
    expect(pickerText(container)).not.toContain("Starter");
  } finally {
    await unmount();
  }
});

it("does not replace a .label that is already queued to open", async () => {
  const mine = { ...lolevMaster(), id: "master-mine", name: "Mine" };
  await rememberMaster(mine, "mine.master", packMaster(mine, {}));
  await act(async () => { await Promise.resolve(); });

  const bytes = packLabel({
    formatVersion: 3, masterId: "starter", enabledVariants: [],
    values: { name: [{ text: "Peregrine", fill: "#F3CD80", layer: "metallic" }] },
  }, {});
  const onMeta = vi.fn();
  const { container, unmount } = await mountEditor({
    ...editorProps,
    onMeta,
    fileToOpen: { seq: 1, file: new File([bytes as unknown as BlobPart], "beer.label") },
  });
  try {
    await waitFor(() => onMeta.mock.lastCall?.[0].title === "beer");
    expect(onMeta.mock.lastCall?.[0]).toMatchObject({ title: "beer", dirty: false });
    expect(pickerText(container)).toContain("Starter");
    expect(pickerText(container)).not.toContain("Mine");
  } finally {
    await unmount();
  }
});

it("opens an old v1 config.json label onto the tab's master, not Lolev", async () => {
  const mine = { ...starterMaster(), id: "master-mine", name: "Mine" };
  await rememberMaster(mine, "mine.master", packMaster(mine, {}));
  await act(async () => { await Promise.resolve(); });

  const { container, rerender, unmount } = await mountEditor(editorProps);
  try {
    await waitFor(() => pickerText(container).includes("Mine"));
    const cfg = { version: 1, ...defaultConfig(), beerName: "Peregrine" };
    const bytes = zipSync({ "config.json": strToU8(JSON.stringify(cfg)) });
    const onMeta = vi.fn();
    await rerender({ ...editorProps, onMeta, fileToOpen: { seq: 1, file: new File([bytes as unknown as BlobPart], "old.label") } });
    await waitFor(() => onMeta.mock.lastCall?.[0].title === "old");
    expect(onMeta.mock.lastCall?.[0].title).toBe("old");
    expect(pickerText(container)).toContain("Mine");
    expect(pickerText(container)).not.toContain("Lolev");
  } finally {
    await unmount();
  }
});
