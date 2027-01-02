// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveBytes } from "../src/assets/io";
import type * as AssetIo from "../src/assets/io";
import { exportFailures, exportsRunning } from "../src/exportsRunning";
import { unpackLabel, unpackMaster } from "../src/model/files";
import { starterMaster } from "../src/model/starterLayers";
import { notify } from "../src/notify";
import type { PortableProjectInput } from "../src/portableProject";
import { useExport } from "../src/useExport";

let desktop = true;
const save = vi.fn();
const writeFile = vi.fn();
const rename = vi.fn();
const savedFiles = new Map<string, Uint8Array>();
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => desktop }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save }));
// The lock adapter and staged filesystem preserve the save lifecycle without
// native IPC; native scope and killed-writer behavior have their own tests.
vi.mock("../src/nativeSaveLock", () => import("./native-save-lock"));
vi.mock("@tauri-apps/plugin-fs", () => ({
  rename,
  exists: async (path: string) => savedFiles.has(path),
  readFile: async (path: string) => savedFiles.get(path),
  stat: async () => ({ mtime: new Date(1) }),
  remove: async (path: string) => { savedFiles.delete(path); },
  open: async (path: string) => ({
    write: async (bytes: Uint8Array) => {
      await writeFile(path, bytes);
      savedFiles.set(path, bytes);
      return bytes.length;
    },
    close: async () => {},
  }),
}));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), labelFontCss: () => "sans-serif", loadLabelFaces: async () => {}, loadFonts: async () => ({}),
}));
vi.mock("../src/assets/io", async importOriginal => ({ ...await importOriginal<typeof AssetIo>(), saveBytes: vi.fn() }));
vi.mock("../src/notify", () => ({ notify: { dismiss: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("../src/reveal", () => ({ revealAction: () => undefined }));

let api: {
  exportPackage: (input: PortableProjectInput, request?: { labelPath?: string }) => Promise<void>;
  buildFull: () => Promise<void>;
  checkPrint: () => Promise<void>;
  exporting: string | null;
};
const browserWindow: Window & { showSaveFilePicker?: unknown } = window;
let root: Root;
let source: PortableProjectInput;
function Probe() {
  api = useExport({
    drawLayers: [], family: "poppins", liveImages: {}, planAssets: () => ({}), pageArt: () => ({}),
    title: "Draft", exportBase: "draft", exportAgain: () => {},
  });
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  desktop = true;
  save.mockReset().mockResolvedValue("/picked/draft.zip");
  writeFile.mockReset().mockResolvedValue(undefined);
  savedFiles.clear();
  rename.mockReset().mockImplementation(async (from: string, to: string) => {
    savedFiles.set(to, savedFiles.get(from)!);
    savedFiles.delete(from);
  });
  delete browserWindow.showSaveFilePicker;
  const master = starterMaster();
  source = {
    master, label: { formatVersion: 3, masterId: master.id, masterHint: "/private/original.master", enabledVariants: [], values: { name: "Unsaved draft" } },
    masterAssets: {}, labelAssets: {},
  };
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  delete browserWindow.showSaveFilePicker;
  vi.restoreAllMocks();
});

describe("portable export save lifecycle", () => {
  it("uses one dialog-scoped desktop write, explains direct opening and leaves the live document untouched", async () => {
    const before = structuredClone(source);
    await act(async () => api.exportPackage(source, { labelPath: "/original/draft.label" }));
    expect(save).toHaveBeenCalledWith({ defaultPath: "/original/draft.zip", filters: [{ name: "Portable project ZIP", extensions: ["zip"] }] });
    expect([...savedFiles.keys()]).toEqual(["/picked/draft.zip"]);
    const files = unzipSync(savedFiles.get("/picked/draft.zip")!);
    const label = unpackLabel(files["draft.label"]).label!;
    expect(label.values.name).toBe("Unsaved draft");
    expect(label.masterHint).toBe("./draft.master");
    expect(label.masterId).toBe(unpackMaster(files["draft.master"]).master.id);
    expect(saveBytes).not.toHaveBeenCalled();
    expect(notify.success).toHaveBeenCalledWith("Saved draft.zip", expect.objectContaining({ description: expect.stringContaining("Open portable project…") }));
    expect(notify.error).not.toHaveBeenCalled();
    expect(source).toEqual(before);
    expect(exportsRunning()).toBe(0);
    expect(api.exporting).toBeNull();
  });

  it("silently cancels without writing, downloading or counting a failure, then permits another export", async () => {
    const failures = exportFailures();
    save.mockResolvedValueOnce(null);
    await act(async () => api.exportPackage(source));
    expect(writeFile).not.toHaveBeenCalled();
    expect(saveBytes).not.toHaveBeenCalled();
    expect(notify.success).not.toHaveBeenCalled();
    expect(notify.error).not.toHaveBeenCalled();
    expect(exportsRunning()).toBe(0);
    expect(exportFailures()).toBe(failures);
    await act(async () => api.exportPackage(source));
    expect(Object.keys(unzipSync(savedFiles.get("/picked/draft.zip")!)).sort()).toEqual(["draft.label", "draft.master"]);
  });

  it("rejects missing and damaged dependencies before a destination or write is attempted", async () => {
    const failures = exportFailures();
    source.label.overrides = {
      art: { id: "art", name: "Art", kind: "image", enabled: true, x: 0, y: 0, anchor: "left", w: 10, asset: "missing", style: { fill: "#FFFFFF", layer: "metallic" } },
    };
    await act(async () => api.exportPackage(source));
    expect(save).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(notify.error).toHaveBeenCalledWith("Couldn't save draft.zip", expect.objectContaining({ description: expect.stringContaining("has no file") }));
    expect(exportFailures()).toBe(failures + 1);
    source.labelAssets.customImages = { missing: { name: "damaged.svg", bytes: new TextEncoder().encode("not SVG") } };
    await act(async () => api.exportPackage(source));
    expect(save).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(notify.error).toHaveBeenLastCalledWith("Couldn't save draft.zip", expect.objectContaining({ description: expect.stringContaining("damaged.svg cannot be reopened") }));
    expect(exportsRunning()).toBe(0);
  });

  it("shares the in-flight guard with print exports and holds quit until the chosen destination finishes", async () => {
    let choose!: (path: string) => void;
    let opened!: () => void;
    const picked = new Promise<void>((resolve) => { opened = resolve; });
    save.mockImplementationOnce(() => new Promise<string>((resolve) => { choose = resolve; opened(); }));
    let exporting!: Promise<void>;
    await act(async () => {
      exporting = api.exportPackage(source);
      await picked;
      await api.exportPackage(source);
      await api.buildFull();
      await api.checkPrint();
    });
    expect(exportsRunning()).toBe(1);
    expect(api.exporting).toBe("package");
    expect(save).toHaveBeenCalledOnce();
    expect(writeFile).not.toHaveBeenCalled();
    await act(async () => { choose("/picked/finished.zip"); await exporting; });
    expect(exportsRunning()).toBe(0);
    expect(api.exporting).toBeNull();
    expect(Object.keys(unzipSync(savedFiles.get("/picked/finished.zip")!)).sort()).toEqual(["draft.label", "draft.master"]);
  });

  it("reports a write error without falling back to a download and releases the export guard", async () => {
    const failures = exportFailures();
    writeFile.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => api.exportPackage(source));
    expect(notify.error).toHaveBeenCalledWith("Couldn't save draft.zip", expect.objectContaining({
      description: expect.stringContaining("Free space or use Save As"),
    }));
    expect(saveBytes).not.toHaveBeenCalled();
    expect(exportsRunning()).toBe(0);
    expect(exportFailures()).toBe(failures + 1);
    await act(async () => api.exportPackage(source));
    expect(notify.success).toHaveBeenCalledOnce();
  });

  it("uses the browser handle or download fallback, and a cancelled browser picker never downloads", async () => {
    desktop = false;
    const write = vi.fn();
    const close = vi.fn();
    const picker = vi.fn().mockResolvedValue({ name: "browser.zip", createWritable: async () => ({ write, close }) });
    Object.assign(window, { showSaveFilePicker: picker });
    await act(async () => api.exportPackage(source));
    expect(picker).toHaveBeenCalledWith({ suggestedName: "draft.zip", types: [{ description: "Portable project ZIP", accept: { "application/zip": [".zip"] } }] });
    expect(Object.keys(unzipSync(write.mock.calls[0][0])).sort()).toEqual(["draft.label", "draft.master"]);
    expect(close).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect(saveBytes).not.toHaveBeenCalled();
    picker.mockRejectedValueOnce(new DOMException("cancelled", "AbortError"));
    await act(async () => api.exportPackage(source));
    expect(saveBytes).not.toHaveBeenCalled();
    expect(notify.error).not.toHaveBeenCalled();
    delete browserWindow.showSaveFilePicker;
    await act(async () => api.exportPackage(source));
    expect(saveBytes).toHaveBeenCalledWith(expect.any(Uint8Array), "draft.zip", "application/zip");
    expect(exportsRunning()).toBe(0);
  });
});
