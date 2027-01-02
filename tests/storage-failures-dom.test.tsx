// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { chmod, mkdtemp, open, readFile, readdir, rename, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "@/model/files";
import type * as AssetIo from "@/assets/io";
import type { MasterAssets } from "@/model/files";
import type { Doc } from "@/model/edit";
import type { Master } from "@/model/layers";
import { bytesPart } from "@/filePickers";
import { fileVersion, type FileBaseline, type FileVersion } from "@/fileVersions";
import { starterMaster } from "@/model/starterLayers";
import { useDocumentEdits } from "@/useDocumentEdits";
import { useMasterSession } from "@/useMasterSession";
import { useMasterSave } from "@/useMasterSave";
import { deferred } from "./deferred";

type SaveProbe = {
  bindPath: (path: string, known?: number) => void;
  bindHandle: (handle: FileSystemFileHandle) => void;
  boundHandle: () => FileSystemFileHandle | null;
  saveProject: (as?: boolean) => Promise<boolean>;
  filePath: string | null;
};

type MasterProbe = {
  edits: {
    doc: Doc;
    resetDoc: (doc: Doc) => void;
    editMaster: (change: (master: Master) => Master) => boolean;
  };
  session: {
    resetMaster: (master: Master, assets: MasterAssets, path?: string, handle?: FileSystemFileHandle, version?: FileVersion) => void;
    pristineMaster: { current: Master };
    masterFilePath: { current: { id: string; target: string } | null };
    masterFileHandle: { current: { id: string; target: FileSystemFileHandle } | null };
    masterBaseline: { current: () => FileBaseline };
  };
  save: { requestMasterSave: (as: boolean) => void; canSaveMaster: boolean };
};

const io = vi.hoisted(() => ({
  native: false, open: vi.fn(), write: vi.fn(), sync: vi.fn(), rename: vi.fn(), remove: vi.fn(), stat: vi.fn(),
  save: vi.fn(), message: vi.fn(), download: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => io.native }));
vi.mock("@/nativeSaveLock", async () => {
  // The mock factory is hoisted: load its disk-backed adapter inside it.
  const { acquireSaveLock } = await import("./native-save-lock");
  return {
    acquireSaveLock: async (path: string) => {
      const lease = await acquireSaveLock(path);
      return lease && { ...lease, sync: io.sync };
    },
  };
});
vi.mock("@tauri-apps/plugin-fs", () => ({
  open: io.open, rename: io.rename, remove: io.remove, stat: io.stat,
  readFile: async (path: string) => new Uint8Array(await readFile(path)),
  exists: async (path: string) => stat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false;
    throw error;
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: io.save, message: io.message }));
vi.mock("@/assets/io", async (importOriginal) => ({
  ...await importOriginal<typeof AssetIo>(), saveBytes: io.download,
}));
import { useProjectSave } from "@/useProjectSave";

function label(name: string): Uint8Array {
  return packLabel({ formatVersion: 3, masterId: "storage-test", enabledVariants: [], values: { name } }, {
    texture: { name: `${name}.png`, bytes: new Uint8Array([1, 9, 2, 8, 3]) },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  io.native = false;
  io.open.mockImplementation(nativeOpen);
  io.write.mockImplementation(async (file: FileHandle, bytes: Uint8Array) => (await file.write(bytes)).bytesWritten);
  io.sync.mockImplementation(async (path: string) => {
    const file = await open(path, "r+");
    try { await file.sync(); } finally { await file.close(); }
  });
  io.rename.mockImplementation(rename);
  io.remove.mockImplementation(unlink);
  io.stat.mockResolvedValue({ mtime: new Date(100) });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function nativeOpen(path: string) {
  const file = await open(path, "wx");
  return { write: (bytes: Uint8Array) => io.write(file, bytes), close: () => file.close() };
}

async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), "captiva-storage-failure-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "original.label");
  const original = label("Original");
  await writeFile(path, original);
  return { folder, path, original };
}

async function editor() {
  const state = { bytes: label("Dirty"), dirty: true };
  const onError = vi.fn();
  const onSaved = vi.fn(() => { state.dirty = false; return true; });
  let api!: SaveProbe;
  function Probe() {
    api = useProjectSave({ pack: () => state.bytes, exportBase: "copy", onError, onSaved });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => act(() => root.unmount()));
  await act(async () => { root.render(createElement(Probe)); });
  return { state, onError, onSaved, api: () => api };
}

it("disk full after a partial native write preserves the original, dirty artwork and a working retry", async () => {
  io.native = true;
  const { folder, path, original } = await fixture();
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  io.write.mockImplementationOnce(async (file: FileHandle, bytes: Uint8Array) => {
    await file.write(bytes.subarray(0, 24));
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  });

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(await readdir(folder)).toEqual(["original.label"]);
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
  expect(unpackLabel(tab.state.bytes).assets.texture?.name).toBe("Dirty.png");
  expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining("Free space or use Save As"));
  expect(io.download).not.toHaveBeenCalled();

  await act(async () => { expect(await tab.api().saveProject()).toBe(true); });
  const reopened = unpackLabel(new Uint8Array(await readFile(path)));
  expect(reopened.label?.values.name).toBe("Dirty");
  expect(reopened.assets.texture?.name).toBe("Dirty.png");
  expect(tab.state.dirty).toBe(false);
});

it.each([
  ["permission denial", "EACCES: permission denied", "Restore permission or use Save As"],
  ["disconnected drive", "ENODEV: device disconnected", "device disconnected"],
])("a native Save As %s leaves the label dirty and bound to its original file", async (_failure, message, remedy) => {
  io.native = true;
  const { folder, path, original } = await fixture();
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  const copy = join(folder, "failed-copy.label");
  io.save.mockResolvedValueOnce(copy);
  io.write.mockRejectedValueOnce(new Error(message));

  await act(async () => { expect(await tab.api().saveProject(true)).toBe(false); });
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(await readdir(folder)).toEqual(["original.label"]);
  expect(tab.api().filePath).toBe(path);
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
  expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining(remedy));
  expect(io.download).not.toHaveBeenCalled();
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a real sandbox directory write denial preserves the label and dirty binding",
  async () => {
    io.native = true;
    const { folder, path, original } = await fixture();
    const tab = await editor();
    act(() => tab.api().bindPath(path, 100));
    await chmod(folder, 0o500);
    try {
      await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
      expect(new Uint8Array(await readFile(path))).toEqual(original);
      expect(tab.api().filePath).toBe(path);
      expect(tab.state.dirty).toBe(true);
      expect(tab.onSaved).not.toHaveBeenCalled();
      expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining("Restore permission or use Save As"));
    } finally {
      await chmod(folder, 0o700);
    }
  },
);

it("a sandbox directory disappearing during a write cannot replace the original or clean its editor", async () => {
  io.native = true;
  const { folder, path, original } = await fixture();
  const disconnected = `${folder}-disconnected`;
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  io.write.mockImplementationOnce(async (file: FileHandle, bytes: Uint8Array) => {
    await rename(folder, disconnected);
    return (await file.write(bytes)).bytesWritten;
  });
  try {
    await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
    expect(new Uint8Array(await readFile(join(disconnected, "original.label")))).toEqual(original);
    expect(tab.api().filePath).toBe(path);
    expect(tab.state.dirty).toBe(true);
    expect(tab.onSaved).not.toHaveBeenCalled();
    expect(io.rename).not.toHaveBeenCalled();
    expect(io.download).not.toHaveBeenCalled();
  } finally {
    await rename(disconnected, folder);
  }
  expect(new Uint8Array(await readFile(path))).toEqual(original);
});

it("a delayed no-space error while flushing staged bytes preserves the label and permits retry", async () => {
  io.native = true;
  const { folder, path, original } = await fixture();
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  io.sync.mockRejectedValueOnce(new Error("ENOSPC: delayed allocation exhausted storage"));

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(await readdir(folder)).toEqual(["original.label"]);
  expect(io.rename).not.toHaveBeenCalled();
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
  expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining("Free space or use Save As"));

  await act(async () => { expect(await tab.api().saveProject()).toBe(true); });
  expect(new Uint8Array(await readFile(path))).toEqual(tab.state.bytes);
});

it("an interrupted native replacement leaves the old archive intact and saves dirty edits to a separate copy", async () => {
  io.native = true;
  const { folder, path, original } = await fixture();
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  io.rename.mockRejectedValueOnce(new DOMException("Replacement interrupted", "AbortError"));

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(await readdir(folder)).toEqual(["original.label"]);
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
  expect(tab.onError).toHaveBeenCalledWith("Could not save label: Replacement interrupted");

  const copy = join(folder, "separate.label");
  io.save.mockResolvedValueOnce(copy);
  await act(async () => { expect(await tab.api().saveProject(true)).toBe(true); });
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(unpackLabel(new Uint8Array(await readFile(copy))).label?.values.name).toBe("Dirty");
  expect(tab.api().filePath).toBe(copy);
  expect(io.download).not.toHaveBeenCalled();
});

it.each(["file", "symlink"] as const)("a colliding temporary %s is never overwritten or removed by cleanup", async (kind) => {
  io.native = true;
  const { folder, path, original } = await fixture();
  const uuid = "11111111-1111-4111-8111-111111111111";
  vi.spyOn(crypto, "randomUUID").mockReturnValue(uuid);
  const temp = join(folder, `original.saving-${uuid}.label`);
  const other = label("Other operator");
  if (kind === "file") await writeFile(temp, other);
  else {
    const victim = join(folder, "other.master");
    await writeFile(victim, other);
    await symlink(victim, temp);
  }
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(new Uint8Array(await readFile(temp))).toEqual(other);
  expect(io.remove).not.toHaveBeenCalledWith(temp);
  expect(io.write).not.toHaveBeenCalled();
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
});

it("short native writes finish every byte and close the owned handle before replacing the document", async () => {
  io.native = true;
  const { path } = await fixture();
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  let closed = false;
  io.open.mockImplementation(async (temp: string) => {
    if (temp.includes(".saving-lock.")) return nativeOpen(temp);
    const file = await open(temp, "wx");
    return {
      write: (bytes: Uint8Array) => io.write(file, bytes),
      close: async () => { await file.close(); closed = true; },
    };
  });
  io.write.mockImplementationOnce(async (file: FileHandle, bytes: Uint8Array) => (await file.write(bytes.subarray(0, 13))).bytesWritten);
  io.rename.mockImplementationOnce(async (from: string, to: string) => {
    expect(closed).toBe(true);
    await rename(from, to);
  });

  await act(async () => { expect(await tab.api().saveProject()).toBe(true); });
  expect(new Uint8Array(await readFile(path))).toEqual(tab.state.bytes);
  expect(unpackLabel(new Uint8Array(await readFile(path))).assets.texture?.name).toBe("Dirty.png");
});

it("a native write making no progress fails without replacing the document or spinning", async () => {
  io.native = true;
  const { folder, path, original } = await fixture();
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  io.write.mockResolvedValueOnce(0);

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(await readdir(folder)).toEqual(["original.label"]);
  expect(io.write).toHaveBeenCalledOnce();
  expect(io.rename).not.toHaveBeenCalled();
  expect(tab.state.dirty).toBe(true);
  expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining("Try again or use Save As"));
});

it("a failed native close prevents replacement and retains the original failure during cleanup", async () => {
  io.native = true;
  const { folder, path, original } = await fixture();
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  io.open.mockImplementation(async (temp: string) => {
    if (temp.includes(".saving-lock.")) return nativeOpen(temp);
    const file = await open(temp, "wx");
    return {
      write: (bytes: Uint8Array) => io.write(file, bytes),
      close: vi.fn().mockRejectedValueOnce(new Error("Close interrupted")).mockImplementation(() => file.close()),
    };
  });

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(await readdir(folder)).toEqual(["original.label"]);
  expect(io.rename).not.toHaveBeenCalled();
  expect(tab.state.dirty).toBe(true);
  expect(tab.onError).toHaveBeenCalledWith("Could not save label: Close interrupted");
});

it("revoked browser write permission keeps edits dirty and names the permission and Save As remedies", async () => {
  const tab = await editor();
  const committed = label("Original");
  const handle = {
    name: "original.label",
    getFile: async () => new File([bytesPart(committed)], "original.label", { lastModified: 1 }),
    createWritable: vi.fn().mockRejectedValue(new DOMException("Permission was revoked", "NotAllowedError")),
  } as unknown as FileSystemFileHandle;
  act(() => tab.api().bindHandle(handle));

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(unpackLabel(committed).label?.values.name).toBe("Original");
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
  expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining("Restore permission or use Save As"));
  expect(tab.api().boundHandle()).toBe(handle);
  expect(io.download).not.toHaveBeenCalled();

  let copied: Uint8Array | undefined;
  let staged: Uint8Array | undefined;
  const copy = {
    name: "separate.label",
    getFile: async () => new File([bytesPart(copied ?? new Uint8Array())], "separate.label", { lastModified: 1 }),
    createWritable: async () => ({
      write: async (bytes: Uint8Array) => { staged = bytes; }, close: async () => { copied = staged; },
    }),
  } as unknown as FileSystemFileHandle;
  vi.stubGlobal("showSaveFilePicker", vi.fn().mockResolvedValue(copy));
  await act(async () => { expect(await tab.api().saveProject(true)).toBe(true); });
  expect(unpackLabel(copied!).label?.values.name).toBe("Dirty");
  expect(unpackLabel(committed).label?.values.name).toBe("Original");
  expect(tab.api().boundHandle()).toBe(copy);
});

it("an interrupted browser commit aborts staged bytes and releases the lock so retry can save the dirty document", async () => {
  const tab = await editor();
  const original = label("Original");
  let committed = original;
  let locked = false;
  let interrupt = true;
  const abort = vi.fn(async () => { locked = false; });
  const handle = {
    name: "original.label",
    getFile: async () => new File([bytesPart(committed)], "original.label", { lastModified: 1 }),
    createWritable: async () => {
      if (locked) throw new DOMException("Another write holds this file", "NoModificationAllowedError");
      locked = true;
      let staged: Uint8Array = new Uint8Array();
      return {
        write: async (bytes: Uint8Array) => { staged = bytes; },
        close: async () => {
          if (interrupt) throw new DOMException("Commit interrupted", "AbortError");
          committed = staged;
          locked = false;
        },
        abort,
      };
    },
  } as unknown as FileSystemFileHandle;
  act(() => tab.api().bindHandle(handle));

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(committed).toBe(original);
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
  expect(abort).toHaveBeenCalledOnce();
  expect(locked).toBe(false);
  expect(tab.onError).toHaveBeenCalledWith("Could not save label: Commit interrupted");

  interrupt = false;
  await act(async () => { expect(await tab.api().saveProject()).toBe(true); });
  expect(unpackLabel(committed).label?.values.name).toBe("Dirty");
  expect(tab.state.dirty).toBe(false);
  expect(io.download).not.toHaveBeenCalled();
});

it.each([
  ["write", "QuotaExceededError", "Free space or use Save As"],
  ["close", "NotFoundError", "Drive disconnected"],
] as const)("a browser label Save As failure at %s preserves its original handle and dirty bytes", async (step, name, remedy) => {
  const tab = await editor();
  const original = label("Original");
  const originalHandle = {
    name: "original.label",
    getFile: async () => new File([bytesPart(original)], "original.label", { lastModified: 1 }),
  } as unknown as FileSystemFileHandle;
  act(() => tab.api().bindHandle(originalHandle));
  const empty: Uint8Array = new Uint8Array();
  let committed = empty;
  let staged = empty;
  const stream = {
    write: vi.fn(async (bytes: Uint8Array) => { staged = bytes; }),
    close: vi.fn(async () => { committed = staged; }),
    abort: vi.fn(),
  };
  stream[step].mockRejectedValueOnce(new DOMException("Drive disconnected", name));
  const copy = {
    name: "failed-copy.label",
    getFile: async () => new File([bytesPart(committed)], "failed-copy.label", { lastModified: 1 }),
    createWritable: async () => stream,
  } as unknown as FileSystemFileHandle;
  vi.stubGlobal("showSaveFilePicker", vi.fn().mockResolvedValueOnce(copy));

  await act(async () => { expect(await tab.api().saveProject(true)).toBe(false); });
  expect(committed).toBe(empty);
  expect(unpackLabel(original).label?.values.name).toBe("Original");
  expect(tab.api().boundHandle()).toBe(originalHandle);
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
  expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining(remedy));
  expect(stream.abort).toHaveBeenCalledOnce();
  expect(io.download).not.toHaveBeenCalled();
});

async function masterEditor() {
  const failure = deferred<void>();
  const onError = vi.fn(() => failure.resolve());
  const refreshLibrary = vi.fn();
  const artwork = { texture: null, mask: null, customImages: {} };
  let api!: MasterProbe;
  function Probe() {
    const edits = useDocumentEdits(vi.fn(), "storage-master-error");
    const session = useMasterSession(edits.docRef);
    const save = useMasterSave({
      edits, session, artwork, version: null, templateMoved: edits.doc.master !== session.pristineMaster.current,
      active: true, unit: "in", hasKnownLabels: () => false,
      offerSwitch: vi.fn(), refreshLibrary, reportLoadError: onError, imageWarningId: "storage-master-image",
    });
    api = { edits, session, save };
    return null;
  }
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => act(() => root.unmount()));
  await act(async () => { root.render(createElement(Probe)); });
  return { api: () => api, onError, refreshLibrary, failure };
}

it.each([
  ["disk full", "ENOSPC: no space left on device", "Free space or use Save As"],
  ["permission denial", "EACCES: permission denied", "Restore permission or use Save As"],
  ["disconnect", "ENODEV: device disconnected", "device disconnected"],
])("a native master Save As %s preserves the original binding, identity and dirty baseline", async (failure, message, remedy) => {
  io.native = true;
  const folder = await mkdtemp(join(tmpdir(), "captiva-master-write-failure-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "original.master");
  const original = { ...starterMaster(), id: "storage-master", name: "Original master" };
  const bytes = packMaster(original, {});
  await writeFile(path, bytes);
  const baseline = await fileVersion(bytes, 100);
  const tab = await masterEditor();
  await act(async () => {
    tab.api().edits.resetDoc({
      master: original, label: { formatVersion: 3, masterId: original.id, enabledVariants: [], values: {} },
    });
    tab.api().session.resetMaster(original, {}, path, undefined, baseline);
  });
  act(() => { tab.api().edits.editMaster((master) => ({ ...master, name: "Dirty master" })); });
  const copy = join(folder, "failed-copy.master");
  io.save.mockResolvedValueOnce(copy);
  if (failure === "disk full") io.write.mockImplementationOnce(async (file: FileHandle, data: Uint8Array) => {
    await file.write(data.subarray(0, 24));
    throw new Error(message);
  });
  else if (failure === "permission denial") {
    io.open.mockImplementationOnce(nativeOpen).mockRejectedValueOnce(new Error(message));
  } else io.sync.mockRejectedValueOnce(new Error(message));

  await act(async () => {
    tab.api().save.requestMasterSave(true);
    await tab.failure.promise;
  });
  expect(new Uint8Array(await readFile(path))).toEqual(bytes);
  expect(unpackMaster(new Uint8Array(await readFile(path))).master.name).toBe("Original master");
  expect(await readdir(folder)).toEqual(["original.master"]);
  expect(tab.api().session.masterFilePath.current).toEqual({ id: original.id, target: path });
  expect(tab.api().session.pristineMaster.current).toBe(original);
  expect(tab.api().session.masterBaseline.current()).toEqual(baseline);
  expect(tab.api().edits.doc.master).toMatchObject({ id: original.id, name: "Dirty master" });
  expect(tab.api().save.canSaveMaster).toBe(true);
  expect(tab.refreshLibrary).not.toHaveBeenCalled();
  expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining(remedy));
  expect(io.download).not.toHaveBeenCalled();
});

it.each([
  ["createWritable", "NotAllowedError", "Restore permission or use Save As"],
  ["write", "QuotaExceededError", "Free space or use Save As"],
  ["close", "NotFoundError", "Drive disconnected"],
] as const)("a browser master Save As failure at %s never adopts the failed fork or marks its edits clean", async (step, name, remedy) => {
  const original = { ...starterMaster(), id: "storage-master", name: "Original master" };
  const originalBytes = packMaster(original, {});
  const baseline = await fileVersion(originalBytes, 1);
  const originalHandle = {
    name: "original.master",
    getFile: async () => new File([bytesPart(originalBytes)], "original.master", { lastModified: 1 }),
  } as unknown as FileSystemFileHandle;
  const tab = await masterEditor();
  await act(async () => {
    tab.api().edits.resetDoc({
      master: original, label: { formatVersion: 3, masterId: original.id, enabledVariants: [], values: {} },
    });
    tab.api().session.resetMaster(original, {}, undefined, originalHandle, baseline);
  });
  act(() => { tab.api().edits.editMaster((master) => ({ ...master, name: "Dirty master" })); });
  const empty: Uint8Array = new Uint8Array();
  let committed = empty;
  let staged = empty;
  const error = new DOMException("Drive disconnected", name);
  const stream = {
    write: vi.fn(async (data: Uint8Array) => { staged = data; }),
    close: vi.fn(async () => { committed = staged; }),
    abort: vi.fn(),
  };
  const createWritable = vi.fn(async () => stream);
  if (step === "createWritable") createWritable.mockRejectedValueOnce(error);
  else stream[step].mockRejectedValueOnce(error);
  const copy = {
    name: "failed-copy.master",
    getFile: async () => new File([bytesPart(committed)], "failed-copy.master", { lastModified: 1 }),
    createWritable,
  } as unknown as FileSystemFileHandle;
  vi.stubGlobal("showSaveFilePicker", vi.fn().mockResolvedValueOnce(copy));

  await act(async () => {
    tab.api().save.requestMasterSave(true);
    await tab.failure.promise;
  });
  expect(committed).toBe(empty);
  expect(unpackMaster(originalBytes).master.name).toBe("Original master");
  expect(tab.api().session.masterFileHandle.current).toEqual({ id: original.id, target: originalHandle });
  expect(tab.api().session.masterBaseline.current()).toEqual(baseline);
  expect(tab.api().session.pristineMaster.current).toBe(original);
  expect(tab.api().edits.doc.master).toMatchObject({ id: original.id, name: "Dirty master" });
  expect(tab.api().save.canSaveMaster).toBe(true);
  expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining(remedy));
  expect(tab.refreshLibrary).not.toHaveBeenCalled();
  expect(io.download).not.toHaveBeenCalled();
  if (step !== "createWritable") expect(stream.abort).toHaveBeenCalledOnce();
});

it("external changes survive Cancel and Save As while the pending edits remain available", async () => {
  io.native = true;
  const { folder, path } = await fixture();
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  const external = label("External");
  await writeFile(path, external);
  io.stat.mockResolvedValue({ mtime: new Date(200) });
  io.message.mockResolvedValueOnce("Cancel");

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(new Uint8Array(await readFile(path))).toEqual(external);
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
  expect(io.write).not.toHaveBeenCalled();
  expect(io.message.mock.calls[0][1]).toMatchObject({ title: "original.label has changed" });

  const copy = join(folder, "my-edits.label");
  io.message.mockResolvedValueOnce("Save As…");
  io.save.mockResolvedValueOnce(copy);
  await act(async () => { expect(await tab.api().saveProject()).toBe(true); });
  expect(new Uint8Array(await readFile(path))).toEqual(external);
  expect(unpackLabel(new Uint8Array(await readFile(copy))).label?.values.name).toBe("Dirty");
  expect(tab.api().filePath).toBe(copy);
});

it("a failed external-change check cannot silently authorize overwriting an existing archive", async () => {
  io.native = true;
  const { path, original } = await fixture();
  const tab = await editor();
  act(() => tab.api().bindPath(path, 100));
  io.stat.mockRejectedValueOnce(new Error("permission denied while checking metadata"));

  await act(async () => { expect(await tab.api().saveProject()).toBe(false); });
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(io.write).not.toHaveBeenCalled();
  expect(tab.state.dirty).toBe(true);
  expect(tab.onSaved).not.toHaveBeenCalled();
  expect(tab.onError).toHaveBeenCalledWith(expect.stringContaining("Restore access or use Save As to save a separate copy"));
});
