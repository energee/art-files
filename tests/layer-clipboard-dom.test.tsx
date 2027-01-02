// @vitest-environment happy-dom
// Two editors share document clipboard events, not document state. Reopen the
// actual save against a fresh template to catch missing or stale assets.
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import { unpackLabel } from "../src/model/files";
import { resolveLayers } from "../src/model/resolveLayers";
import { lolevMaster } from "./fixtures/lolevMaster";
import { memoryFileHandle } from "./memory-file-handle";

const well = vi.hoisted(() => ({ onFile: null as null | ((f: File) => Promise<void>) }));
vi.mock("../src/model/starterLayers", () => ({ starterMaster: () => lolevMaster() }));
vi.mock("../src/components/FileDrop", () => ({ FILE_DROP_ATTR: "data-file-drop",
  FileDrop: (p: { label: string; onFile: typeof well.onFile }) => {
    if (p.label === "Image") well.onFile = p.onFile;
    return null;
  },
}));
vi.mock("../src/components/PreviewCompare", () => ({
  SNAP_PT: 6, PreviewCompare: ({ canvasRender }: { canvasRender: unknown }) =>
    canvasRender ? createElement("canvas") : null,
}));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), importedFontBundle: () => undefined, labelFontCss: () => "sans-serif",
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
}));
import { DocumentEditor } from "../src/App";

const editors: ReturnType<typeof createRoot>[] = [];
async function editor(active = true) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  editors.push(root);
  const props: ComponentProps<typeof DocumentEditor> = {
    active, saveSlot: { current: null }, onMeta: vi.fn(), onOpenSettled: vi.fn(), fileToOpen: null,
    render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(), onOpenProject: vi.fn(), onNewTab: vi.fn(),
    onCloseTab: vi.fn(), onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
  };
  const show = (active: boolean) => act(async () => root.render(createElement(DocumentEditor, { ...props, active })));
  await show(active);
  const ids = () => [...host.querySelectorAll<HTMLElement>("[data-layer-id]")].map(el => el.dataset.layerId!);
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-layer-id="${id}"] [data-slot="sidebar-menu-button"]`)!;
  const select = (id: string, toggle = false) => act(async () => {
    row(id).dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: toggle, ctrlKey: toggle }));
  });
  const save = async () => {
    const write = vi.fn();
    vi.stubGlobal("showSaveFilePicker", async () => memoryFileHandle("pasted.label", { write }));
    await act(async () => { expect(await props.saveSlot.current!()).toBe(true); });
    const { label, assets } = unpackLabel(write.mock.calls[0][0]);
    const resolved = resolveLayers(lolevMaster(), label!.enabledVariants, label!.values, label!.overrides);
    expect(resolved.warnings).toEqual([]);
    expect(vi.mocked(props.onMeta).mock.lastCall?.[0].masterUnsaved).toBe(false);
    return { layers: resolved.layers, assets };
  };
  return { host, show, select, row, ids, save };
}

afterEach(async () => {
  await act(async () => { for (const root of editors.splice(0)) root.unmount(); });
  document.body.replaceChildren();
  localStorage.clear();
  well.onFile = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function transfer(type: string, clipboardData: DataTransfer, target: EventTarget = document.body) {
  const e = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData });
  await act(async () => { target.dispatchEvent(e); });
  return e.defaultPrevented;
}
const undo = (redo = false) => act(async () => {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey: redo, bubbles: true }));
});

it("pastes filled layers into only the active label in one undo step, even when WebKit drops the custom type", async () => {
  const a = await editor();
  const b = await editor(false);
  const before = b.ids();
  await a.select("volume");
  await a.select("wordmark", true);
  const data = new DataTransfer();
  expect(await transfer("copy", data, a.row("volume"))).toBe(true);
  await a.show(false);
  await b.show(true);
  const plain = new DataTransfer();
  plain.setData("text/plain", data.getData("text/plain"));
  const tabList = document.createElement("div");
  tabList.setAttribute("role", "tablist");
  const tab = tabList.appendChild(document.createElement("button"));
  tab.setAttribute("role", "tab");
  document.body.append(tabList);
  expect(await transfer("paste", plain, tab)).toBe(true);
  const next = new DataTransfer();
  expect(await transfer("copy", next, tab)).toBe(true);
  tabList.remove();
  const added = b.ids().filter(id => !before.includes(id));
  expect(new Set(JSON.parse(next.getData("text/plain")).layers.map((l: { id: string }) => l.id)))
    .toEqual(new Set(added));
  expect(added).toHaveLength(2);
  expect(a.ids()).toEqual(before);
  for (const id of added) expect(b.row(id).getAttribute("aria-pressed")).toBe("true");
  await undo();
  expect(b.ids()).toEqual(before);
  await undo(true);
  const { layers } = await b.save();
  expect(layers.filter(l => added.includes(l.id))).toMatchObject([
    { kind: "text", name: "Volume", lines: [{ text: "1 PINT", bold: true }] },
    { kind: "text", name: "Brand", lines: [{ text: "Lolev Beer" }] },
  ]);
});

it("reopens a pasted SVG with the original bytes and a new local asset even after undo and redo", async () => {
  const a = await editor();
  const b = await editor(false);
  const before = b.ids();
  await act(async () => { a.host.querySelector<HTMLButtonElement>('[data-layer-id="collabLeft"] [aria-label$=": enabled"]')!.click(); });
  await a.select("collabLeft");
  const art = new File(['<svg viewBox="0 0 10 10"><path d="M0 0 L10 10 L0 10 Z"/></svg>'], "brand.svg", { type: "image/svg+xml" });
  await act(async () => { await well.onFile!(art); });
  // The logo is bound to an unselected lead-in. Its current position
  // becomes available once the editor has assembled the preview.
  await vi.waitFor(() => expect(a.host.querySelector("canvas")).not.toBeNull());
  const data = new DataTransfer();
  expect(await transfer("copy", data)).toBe(true);
  expect(data.getData("text/plain")).toContain("brand.svg");
  await a.show(false);
  await b.show(true);
  expect(await transfer("paste", data)).toBe(true);
  await vi.waitFor(() => expect(b.ids()).toHaveLength(before.length + 1));
  const added = b.ids().find(id => !before.includes(id));
  await undo();
  expect(b.ids()).toEqual(before);
  await undo(true);
  const { layers, assets } = await b.save();
  const layer = layers.find(l => l.id === added);
  if (layer?.kind !== "image") throw new Error("Missing pasted image");
  expect(layer.asset).not.toBe(JSON.parse(data.getData("text/plain")).layers[0].asset);
  expect(assets.customImages?.[layer.asset]).toEqual({ name: "brand.svg", bytes: new Uint8Array(await art.arrayBuffer()) });
});

it("keeps clipboard ownership with fields, modals and toasts, and ignores unrelated data", async () => {
  const tab = await editor();
  await tab.select("volume");
  const before = tab.ids();
  const data = new DataTransfer();
  data.setData("text/plain", "ordinary text");
  expect(await transfer("paste", data)).toBe(false);
  expect(await transfer("copy", data)).toBe(true);
  for (const el of [document.createElement("input"), document.createElement("textarea"), document.createElement("div")]) {
    if (el.tagName === "DIV") el.setAttribute("data-sonner-toaster", "");
    document.body.append(el);
    expect(await transfer("beforecut", data, el)).toBe(false);
    expect(await transfer("cut", data, el)).toBe(false);
    expect(await transfer("paste", data, el)).toBe(false);
    el.remove();
  }
  const modal = document.createElement("div");
  modal.dataset.slot = "dialog-content";
  document.body.append(modal);
  expect(await transfer("paste", data)).toBe(false);
  expect(tab.ids()).toEqual(before);
});

it("cuts only after a successful clipboard write; undo restores the selected layer", async () => {
  const tab = await editor();
  const before = tab.ids();
  await tab.select("volume");
  const denied = new DataTransfer();
  expect(await transfer("beforecut", denied)).toBe(true);
  expect(tab.ids()).toEqual(before);
  vi.spyOn(denied, "setData").mockImplementation(() => { throw new DOMException("Blocked", "NotAllowedError"); });
  await transfer("cut", denied);
  expect(tab.ids()).toEqual(before);
  vi.mocked(denied.setData).mockImplementation(() => {});
  await transfer("cut", denied);
  expect(tab.ids()).toEqual(before);
  const data = new DataTransfer();
  expect(await transfer("cut", data)).toBe(true);
  expect(tab.ids()).toEqual(before.filter(id => id !== "volume"));
  await undo();
  expect(tab.ids()).toEqual(before);
  expect(await transfer("paste", data)).toBe(true);
  expect(tab.ids()).toHaveLength(before.length + 1);
});
