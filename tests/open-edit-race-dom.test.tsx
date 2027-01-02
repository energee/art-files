// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import type * as AssetIo from "../src/assets/io";
import { packLabel } from "../src/model/files";
import { mountToaster, shown, unmountToaster } from "./real-timer-toaster";

const pending = vi.hoisted(() => ({ decode: null as Promise<void> | null, decoding: false }));
// The fixture loads inside the hoisted factory before App imports its starter.
vi.mock("../src/model/starterLayers", async () => ({ starterMaster: (await import("./fixtures/lolevMaster")).lolevMaster }));
vi.mock("../src/masterCache", () => ({ cacheMaster: async () => {}, cachedMaster: async () => null }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../src/components/PreviewCompare", () => ({ SNAP_PT: 6, PreviewCompare: () => null }));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));
vi.mock("../src/assets/io", async (original) => {
  const io = await original<typeof AssetIo>();
  return {
    ...io,
    readPacked: async (...args: Parameters<typeof io.readPacked>) => {
      pending.decoding = true;
      await pending.decode;
      return io.readPacked(...args);
    },
  };
});
import { DocumentEditor } from "../src/App";

let dispose = async () => {};
afterEach(async () => {
  await dispose();
  pending.decode = null;
  pending.decoding = false;
  localStorage.clear();
  vi.restoreAllMocks();
});

it.each(["read", "decode"] as const)("keeps edits and their undo history made during label %s", async (stage) => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let reading = false;
  if (stage === "decode") pending.decode = blocked;
  const bytes = packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [],
    values: { name: [{ text: "Incoming", fill: "#F3CD80", layer: "metallic" }] },
  }, stage === "decode" ? {
    customImages: {
      logo: { name: "logo.svg", bytes: new TextEncoder().encode('<svg viewBox="0 0 10 10"><path d="M0 0L10 0L10 10Z"/></svg>') },
    },
  } : {});
  const file = new File([bytes as BlobPart], "incoming.label");
  const arrayBuffer = file.arrayBuffer.bind(file);
  vi.spyOn(file, "arrayBuffer").mockImplementation(async () => {
    reading = true;
    if (stage === "read") await blocked;
    return arrayBuffer();
  });
  const onMeta = vi.fn();
  const onOpenSettled = vi.fn();
  const props: ComponentProps<typeof DocumentEditor> = {
    active: true, fileToOpen: { seq: 1, file }, onOpenSettled, onMeta,
    saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
    onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
    onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
  };
  await mountToaster();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  dispose = async () => {
    release();
    await act(async () => { root.unmount(); });
    container.remove();
    await unmountToaster();
  };
  await act(async () => { root.render(createElement(DocumentEditor, props)); });
  await vi.waitFor(() => expect(stage === "read" ? reading : pending.decoding).toBe(true));
  expect(container.textContent).toContain("Wait before saving or exporting");
  expect(props.saveSlot.current).toBeNull();
  const originalTitle = onMeta.mock.lastCall![0].title;
  const row = container.querySelector('[data-layer-id="name"] [data-slot="sidebar-menu-button"]') as HTMLButtonElement;
  await act(async () => { row.click(); });
  await act(async () => { document.getElementById("name-content")!.click(); });
  const field = document.querySelector<HTMLElement>('[contenteditable="true"]')!;
  await act(async () => {
    field.focus();
    field.innerHTML = "<div>My unsaved work</div>";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(onMeta.mock.lastCall![0].title).toBe("My unsaved work");
  await act(async () => { release(); });
  await vi.waitFor(() => expect(onOpenSettled).toHaveBeenCalledWith(1));
  await shown("Open cancelled because this label changed. Open the file again to retry.");
  expect(container.textContent).not.toContain("Wait before saving or exporting");
  expect(props.saveSlot.current).toBeTypeOf("function");
  expect(onMeta.mock.lastCall![0]).toMatchObject({ title: "My unsaved work", edited: true, dirty: true, filePath: null });
  await act(async () => {
    field.blur();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
  });
  expect(onMeta.mock.lastCall![0].title).toBe(originalTitle);
});
