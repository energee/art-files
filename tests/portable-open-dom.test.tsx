// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DocumentEditor } from "../src/App";
import type * as FontModule from "../src/fonts";
import { readImportedFont } from "../src/fontImport";
import { importedFamilies } from "../src/fonts";
import { masterIndex, rememberMaster } from "../src/masters";
import { packLabel, unpackLabel, unpackMaster } from "../src/model/files";
import { starterMaster } from "../src/model/starterLayers";
import { buildPortableProject } from "../src/portableProject";
import { DEFAULT_RENDER } from "../src/settings";
import { notify } from "../src/notify";
import { memoryFileHandle } from "./memory-file-handle";

const native = vi.hoisted(() => ({
  desktop: false, files: new Map<string, Uint8Array>(), cache: new Map<string, Uint8Array>(),
  save: vi.fn(), write: vi.fn(), rename: vi.fn(), read: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.desktop }));
vi.mock("@/nativeSaveLock", () => import("./native-save-lock"));
vi.mock("@tauri-apps/api/path", () => ({ basename: async (path: string) => path.split("/").pop() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: native.save }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readFile: native.read, rename: native.rename,
  exists: async (path: string) => native.files.has(path),
  open: async (path: string) => ({
    write: async (bytes: Uint8Array) => { await native.write(path, bytes); return bytes.length; },
    close: async () => {},
  }),
  stat: async () => ({ mtime: new Date(1) }), remove: vi.fn(),
}));
vi.mock("../src/masterCache", () => ({
  cacheMaster: async (id: string, bytes: Uint8Array) => { native.cache.set(id, bytes); },
  cachedMaster: async (id: string) => native.cache.get(id) ?? null,
  dropCachedMaster: async (id: string) => { native.cache.delete(id); },
}));
vi.mock("../src/components/AppMenu", () => ({ AppMenu: () => null }));
vi.mock("../src/components/PreviewCompare", () => ({ PreviewCompare: () => null }));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/notify", () => ({ notify: { dismiss: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("../src/fonts", async importOriginal => ({
  ...await importOriginal<typeof FontModule>(),
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
}));

type Props = ComponentProps<typeof DocumentEditor>;
const handle = (name: string, bytes: Uint8Array) => {
  const writes: Uint8Array[] = [];
  return {
    writes,
    value: memoryFileHandle(name, { bytes, write: (data) => writes.push(data) }) as unknown as FileSystemFileHandle,
  };
};
let root: Root;
let container: HTMLDivElement;
let props: Props;
let opened: Uint8Array;
let fontId: string;
let originalId: string;
let masterBefore: Record<string, unknown>;

beforeEach(async () => {
  vi.clearAllMocks();
  native.desktop = false;
  native.files.clear();
  native.cache.clear();
  localStorage.clear();
  native.save.mockResolvedValue("/picked/saved.label");
  native.read.mockImplementation(async (path: string) => {
    const bytes = native.files.get(path);
    if (!bytes) throw new Error(`Unexpected read: ${path}`);
    return bytes;
  });
  native.write.mockImplementation(async (path: string, bytes: Uint8Array) => { native.files.set(path, bytes); });
  native.rename.mockImplementation(async (from: string, to: string) => {
    native.files.set(to, native.files.get(from)!);
    native.files.delete(from);
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const font = await readImportedFont([{
    name: "BarlowCondensed-Regular.ttf",
    bytes: new Uint8Array(readFileSync("src/assets/fonts/BarlowCondensed-Regular.ttf")),
  }]);
  fontId = font.id;
  const master = starterMaster();
  master.layers.push({ id: "badge", name: "Badge", kind: "image", enabled: true, x: 0, y: 0, anchor: "left", w: 20, asset: "badge", style: { fill: "#FFFFFF", layer: "metallic" } });
  opened = await buildPortableProject({
    master, masterAssets: { customImages: { badge: { name: "template.svg", bytes: strToU8('<svg viewBox="0 0 4 4"><rect width="2" height="3"/></svg>') } } },
    label: { formatVersion: 3, masterId: master.id, values: { name: "Portable draft" }, enabledVariants: [], overrides: { name: { fontFamily: font.id } } },
    labelAssets: { fonts: { [font.id]: font.font }, customImages: { badge: { name: "private.svg", bytes: strToU8('<svg viewBox="0 0 4 4"><rect width="4" height="3"/></svg>') } } },
  }, "opened");
  const source = unzipSync(opened);
  const original = unpackMaster(source["opened.master"]);
  originalId = original.master.id;
  // An existing library entry sharing the package's ID must retain its path,
  // bytes and save target. Only the import's new ID may enter the cache.
  await rememberMaster(original.master, "/existing/master.master", source["opened.master"]);
  masterBefore = masterIndex();
  props = {
    active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta: vi.fn(), saveSlot: { current: null },
    render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(), onOpenProject: vi.fn(), onOpenPackage: vi.fn(),
    onNewTab: vi.fn(), onCloseTab: vi.fn(), onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
});
async function open(fileToOpen: NonNullable<Props["fileToOpen"]>) {
  props = { ...props, fileToOpen };
  await act(async () => root.render(createElement(DocumentEditor, props)));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(props.onOpenSettled).toHaveBeenCalledWith(fileToOpen.seq);
  }, { timeout: 2000 });
}

it.each(["file", "handle", "native"] as const)("imports via %s, edits, saves without binding the ZIP, and reopens artwork and imported fonts", async transport => {
  native.desktop = transport === "native";
  const packageHandle = handle("opened.zip", opened);
  native.files.set("/picked/opened.zip", opened);
  const fileToOpen = transport === "native" ? { path: "/picked/opened.zip" }
    : transport === "handle" ? { handle: packageHandle.value } : { file: new File([opened as BlobPart], "opened.zip") };
  await open({ seq: 1, ...fileToOpen, portable: true });
  expect(vi.mocked(props.onMeta).mock.lastCall?.[0]).toMatchObject({ title: "opened", dirty: true, edited: true, filePath: null });
  expect(importedFamilies().has(fontId as `imported:${string}`)).toBe(true);
  expect(masterIndex()).toEqual(masterBefore);
  expect(native.cache.size).toBe(2);
  expect(notify.error).not.toHaveBeenCalled();
  expect(native.read.mock.calls).toEqual(transport === "native" ? [["/picked/opened.zip"]] : []);
  const row = container.querySelector('[data-layer-id="name"] [data-slot="sidebar-menu-button"]') as HTMLButtonElement;
  await act(async () => row.click());
  await act(async () => document.getElementById("name-content")!.click());
  const editor = document.querySelector('[contenteditable="true"]') as HTMLElement;
  await act(async () => {
    editor.innerHTML = "<div>Edited portable label</div>";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.blur();
  });
  const destination = handle("saved.label", new Uint8Array());
  vi.stubGlobal("showSaveFilePicker", async () => destination.value);
  await act(async () => { expect(await props.saveSlot.current!()).toBe(true); });
  expect(packageHandle.writes).toEqual([]);
  expect(native.files.get("/picked/opened.zip")).toEqual(opened);
  const saved = transport === "native" ? native.files.get("/picked/saved.label")! : destination.writes[0];
  const parsed = unpackLabel(saved);
  expect(parsed.label?.masterId).not.toBe(originalId);
  expect(parsed.label?.masterHint).toBeUndefined();
  expect(parsed.label?.values.name).toMatchObject([{ text: "Edited portable label" }]);
  expect(parsed.assets.customImages?.badge.name).toBe("private.svg");
  expect(parsed.assets.fonts?.[fontId as `imported:${string}`].faces.regular.name).toBe("BarlowCondensed-Regular.ttf");
  // A fresh editor proves the ordinary label resolver, not retained tab state,
  // supplies the isolated master after Save.
  await act(async () => root.unmount());
  root = createRoot(container);
  props = { ...props, onMeta: vi.fn(), onOpenSettled: vi.fn() };
  if (transport === "native") await open({ seq: 2, path: "/picked/saved.label" });
  else await open({ seq: 2, handle: handle("saved.label", saved).value });
  expect(container.querySelector('[data-layer-id="badge"]')).not.toBeNull();
  expect(notify.error).not.toHaveBeenCalled();
  expect(vi.mocked(props.onMeta).mock.lastCall?.[0]).toMatchObject({ title: "saved", dirty: false });
  expect(masterIndex()).toEqual(masterBefore);
});

it("a damaged package preserves the prior document, save handle, library and cached masters", async () => {
  const initial = handle("initial.label", packLabel({ formatVersion: 3, masterId: starterMaster().id, values: { name: "Prior content" }, enabledVariants: [] }, {}));
  await open({ seq: 1, handle: initial.value });
  const cached = new Map(native.cache);
  const files: Record<string, Uint8Array> = unzipSync(opened);
  const label = unpackLabel(files["opened.label"]);
  files["opened.label"] = packLabel(label.label!, { ...label.assets, customImages: { badge: { name: "damaged.svg", bytes: strToU8("not SVG") } } });
  const broken = handle("broken.zip", zipSync(files));
  await open({ seq: 2, handle: broken.value, portable: true });
  expect(notify.error).toHaveBeenCalledWith(expect.stringMatching(/Could not open broken\.zip: .*damaged\.svg cannot be reopened/), expect.anything());
  expect(vi.mocked(props.onMeta).mock.lastCall?.[0]).toMatchObject({ title: "initial", dirty: false });
  expect(masterIndex()).toEqual(masterBefore);
  expect(native.cache).toEqual(cached);
  await act(async () => { expect(await props.saveSlot.current!()).toBe(true); });
  expect(broken.writes).toEqual([]);
  expect(unpackLabel(initial.writes[0]).label?.values.name).toBe("Prior content");
});
