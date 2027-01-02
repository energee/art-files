// @vitest-environment happy-dom
import { act, createElement } from "react";
import type { Resource } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { lstat, mkdtemp, open, readFile, readdir, rename, rm, stat, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { locks } from "node:worker_threads";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { bytesPart } from "@/filePickers";
import { fileVersion, type FileVersion } from "@/fileVersions";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "@/model/files";
import { starterMaster } from "@/model/starterLayers";
import { usageKind } from "@/model/masterUsage";
import { scanUsageFolder } from "@/masterUsageFiles";
import { saveArtifactPath } from "@/saveArtifacts";

const native = vi.hoisted(() => ({
  enabled: true, save: vi.fn(), message: vi.fn(), remove: vi.fn(),
  writing: null as null | ((path: string) => Promise<void>),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.enabled }));
vi.mock("@/nativeSaveLock", async () => {
  const { acquireSaveLock } = await import("./native-save-lock");
  return { acquireSaveLock: vi.fn(acquireSaveLock) };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: native.save, message: native.message }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readFile: async (path: string) => new Uint8Array(await readFile(path)),
  exists: async (path: string) => stat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false;
    throw error;
  }),
  stat, rename, remove: native.remove,
  lstat: async (path: string) => {
    const info = await lstat(path);
    return { size: info.size, isDirectory: info.isDirectory(), isFile: info.isFile(), isSymlink: info.isSymbolicLink() };
  },
  readDir: async (path: string) => (await readdir(path, { withFileTypes: true })).map((entry) => ({
    name: entry.name, isDirectory: entry.isDirectory(), isFile: entry.isFile(), isSymlink: entry.isSymbolicLink(),
  })),
  open: async (path: string) => {
    const file = await open(path, "wx");
    return {
      write: async (bytes: Uint8Array) => {
        await native.writing?.(path);
        return (await file.write(bytes)).bytesWritten;
      },
      close: () => file.close(),
    };
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  native.enabled = true;
  native.writing = null;
  native.remove.mockImplementation(unlink);
  native.message.mockResolvedValue("Cancel");
});
afterEach(() => { vi.unstubAllGlobals(); });

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}
function archive(name: string, extension = "label") {
  if (extension === "master") return packMaster({ ...starterMaster(), id: "race", name }, {});
  return packLabel({ formatVersion: 3, masterId: "race", enabledVariants: [], values: { name } }, {
    texture: { name: `${name}.png`, bytes: new Uint8Array([1, 2, 3]) },
  });
}
async function disk(extension = "label") {
  const folder = await mkdtemp(join(tmpdir(), "label-save-conflicts-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, `art.${extension}`);
  const bytes = archive("Original", extension);
  await writeFile(path, bytes);
  const info = await stat(path);
  return { folder, path, bytes, version: await fileVersion(bytes, info.mtime.getTime()) };
}
function documentName(bytes: Uint8Array, extension: string): string | undefined {
  return extension === "master" ? unpackMaster(bytes).master.name : unpackLabel(bytes).label?.values.name as string | undefined;
}

const options = (path: string, expectedVersion?: FileVersion | null) => ({
  name: path, type: "application/zip", filter: { name: "Project", extensions: ["label", "master"] }, types: [],
  target: { path }, expectedVersion,
});

// Fresh module instances stand in for independent windows: no shared JS
// queue can make these tests pass. Their only common arbiter is real O_EXCL.
async function windows() {
  vi.resetModules();
  const first = await import("@/files");
  vi.resetModules();
  const second = await import("@/files");
  return { first, second };
}

it.each(["label", "master"])("independent %s writers cannot both pass a stale check and replace each other", async (extension) => {
  const { path, bytes, version, folder } = await disk(extension);
  const { first, second } = await windows();
  const entered = gate();
  const held = gate();
  native.writing = async () => { entered.release(); await held.wait; };
  const writing = first.saveThrough(archive("First window", extension), options(path, version), vi.fn());
  onTestFinished(held.release);
  await entered.wait;

  const beforeWrite = vi.fn();
  await expect(second.saveThrough(archive("Second window", extension), { ...options(path, version), beforeWrite }, vi.fn()))
    .rejects.toThrow("Another save may be using");
  expect(beforeWrite).not.toHaveBeenCalled();
  expect(new Uint8Array(await readFile(path))).toEqual(bytes);
  expect(await readFile(saveArtifactPath(path, "lock"))).toEqual(Buffer.alloc(0));
  const inventory = await scanUsageFolder(folder, new AbortController().signal, vi.fn());
  expect(inventory.complete).toBe(true);
  expect(inventory.files).toEqual([expect.objectContaining({ path: `art.${extension}`, kind: extension, id: "race" })]);

  held.release();
  const saved = await writing;
  expect(documentName(new Uint8Array(await readFile(path)), extension)).toBe("First window");
  await expect(second.saveThrough(archive("Second window", extension), options(path, version), vi.fn()))
    .rejects.toThrow("The destination changed during review");
  expect(await readdir(folder)).toEqual([`art.${extension}`]);

  // Cancel and Save As preserve the first writer; explicit Overwrite can
  // replace exactly the revision the operator was shown.
  expect((await second.confirmOverwrite(path, version)).choice).toBe("cancel");
  native.message.mockResolvedValueOnce("Save As…");
  expect((await second.confirmOverwrite(path, version)).choice).toBe("save-as");
  native.message.mockResolvedValueOnce("Overwrite");
  const approved = await second.confirmOverwrite(path, version);
  native.writing = null;
  await second.saveThrough(archive("Second window", extension), options(path, approved.version), vi.fn());
  expect(documentName(new Uint8Array(await readFile(path)), extension)).toBe("Second window");
  expect(saved?.version?.digest).not.toBe((await fileVersion(new Uint8Array(await readFile(path)), null)).digest);
});

it("competing Save As pickers for a new destination cannot silently replace the first save", async () => {
  const { folder } = await disk();
  const path = join(folder, "new.label");
  const { first, second } = await windows();
  native.save.mockResolvedValue(path);
  const entered = gate();
  const held = gate();
  native.writing = async () => { entered.release(); await held.wait; };
  const pick = { ...options(path), target: null };
  const writing = first.saveThrough(archive("First"), pick, vi.fn());
  onTestFinished(held.release);
  await entered.wait;
  await expect(second.saveThrough(archive("Second"), pick, vi.fn())).rejects.toThrow("Another save may be using");
  held.release();
  await writing;
  expect(unpackLabel(new Uint8Array(await readFile(path))).label?.values.name).toBe("First");
});

it.each(["label", "master"])("an external %s change while approval is open invalidates even an explicit Overwrite", async (extension) => {
  const { path, version } = await disk(extension);
  const { first } = await windows();
  await writeFile(path, archive("First external edit", extension));
  const entered = gate();
  const held = gate();
  native.message.mockImplementationOnce(async () => { entered.release(); await held.wait; return "Overwrite"; });
  const approval = first.confirmOverwrite(path, version);
  onTestFinished(held.release);
  await entered.wait;
  const later = archive("Later external edit", extension);
  await writeFile(path, later);
  held.release();
  await expect(approval).rejects.toThrow("The destination changed during review");
  expect(new Uint8Array(await readFile(path))).toEqual(later);
});

it.each(["label", "master"])("an external %s edit during the staged write survives even with the original timestamp", async (extension) => {
  const { path, version, folder } = await disk(extension);
  const { first } = await windows();
  const external = archive("External during write", extension);
  const info = await stat(path);
  native.writing = async () => {
    await writeFile(path, external);
    await utimes(path, info.atime, info.mtime);
  };
  await expect(first.saveThrough(archive("Editor", extension), options(path, version), vi.fn()))
    .rejects.toThrow("The destination changed during review");
  expect(new Uint8Array(await readFile(path))).toEqual(external);
  expect(await readdir(folder)).toEqual([`art.${extension}`]);
});

it.each(["label", "master"])("a deleted %s destination recreated during staging belongs to its new writer", async (extension) => {
  const { path, folder } = await disk(extension);
  await unlink(path);
  const { first } = await windows();
  const replacement = archive("Recreated by another operator", extension);
  native.writing = async () => { await writeFile(path, replacement); };
  await expect(first.saveThrough(archive("Recovered edits", extension), options(path, null), vi.fn()))
    .rejects.toThrow("The destination changed during review");
  expect(new Uint8Array(await readFile(path))).toEqual(replacement);
  expect(await readdir(folder)).toEqual([`art.${extension}`]);
});

it.each(["file", "symlink"])("a pre-existing lock %s is never overwritten, followed or removed", async (kind) => {
  const { path, version, bytes, folder } = await disk();
  const lock = saveArtifactPath(path, "lock");
  const other = join(folder, "other.master");
  const external = archive("Other operator");
  await writeFile(other, external);
  if (kind === "symlink") await symlink(other, lock);
  else await writeFile(lock, external);
  const { first } = await windows();
  await expect(first.saveThrough(archive("Editor"), options(path, version), vi.fn()))
    .rejects.toThrow("Another save may be using art.label");
  expect(new Uint8Array(await readFile(path))).toEqual(bytes);
  expect(new Uint8Array(await readFile(lock))).toEqual(external);
  expect(new Uint8Array(await readFile(other))).toEqual(external);
  expect(native.remove).not.toHaveBeenCalled();
});

it.each(["Cancel", "Resume save", "external edit"] as const)("checks the original before resuming an interrupted save: %s", async (choice) => {
  const { path, version, bytes, folder } = await disk();
  const { first } = await windows();
  const { acquireSaveLock } = await import("@/nativeSaveLock");
  const close = vi.fn();
  vi.mocked(acquireSaveLock).mockResolvedValueOnce({
    interrupted: true, sync: vi.fn(), lock: { close } as unknown as Resource,
  });
  const external = archive("Different");
  native.message.mockImplementationOnce(async () => {
    expect(new Uint8Array(await readFile(path))).toEqual(bytes);
    if (choice === "external edit") await writeFile(path, external);
    return choice === "Cancel" ? choice : "Resume save";
  });
  const edited = archive("Recovered");
  const write = first.saveThrough(edited, options(path, version), vi.fn());
  if (choice === "external edit") await expect(write).rejects.toThrow("destination changed");
  else if (choice === "Cancel") await expect(write).resolves.toBeNull();
  else await write;
  const expected = { "Cancel": bytes, "Resume save": edited, "external edit": external }[choice];
  expect(new Uint8Array(await readFile(path))).toEqual(expected);
  expect(close).toHaveBeenCalledOnce();
  expect(await readdir(folder)).toEqual(["art.label"]);
});

it("save helpers never become labels or masters in usage and batch inventories", () => {
  for (const path of ["/a/art.label", "C:\\a\\art.MASTER"]) {
    expect(usageKind(saveArtifactPath(path, "lock"))).toBeUndefined();
    expect(usageKind(saveArtifactPath(path, "11111111-1111-4111-8111-111111111111"))).toBeUndefined();
    expect(usageKind(path)).toBe(path.endsWith("label") ? "label" : "master");
  }
  expect(usageKind("art.saving-draft.label")).toBe("label");
});

it("separate editor roots keep the losing edits dirty and do not adopt another writer's post-save baseline", async () => {
  const { path, version } = await disk();
  const { useProjectSave } = await import("@/useProjectSave");
  async function editor(name: string) {
    let api!: { bindPath: (path: string, known: FileVersion) => void; saveProject: (as?: boolean) => Promise<boolean> };
    const onSaved = vi.fn(() => true);
    const onError = vi.fn();
    function Probe() {
      api = useProjectSave({ pack: () => archive(name), exportBase: name, onSaved, onError });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    onTestFinished(() => act(() => root.unmount()));
    await act(async () => { root.render(createElement(Probe)); });
    act(() => api.bindPath(path, version));
    return { api: () => api, onSaved, onError };
  }
  const a = await editor("First editor");
  const b = await editor("Second editor");
  const copy = await editor("Separate copy");
  const entered = gate();
  const held = gate();
  native.writing = async () => { entered.release(); await held.wait; };
  let saving!: Promise<boolean>;
  await act(async () => { saving = a.api().saveProject(); });
  onTestFinished(held.release);
  await entered.wait;
  await act(async () => { expect(await b.api().saveProject()).toBe(false); });
  expect(b.onSaved).not.toHaveBeenCalled();
  expect(native.message).toHaveBeenCalledWith(expect.stringContaining("Another save may be using"), expect.anything());
  expect(b.onError).not.toHaveBeenCalled();
  const copyPath = path.replace("art.label", "alternate.label");
  native.writing = null;
  native.message.mockResolvedValueOnce("Save As…");
  native.save.mockResolvedValueOnce(copyPath);
  await act(async () => { expect(await copy.api().saveProject()).toBe(true); });
  expect(unpackLabel(new Uint8Array(await readFile(copyPath))).label?.values.name).toBe("Separate copy");
  expect(unpackLabel(new Uint8Array(await readFile(path))).label?.values.name).toBe("Original");
  held.release();
  await act(async () => { expect(await saving).toBe(true); });
  native.writing = null;
  await act(async () => { expect(await b.api().saveProject()).toBe(false); });
  expect(b.onSaved).not.toHaveBeenCalled();
  expect(unpackLabel(new Uint8Array(await readFile(path))).label?.values.name).toBe("First editor");

  // Simulate a sync tool writing exactly as our lock is released. The
  // successful save must bind its own temp's version, not stat this edit.
  native.remove.mockImplementationOnce(async (lock: string) => {
    await unlink(lock);
    await writeFile(path, archive("New external revision"));
  });
  await act(async () => { expect(await a.api().saveProject()).toBe(true); });
  native.message.mockClear();
  await act(async () => { expect(await a.api().saveProject()).toBe(false); });
  expect(native.message).toHaveBeenCalledOnce();
  expect(unpackLabel(new Uint8Array(await readFile(path))).label?.values.name).toBe("New external revision");
});

it.each(["label", "master"])("same-timestamp external %s edits still require approval from the content baseline", async (extension) => {
  const { path, version } = await disk(extension);
  const info = await stat(path);
  const external = archive("Changed without a new timestamp", extension);
  await writeFile(path, external);
  await utimes(path, info.atime, info.mtime);
  const { first } = await windows();
  expect((await first.confirmOverwrite(path, version)).choice).toBe("cancel");
  expect(native.message).toHaveBeenCalledOnce();
  expect(new Uint8Array(await readFile(path))).toEqual(external);
});

it("native Web Locks serialize browser windows even when streams ignore exclusive mode", async () => {
  native.enabled = false;
  vi.stubGlobal("navigator", { locks, language: "en", languages: ["en"] });
  const { first, second } = await windows();
  let committed = archive("Original");
  const entered = gate();
  const held = gate();
  let writes = 0;
  const handle = () => ({
    name: "art.label",
    getFile: async () => new File([bytesPart(committed)], "art.label", { lastModified: 1 }),
    createWritable: async () => {
      let staged = committed;
      return {
        write: async (bytes: Uint8Array) => { writes++; staged = bytes; entered.release(); await held.wait; },
        close: async () => { committed = staged; }, abort: async () => {},
      };
    },
  }) as unknown as FileSystemFileHandle;
  const expectedVersion = await fileVersion(committed, 1);
  const base = { ...options("art.label"), expectedVersion, target: { handle: handle() } };
  const writing = first.saveThrough(archive("First"), base, vi.fn());
  onTestFinished(held.release);
  await entered.wait;
  const competing = second.saveThrough(archive("Second"), { ...base, target: { handle: handle() } }, vi.fn());
  const rejected = expect(competing).rejects.toThrow("The destination changed during review");
  held.release();
  await writing;
  await rejected;
  expect(writes).toBe(1);
  expect(unpackLabel(committed).label?.values.name).toBe("First");
});

it("browser windows use exclusive streams and abort if external bytes change during staging", async () => {
  native.enabled = false;
  const { first, second } = await windows();
  let committed = archive("Original");
  let locked = false;
  const entered = gate();
  const held = gate();
  const modes: unknown[] = [];
  const abort = vi.fn(async () => { locked = false; });
  const handle = () => ({
    name: "art.label",
    getFile: async () => new File([bytesPart(committed)], "art.label", { lastModified: 1 }),
    createWritable: async (mode: unknown) => {
      modes.push(mode);
      if (locked) throw new DOMException("Another writer holds this file", "NoModificationAllowedError");
      locked = true;
      let staged = committed;
      return {
        write: async (bytes: Uint8Array) => { staged = bytes; entered.release(); await held.wait; },
        close: async () => { committed = staged; locked = false; }, abort,
      };
    },
  }) as unknown as FileSystemFileHandle;
  const original = await fileVersion(committed, 1);
  const browserOptions = { ...options("art.label", original), target: { handle: handle() } };
  // Remove the optional Web Locks path to exercise the independent native
  // FileSystemWritableFileStream lock, not an in-module queue.
  vi.stubGlobal("navigator", { language: "en", languages: ["en"] });
  const writing = first.saveThrough(archive("First"), browserOptions, vi.fn());
  onTestFinished(held.release);
  await entered.wait;
  await expect(second.saveThrough(archive("Second"), { ...browserOptions, target: { handle: handle() } }, vi.fn()))
    .rejects.toMatchObject({ name: "NoModificationAllowedError" });
  const external = archive("External");
  committed = external;
  held.release();
  await expect(writing).rejects.toThrow("The destination changed during review");
  expect(committed).toBe(external);
  expect(abort).toHaveBeenCalledOnce();
  expect(locked).toBe(false);
  expect(modes).toEqual([{ mode: "exclusive" }, { mode: "exclusive" }]);
});
