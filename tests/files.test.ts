// files.test.ts — Tauri native save/open dialogs and path reuse.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile as readDisk, rename as renameDisk, rm, unlink, writeFile as writeDisk } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packLabel, unpackLabel } from "@/model/files";

const save = vi.fn();
const open = vi.fn();
const writeFile = vi.fn();
const openFile = vi.fn();
const readFile = vi.fn();
const rename = vi.fn();
const remove = vi.fn();
const exists = vi.fn();
const stat = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({ save, open }));
vi.mock("@tauri-apps/plugin-fs", () => ({ open: openFile, writeFile, readFile, rename, remove, exists, stat }));
/** Matches the random `<stem>.saving-<uuid>.<ext>` temp path writeNativeAtomic uses. */
const temp = (stem: string, ext: string) => expect.stringMatching(new RegExp(`^${stem}\\.saving-[0-9a-f-]{36}\\.${ext}$`));
let tauri = false;
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => tauri }));
vi.mock("@/nativeSaveLock", () => import("./native-save-lock"));

import { nativeModifiedAt, openNativeFile, openThrough, readTarget, saveThrough } from "@/files";

// Crash recovery's rebind check (recovery.ts canRebind) reads this. The
// desktop stat itself is smoke-tested by hand, not here.
describe("nativeModifiedAt", () => {
  beforeEach(() => { exists.mockReset(); stat.mockReset(); });
  it("returns the file's mtime in ms", async () => {
    exists.mockResolvedValue(true);
    stat.mockResolvedValue({ mtime: new Date(1234) });
    await expect(nativeModifiedAt("/w/a.label")).resolves.toBe(1234);
    expect(stat).toHaveBeenCalledWith("/w/a.label");
  });
  it("is null for a file that no longer exists, without a stat", async () => {
    exists.mockResolvedValue(false);
    await expect(nativeModifiedAt("/w/a.label")).resolves.toBeNull();
    expect(stat).not.toHaveBeenCalled();
  });
  it("is null when the platform reports no mtime", async () => {
    exists.mockResolvedValue(true);
    stat.mockResolvedValue({ mtime: null });
    await expect(nativeModifiedAt("/w/a.label")).resolves.toBeNull();
  });
});

describe("native file saving", () => {
  const options = {
    name: "Labradorite.label", type: "application/octet-stream",
    filter: { name: "Label", extensions: ["label"] },
    types: [],
  };
  const download = vi.fn();
  beforeEach(() => {
    tauri = true;
    save.mockReset();
    writeFile.mockReset();
    openFile.mockReset();
    openFile.mockImplementation(async (path: string) => ({
      write: async (bytes: Uint8Array) => {
        await writeFile(path, bytes, { createNew: true });
        return bytes.length;
      },
      close: async () => {},
    }));
    rename.mockReset();
    remove.mockReset();
    download.mockReset();
    exists.mockResolvedValue(false);
    stat.mockResolvedValue({ mtime: new Date(1) });
  });
  afterEach(() => { tauri = false; });

  it("opens a native Save As dialog and writes its selected path", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    save.mockResolvedValue("/labels/Labradorite.label");

    await expect(saveThrough(bytes, options, download)).resolves.toMatchObject({
      name: "/labels/Labradorite.label", bytes, target: { path: "/labels/Labradorite.label" },
    });

    expect(save).toHaveBeenCalledWith({
      defaultPath: "Labradorite.label",
      filters: [{ name: "Label", extensions: ["label"] }],
    });
    expect(writeFile).toHaveBeenCalledWith(temp("/labels/Labradorite", "label"), bytes, { createNew: true });
    expect(rename).toHaveBeenCalledWith(temp("/labels/Labradorite", "label"), "/labels/Labradorite.label");
    expect(rename.mock.calls[0][0]).toBe(writeFile.mock.calls[0][0]);
  });

  it("reuses an existing Save path without opening another dialog", async () => {
    const bytes = new Uint8Array([4, 5, 6]);

    await expect(saveThrough(bytes, { ...options, target: { path: "/labels/existing.label" } }, download))
      .resolves.toMatchObject({ name: "/labels/existing.label" });

    expect(save).not.toHaveBeenCalled();
    expect(writeFile).toHaveBeenCalledWith(temp("/labels/existing", "label"), bytes, { createNew: true });
    expect(rename).toHaveBeenCalledWith(temp("/labels/existing", "label"), "/labels/existing.label");
  });

  it("leaves the selected desktop master intact when its replacement is declined", async () => {
    save.mockResolvedValue("/labels/Brand.master");
    const result = await saveThrough(new Uint8Array([7]), {
      ...options, name: "New.master", beforeWrite: async () => false,
    }, download);
    expect(result).toBeNull();
    expect(writeFile).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it("treats a cancelled dialog as no save", async () => {
    save.mockResolvedValue(null);

    await expect(saveThrough(new Uint8Array([7]), options, download)).resolves.toBeNull();

    expect(writeFile).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it("propagates write failures instead of pretending the save completed", async () => {
    save.mockResolvedValue("/labels/unwritable.label");
    writeFile.mockRejectedValue(new Error("permission denied"));

    await expect(saveThrough(new Uint8Array([8]), options, download)).rejects.toThrow("permission denied");
    expect(download).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
  });

  it("never overwrites the original when the temp write fails, and cleans up the temp", async () => {
    writeFile.mockRejectedValue(new Error("disk full"));

    await expect(saveThrough(new Uint8Array([9]), { ...options, target: { path: "/m/Big.MASTER" } }, download))
      .rejects.toThrow("disk full");
    expect(writeFile).toHaveBeenCalledWith(temp("/m/Big", "MASTER"), expect.any(Uint8Array), { createNew: true });
    expect(rename).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith(writeFile.mock.calls[0][0]);
  });

  it("removes the temp when the rename fails", async () => {
    rename.mockRejectedValue(new Error("rename refused"));

    await expect(saveThrough(new Uint8Array([7]), { ...options, target: { path: "/labels/x.label" } }, download))
      .rejects.toThrow("rename refused");
    expect(remove).toHaveBeenCalledWith(writeFile.mock.calls[0][0]);
  });

  it.each(["write", "rename"])("reopens the original artwork after an interrupted %s, then saves its replacement", async (interrupted) => {
    const dir = await mkdtemp(join(tmpdir(), "label-save-reopen-"));
    const path = join(dir, "art.label");
    const label = { formatVersion: 3 as const, masterId: "m", enabledVariants: [], values: {} };
    const originalArt = { name: "original.png", bytes: new Uint8Array([1, 2, 3]) };
    const replacementArt = { name: "replacement.png", bytes: new Uint8Array([4, 5, 6]) };
    const original = packLabel(label, { texture: originalArt });
    const replacement = packLabel(label, { texture: replacementArt });
    try {
      await writeDisk(path, original);
      writeFile.mockImplementation((target: string, bytes: Uint8Array) => writeDisk(target, bytes, { flag: "wx" }));
      rename.mockImplementation(renameDisk);
      remove.mockImplementation(unlink);
      if (interrupted === "write") writeFile.mockImplementationOnce(async (target: string, bytes: Uint8Array) => {
        await writeDisk(target, bytes.subarray(0, Math.floor(bytes.length / 2)), { flag: "wx" });
        throw new Error("Save interrupted");
      });
      else rename.mockRejectedValueOnce(new Error("Save interrupted"));

      await expect(saveThrough(replacement, { ...options, target: { path } }, download)).rejects.toThrow("Save interrupted");
      const reopened = unpackLabel(new Uint8Array(await readDisk(path)));
      expect(reopened.assets.texture).toEqual(originalArt);
      expect(reopened.label).toEqual(label);

      await saveThrough(replacement, { ...options, target: { path } }, download);
      expect(unpackLabel(new Uint8Array(await readDisk(path))).assets.texture).toEqual(replacementArt);
      expect(download).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(["pdf", "psd", "ai", "zip"])("atomically replaces a .%s export and can reuse the exact dialog path", async (extension) => {
    const name = `Labradorite.${extension}`;
    const path = `/exports/${name}`;
    const filter = { name: extension.toUpperCase(), extensions: [extension] };
    save.mockResolvedValue(path);
    const saved = await saveThrough(new Uint8Array([6]), { ...options, name, filter }, download);
    await saveThrough(new Uint8Array([7]), { ...options, name, filter, target: saved?.target }, download);
    expect(save).toHaveBeenCalledExactlyOnceWith({ defaultPath: name, filters: [filter] });
    expect(writeFile.mock.calls).toEqual([
      [temp("/exports/Labradorite", extension), new Uint8Array([6]), { createNew: true }],
      [temp("/exports/Labradorite", extension), new Uint8Array([7]), { createNew: true }],
    ]);
    expect(rename.mock.calls).toEqual([
      [temp("/exports/Labradorite", extension), path], [temp("/exports/Labradorite", extension), path],
    ]);
  });
});

describe("native file opening", () => {
  beforeEach(() => {
    open.mockReset();
  });

  it("opens a native Open dialog and returns the selected path", async () => {
    open.mockResolvedValue("/masters/Mine.master");
    await expect(openNativeFile({
      filter: { name: "Label master", extensions: ["master"] },
    })).resolves.toBe("/masters/Mine.master");
    expect(open).toHaveBeenCalledWith({
      multiple: false,
      filters: [{ name: "Label master", extensions: ["master"] }],
    });
  });

  it("treats a cancelled dialog as no open", async () => {
    open.mockResolvedValue(null);
    await expect(openNativeFile({
      filter: { name: "Label master", extensions: ["master"] },
    })).resolves.toBeNull();
  });

  // Import Font… takes one to three files of a family at once.
  it("with `multiple`, returns every selected path", async () => {
    open.mockResolvedValue(["/f/A-Regular.ttf", "/f/A-Bold.ttf"]);
    const filter = { name: "Font", extensions: ["ttf", "otf"] };
    await expect(openNativeFile({ filter, multiple: true })).resolves.toEqual(["/f/A-Regular.ttf", "/f/A-Bold.ttf"]);
    expect(open).toHaveBeenCalledWith({ multiple: true, filters: [filter] });
  });

  it("openThrough with `multiple` gives a target per path, and reads each one's bytes", async () => {
    tauri = true;
    try {
      open.mockResolvedValue(["/f/A-Bold.ttf"]);
      readFile.mockResolvedValue(new Uint8Array([1, 2]));
      const targets = await openThrough({ filter: { name: "Font", extensions: ["ttf"] }, types: [], multiple: true });
      expect(targets).toEqual([{ path: "/f/A-Bold.ttf" }]);
      await expect(readTarget(targets![0])).resolves.toEqual({ name: "A-Bold.ttf", bytes: new Uint8Array([1, 2]) });
    } finally { tauri = false; }
  });
});

describe("browser saveThrough", () => {
  const options = {
    name: "label.pdf", type: "application/pdf",
    filter: { name: "PDF file", extensions: ["pdf"] },
    types: [{ description: "PDF file", accept: { "application/pdf": [".pdf"] } }],
  };
  afterEach(() => { vi.unstubAllGlobals(); });

  // A long export build outlives Chrome's user-activation window, so the
  // picker throws SecurityError; the old saveVia downloaded instead.
  it("downloads when the picker refuses with a non-abort error", async () => {
    vi.stubGlobal("window", { showSaveFilePicker: vi.fn().mockRejectedValue(
      new DOMException("Must be handling a user gesture", "SecurityError")) });
    const download = vi.fn();
    const bytes = new Uint8Array([1]);
    await expect(saveThrough(bytes, options, download)).resolves.toEqual({ name: "label.pdf", bytes, target: undefined });
    expect(download).toHaveBeenCalledWith(bytes, "label.pdf", "application/pdf");
  });

  it("treats a dismissed picker as cancelled, with no download", async () => {
    vi.stubGlobal("window", { showSaveFilePicker: vi.fn().mockRejectedValue(new DOMException("cancelled", "AbortError")) });
    const download = vi.fn();
    await expect(saveThrough(new Uint8Array([1]), options, download)).resolves.toBeNull();
    expect(download).not.toHaveBeenCalled();
  });

  it.each(["createWritable", "write", "close"] as const)(
    "reports an AbortError from %s as a failed save, not a cancelled picker",
    async (step) => {
      const error = new DOMException("Browser blocked the file write", "AbortError");
      const writable = { write: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined) };
      const createWritable = vi.fn().mockResolvedValue(writable);
      if (step === "createWritable") createWritable.mockRejectedValue(error);
      else writable[step].mockRejectedValue(error);
      const handle = { name: "label.pdf", createWritable } as unknown as FileSystemFileHandle;
      const picker = vi.fn().mockResolvedValue(handle);
      vi.stubGlobal("window", { showSaveFilePicker: picker });
      const download = vi.fn();

      await expect(saveThrough(new Uint8Array([1]), options, download)).rejects.toBe(error);
      // A bound Save must report the same write failure without a new picker.
      await expect(saveThrough(new Uint8Array([1]), { ...options, target: { handle } }, download)).rejects.toBe(error);
      expect(picker).toHaveBeenCalledOnce();
      expect(download).not.toHaveBeenCalled();
    },
  );
});

describe("browser openThrough", () => {
  const options = {
    filter: { name: "Label", extensions: ["label"] },
    types: [{ description: "Label", accept: { "application/zip": [".label"] } }],
  };
  afterEach(() => { vi.unstubAllGlobals(); });
  /** A browser with the open picker; `coarse` says whether a finger is the pointer. */
  const browser = (coarse: boolean, pick = vi.fn().mockResolvedValue([{ name: "a.label" }])) => {
    vi.stubGlobal("window", { showOpenFilePicker: pick, matchMedia: (q: string) => ({ matches: coarse && q === "(pointer: coarse)" }) });
    return pick;
  };

  it("asks a mouse's picker for the file's type", async () => {
    const pick = browser(false);
    await expect(openThrough(options)).resolves.toEqual({ handle: { name: "a.label" } });
    expect(pick).toHaveBeenCalledWith({ types: options.types });
  });

  it("on a touch screen asks for no type, so no file is greyed out", async () => {
    const pick = browser(true);
    await openThrough(options);
    expect(pick).toHaveBeenCalledWith({});
  });

  // Review Focus 2
  it("a dismissed picker is a cancel, not an error", async () => {
    browser(true, vi.fn().mockRejectedValue(new DOMException("cancelled", "AbortError")));
    await expect(openThrough(options)).resolves.toBeNull();
  });

  it("with `multiple`, asks the picker for several files and returns them all", async () => {
    const pick = browser(false, vi.fn().mockResolvedValue([{ name: "a.ttf" }, { name: "b.ttf" }]));
    await expect(openThrough({ ...options, multiple: true })).resolves.toEqual([{ handle: { name: "a.ttf" } }, { handle: { name: "b.ttf" } }]);
    expect(pick).toHaveBeenCalledWith({ types: options.types, multiple: true });
  });

  it("with no picker, hands the open to the caller's file input", async () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    await expect(openThrough(options)).resolves.toBeUndefined();
  });
});
