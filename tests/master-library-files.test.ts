// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { starterMaster } from "../src/model/starterLayers";
import { packMaster, unpackMaster } from "../src/model/files";
import { masterIndex, rememberMaster } from "../src/masters";
import { bytesPart } from "../src/filePickers";
import { duplicateLibraryMaster, locateLibraryFile, locateLibraryMaster, renameLibraryMaster } from "../src/masterLibraryFiles";

const fs = vi.hoisted(() => ({
  native: true,
  files: new Map<string, Uint8Array>(),
  save: vi.fn(), open: vi.fn(), download: vi.fn(),
  beforeRead: undefined as ((path: string) => void) | undefined,
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => fs.native }));
vi.mock("@/nativeSaveLock", () => import("./native-save-lock"));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: fs.save, open: fs.open }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readFile: async (path: string) => {
    fs.beforeRead?.(path);
    const bytes = fs.files.get(path);
    if (!bytes) throw new Error("not found (os error 2)");
    return bytes;
  },
  exists: async (path: string) => fs.files.has(path),
  stat: async () => ({ mtime: new Date(1) }),
  open: async (path: string) => {
    if (fs.files.has(path)) throw new Error("file already exists");
    fs.files.set(path, new Uint8Array());
    return {
      write: async (bytes: Uint8Array) => { fs.files.set(path, bytes); return bytes.length; },
      close: async () => {},
    };
  },
  rename: async (from: string, to: string) => { fs.files.set(to, fs.files.get(from)!); fs.files.delete(from); },
  remove: async (path: string) => { fs.files.delete(path); },
}));
vi.mock("@/assets/io", () => ({ saveBytes: fs.download }));
const cached = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@/masterCache", () => ({
  cacheMaster: async (id: string, bytes: Uint8Array) => { cached.set(id, bytes); },
  cachedMaster: async (id: string) => cached.get(id) ?? null,
  dropCachedMaster: async (id: string) => { cached.delete(id); },
}));

beforeEach(() => {
  localStorage.clear();
  fs.native = true;
  fs.files.clear(); cached.clear();
  fs.save.mockReset(); fs.open.mockReset(); fs.download.mockReset();
  fs.beforeRead = undefined;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  // File System Access is optional and not included in this DOM's Window type.
  const pickerWindow: Window & { showSaveFilePicker?: unknown } = window;
  delete pickerWindow.showSaveFilePicker;
});
afterEach(() => vi.unstubAllGlobals());

function source() {
  return { master: { ...starterMaster(), id: "library-original", name: "Unsaved edits" }, assets: {
    texture: { name: "fresh.png", bytes: new Uint8Array([1, 2, 3]) },
  } };
}

describe("master library file operations", () => {
  it("duplicates fresh contents and assets to independent IDs without applying or rewriting the source", async () => {
    const original = source();
    const originalBytes = packMaster(original.master, original.assets);
    fs.files.set("/source.master", originalBytes);
    await rememberMaster(original.master, "/source.master", originalBytes);
    fs.save.mockResolvedValueOnce("/copy.master").mockResolvedValueOnce("/copy-2.master");
    const first = await duplicateLibraryMaster(original);
    const second = await duplicateLibraryMaster(original);
    expect(first?.master.id).not.toBe(original.master.id);
    expect(first?.master.id).not.toBe(second?.master.id);
    expect(unpackMaster(fs.files.get("/copy.master")!)).toEqual({ master: first?.master, assets: original.assets });
    expect(first?.path).toBe("/copy.master");
    expect(fs.files.get("/source.master")).toEqual(originalBytes);
    expect(localStorage.getItem("labellab.lastMaster")).toBe(original.master.id);
  });

  it("refuses to overwrite any existing destination, including the original file", async () => {
    const original = source();
    const bytes = packMaster(original.master, original.assets);
    fs.files.set("/source.master", bytes);
    fs.save.mockResolvedValue("/source.master");
    await expect(duplicateLibraryMaster(original)).rejects.toThrow("Choose a new file");
    expect(fs.files.get("/source.master")).toEqual(bytes);
    expect(masterIndex()).toEqual({});
    expect(fs.download).not.toHaveBeenCalled();
  });

  it("renames only the display name in the latest file, preserving assets and not applying it", async () => {
    const original = source();
    await rememberMaster({ ...original.master, name: "Old cached name" }, "/source.master", undefined, { applied: false });
    fs.files.set("/source.master", packMaster(original.master, original.assets));
    const renamed = await renameLibraryMaster(original.master.id, " New name ");
    const expected = { ...original.master, name: "New name" };
    expect(unpackMaster(fs.files.get("/source.master")!)).toEqual({ master: expected, assets: original.assets });
    expect(renamed?.path).toBe("/source.master");
    expect(masterIndex()[original.master.id].name).toBe("New name");
    expect(localStorage.getItem("labellab.lastMaster")).toBeNull();
  });

  it("does not rename a file whose identity differs from the remembered row", async () => {
    const original = source();
    await rememberMaster(original.master, "/source.master", undefined, { applied: false });
    const other = packMaster({ ...original.master, id: "unrelated" }, original.assets);
    fs.files.set("/source.master", other);
    await expect(renameLibraryMaster(original.master.id, "Oops")).rejects.toThrow("different master");
    expect(fs.files.get("/source.master")).toEqual(other);
    expect(masterIndex()[original.master.id].name).toBe(original.master.name);
  });

  it("aborts an in-place rename if the file changes between the read and write", async () => {
    const original = source();
    await rememberMaster(original.master, "/source.master", undefined, { applied: false });
    fs.files.set("/source.master", packMaster(original.master, original.assets));
    const newer = packMaster({ ...original.master, name: "Another tab's changes" }, original.assets);
    let reads = 0;
    fs.beforeRead = () => { if (++reads === 2) fs.files.set("/source.master", newer); };
    await expect(renameLibraryMaster(original.master.id, "New name")).rejects.toThrow("changed while");
    expect(fs.files.get("/source.master")).toEqual(newer);
    expect(fs.download).not.toHaveBeenCalled();
  });

  it("locates only the expected ID and preserves the missing row on a wrong selection", async () => {
    const original = source();
    await rememberMaster(original.master, "/missing.master", undefined, { applied: false });
    fs.files.set("/wrong.master", packMaster({ ...original.master, id: "wrong-id" }, {}));
    fs.open.mockResolvedValue("/wrong.master");
    await expect(locateLibraryMaster(original.master.id)).rejects.toThrow("different master");
    expect(masterIndex()[original.master.id].path).toBe("/missing.master");
    expect(masterIndex()["wrong-id"]).toBeUndefined();
    fs.files.set("/relocated.master", packMaster(original.master, original.assets));
    fs.open.mockResolvedValue("/relocated.master");
    expect((await locateLibraryMaster(original.master.id))?.path).toBe("/relocated.master");
    expect(masterIndex()[original.master.id].path).toBe("/relocated.master");
    expect(localStorage.getItem("labellab.lastMaster")).toBeNull();
  });

  it("supports a browser file-input locate without claiming a native save path", async () => {
    fs.native = false;
    const original = source();
    const bytes = packMaster(original.master, original.assets);
    const file = new File([bytesPart(bytes)], "found.master");
    const result = await locateLibraryFile(original.master.id, file);
    expect(result.path).toBeUndefined();
    expect(masterIndex()[original.master.id].path).toBe("found.master");
    expect(cached.get(original.master.id)).toEqual(bytes);
  });

  it("downloads an independent file when browser file access is absent", async () => {
    fs.native = false;
    const original = source();
    const result = await duplicateLibraryMaster(original);
    expect(result?.path).toBeUndefined();
    const written = unpackMaster(fs.download.mock.calls[0][0]);
    expect(written.master.id).toBe(result?.master.id);
    expect(written.assets).toEqual(original.assets);
    expect(masterIndex()[result!.master.id].name).toBe(result?.master.name);
  });

  it("refuses a browser destination containing another file instead of overwriting it", async () => {
    fs.native = false;
    const original = source();
    const bytes = packMaster(original.master, original.assets);
    const handle = {
      name: "source.master",
      getFile: async () => new File([bytesPart(bytes)], "source.master", { lastModified: 1 }),
      createWritable: vi.fn(async () => ({ write: vi.fn(), close: vi.fn(), abort: vi.fn() })),
    };
    const pickerWindow: Window & { showSaveFilePicker?: unknown } = window;
    pickerWindow.showSaveFilePicker = async () => handle;
    await expect(duplicateLibraryMaster(original)).rejects.toThrow("Choose a new file");
    expect(handle.createWritable).not.toHaveBeenCalled();
    expect(masterIndex()).toEqual({});
  });

  it("reuses an explicitly located browser handle for a safe in-place display rename", async () => {
    fs.native = false;
    const original = source();
    let contents = packMaster(original.master, original.assets);
    let staged = contents;
    const handle = {
      name: "browser.master",
      getFile: async () => new File([bytesPart(contents)], "browser.master", { lastModified: 1 }),
      createWritable: async () => ({
        write: async (bytes: Uint8Array) => { staged = bytes; }, close: async () => { contents = staged; },
      }),
    };
    const pickerWindow: Window & { showOpenFilePicker?: unknown } = window;
    pickerWindow.showOpenFilePicker = async () => [handle];
    try {
      await locateLibraryMaster(original.master.id);
      const result = await renameLibraryMaster(original.master.id, "Browser display name");
      expect(result?.path).toBeUndefined();
      expect(unpackMaster(contents)).toEqual({
        master: { ...original.master, name: "Browser display name" }, assets: original.assets,
      });
      expect(masterIndex()[original.master.id].path).toBe("browser.master");
    } finally {
      delete pickerWindow.showOpenFilePicker;
    }
  });

  it("does not save or register anything after picker cancellation", async () => {
    fs.save.mockResolvedValue(null);
    expect(await duplicateLibraryMaster(source())).toBeNull();
    expect(masterIndex()).toEqual({});
    expect(fs.files.size).toBe(0);
    expect(fs.download).not.toHaveBeenCalled();
  });
});
