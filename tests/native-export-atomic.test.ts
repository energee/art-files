import { mkdtemp, open, readFile, readdir, rename, rm, stat, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPsd, writePsdUint8Array } from "ag-psd";
import { strToU8, strFromU8, unzipSync, zipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { saveThrough } from "@/files";
import { deferred } from "./deferred";

const io = vi.hoisted(() => ({ write: vi.fn(), close: vi.fn(), sync: vi.fn(), rename: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
// Keep the real filesystem and independent O_EXCL writers. Rust tests cover
// OS-lock recovery, exact native scope checks and killed writer processes.
vi.mock("@/nativeSaveLock", async () => {
  const { acquireSaveLock } = await import("./native-save-lock");
  return {
    acquireSaveLock: async (path: string) => {
      const lease = await acquireSaveLock(path);
      return lease && { ...lease, sync: io.sync };
    },
  };
});
vi.mock("@tauri-apps/plugin-fs", () => ({
  readFile: async (path: string) => new Uint8Array(await readFile(path)),
  exists: async (path: string) => stat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false;
    throw error;
  }),
  stat, remove: unlink, rename: io.rename,
  open: async (path: string) => {
    const file = await open(path, "wx");
    return {
      write: (bytes: Uint8Array) => io.write(file, bytes),
      close: () => /\.saving-lock(?:\.|$)/.test(path) ? file.close() : io.close(file),
    };
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  io.write.mockImplementation(async (file: FileHandle, bytes: Uint8Array) => (await file.write(bytes)).bytesWritten);
  io.close.mockImplementation((file: FileHandle) => file.close());
  io.rename.mockImplementation(rename);
  io.sync.mockImplementation(async (path: string) => {
    const file = await open(path, "r+");
    try { await file.sync(); } finally { await file.close(); }
  });
});

type Format = "pdf" | "psd" | "ai" | "zip";
async function output(format: Format, title: string): Promise<Uint8Array> {
  if (format === "zip") return zipSync({ "proof.txt": strToU8(title) });
  if (format === "psd") return writePsdUint8Array({ width: 1, height: 1, children: [{ name: title, children: [] }] });
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.addPage([72, 72]);
  return pdf.save();
}
async function titleOf(bytes: Uint8Array, format: Format): Promise<string | undefined> {
  if (format === "zip") return strFromU8(unzipSync(bytes)["proof.txt"]);
  if (format === "psd") return readPsd(bytes, { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true }).children?.[0].name;
  return (await PDFDocument.load(bytes)).getTitle();
}
async function destination(format: Format, name = `Été [approved].${format}`) {
  const folder = await mkdtemp(join(tmpdir(), "captiva-export-atomic-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, name);
  const original = await output(format, "Approved original");
  const edited = await output(format, "Recovered edit");
  await writeFile(path, original);
  const options = { name: path, type: "application/octet-stream", filter: { name: format, extensions: [format] }, types: [], target: { path } };
  return { folder, path, original, edited, options };
}

const failures = (["pdf", "psd", "ai", "zip"] as const).flatMap(format =>
  (["write", "close", "sync", "rename"] as const).map(step => ({ format, step })));
it.each(failures)("$format: an interrupted $step leaves the approved output readable and permits a complete retry", async ({ format, step }) => {
  const { folder, path, original, edited, options } = await destination(format);
  if (step === "write") io.write.mockImplementationOnce(async (file: FileHandle, bytes: Uint8Array) => {
    await file.write(bytes.subarray(0, Math.floor(bytes.length / 2)));
    throw new Error("Export interrupted");
  });
  else if (step === "close") io.close.mockImplementationOnce(async (file: FileHandle) => {
    await file.close();
    throw new Error("Export interrupted");
  });
  else io[step].mockRejectedValueOnce(new Error("Export interrupted"));
  const download = vi.fn();
  await expect(saveThrough(edited, options, download)).rejects.toThrow("Export interrupted");
  const preserved = new Uint8Array(await readFile(path));
  expect(preserved).toEqual(original);
  expect(await titleOf(preserved, format)).toBe("Approved original");
  expect(await readdir(folder)).toEqual([options.name.split("/").at(-1)]);
  expect(download).not.toHaveBeenCalled();

  await saveThrough(edited, options, download);
  const saved = new Uint8Array(await readFile(path));
  expect(saved).toEqual(edited);
  expect(await titleOf(saved, format)).toBe("Recovered edit");
});

it.each(["pdf", "psd", "ai", "zip"] as const)("%s: an external replacement during staging is never overwritten", async format => {
  const { folder, path, edited, options } = await destination(format);
  const external = await output(format, "Another operator's export");
  io.write.mockImplementationOnce(async (file: FileHandle, bytes: Uint8Array) => {
    await writeFile(path, external);
    return (await file.write(bytes)).bytesWritten;
  });
  await expect(saveThrough(edited, options, vi.fn())).rejects.toThrow("The destination changed during review");
  expect(new Uint8Array(await readFile(path))).toEqual(external);
  expect(await titleOf(new Uint8Array(await readFile(path)), format)).toBe("Another operator's export");
  expect(await readdir(folder)).toEqual([options.name.split("/").at(-1)]);
});

it("a cancelled proof review leaves the previous ZIP intact without staging a replacement", async () => {
  const { folder, path, original, edited, options } = await destination("zip");
  await expect(saveThrough(edited, { ...options, beforeWrite: async () => false }, vi.fn())).resolves.toBeNull();
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  expect(io.write).not.toHaveBeenCalled();
  expect(io.sync).not.toHaveBeenCalled();
  expect(await readdir(folder)).toEqual([options.name.split("/").at(-1)]);
});

it("competing exports cannot both replace the same destination, and a chosen name without an extension stays intact", async () => {
  const { path, original, edited, options } = await destination("pdf", "Été no extension");
  const entered = deferred<void>();
  const release = deferred<void>();
  onTestFinished(() => release.resolve());
  io.write.mockImplementationOnce(async (file: FileHandle, bytes: Uint8Array) => {
    entered.resolve();
    await release.promise;
    return (await file.write(bytes)).bytesWritten;
  });
  const first = saveThrough(edited, options, vi.fn());
  await entered.promise;
  await expect(saveThrough(original, options, vi.fn())).rejects.toThrow("Another save may be using");
  expect(new Uint8Array(await readFile(path))).toEqual(original);
  release.resolve();
  await first;
  expect(new Uint8Array(await readFile(path))).toEqual(edited);
});
