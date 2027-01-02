// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bytesPart } from "../src/filePickers";
import { chooseUsageFolder, scanUsageFolder } from "../src/masterUsageFiles";
import { packLabel, packMaster } from "../src/model/files";
import { analyzeMasterUsage } from "../src/model/masterUsage";
import { starterMaster } from "../src/model/starterLayers";

const io = vi.hoisted(() => ({ native: true, open: vi.fn(), readDir: vi.fn(), lstat: vi.fn(), readFile: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => io.native }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: io.open }));
vi.mock("@tauri-apps/plugin-fs", () => ({ readDir: io.readDir, lstat: io.lstat, readFile: io.readFile }));
const master = starterMaster();
const masterBytes = packMaster(master, {});
const labelBytes = packLabel({ formatVersion: 3, masterId: master.id, masterHint: "../../outside.master", values: {}, enabledVariants: [] }, {});
const dir = (name: string) => ({ name, isDirectory: true, isFile: false, isSymlink: false });
const regular = (name: string) => ({ name, isDirectory: false, isFile: true, isSymlink: false });
function file(path: string, bytes = masterBytes): File {
  const result = new File([bytesPart(bytes)], path.split("/").pop()!);
  Object.defineProperty(result, "webkitRelativePath", { value: path });
  return result;
}
const signal = () => new AbortController().signal;

beforeEach(() => {
  io.native = true;
  for (const mock of [io.open, io.readDir, io.lstat, io.readFile]) mock.mockReset();
  io.lstat.mockImplementation(async (path: string) => ({ isDirectory: !/\.(?:master|label)$/i.test(path), isFile: /\.(?:master|label)$/i.test(path), isSymlink: false, size: masterBytes.length }));
  io.readFile.mockResolvedValue(masterBytes);
  io.readDir.mockResolvedValue([]);
});

describe("explicit usage folder access", () => {
  it("uses a recursive native folder grant and preserves cancellation and browser fallback", async () => {
    io.open.mockResolvedValue("/chosen");
    expect(await chooseUsageFolder()).toBe("/chosen");
    expect(io.open).toHaveBeenCalledWith(expect.objectContaining({ directory: true, recursive: true, multiple: false, canCreateDirectories: false }));
    io.open.mockResolvedValue(null);
    expect(await chooseUsageFolder()).toBeNull();
    io.native = false;
    io.open.mockClear();
    expect(await chooseUsageFolder()).toBeUndefined();
    expect(io.open).not.toHaveBeenCalled();
  });

  it("reads only selected tree project files and never follows saved external hints", async () => {
    io.readDir.mockImplementation(async (path: string) => path === "/chosen" ? [dir("labels"), regular("design.MASTER"), regular("image.png")] : [regular("one.label")]);
    io.readFile.mockImplementation(async (path: string) => path.endsWith(".label") ? labelBytes : masterBytes);
    const result = await scanUsageFolder("/chosen", signal(), vi.fn());
    expect(result.complete).toBe(true);
    expect(io.readDir.mock.calls.map(([path]) => path)).toEqual(["/chosen", "/chosen/labels"]);
    expect(io.readFile.mock.calls.map(([path]) => path)).toEqual(["/chosen/labels/one.label", "/chosen/design.MASTER"]);
    expect(analyzeMasterUsage(result).groups[0].labels[0].status).toBe("stale");
    expect(result.files.every((entry) => !("bytes" in entry))).toBe(true);
  });

  it("skips symbolic links, including entries replaced after enumeration, and reports unknown scope", async () => {
    io.readDir.mockResolvedValue([{ ...dir("external"), isSymlink: true }, regular("changed.master"), regular("one.label")]);
    io.lstat.mockImplementation(async (path: string) => ({ isDirectory: path === "/chosen", isFile: path.endsWith(".label"), isSymlink: path.endsWith("changed.master"), size: labelBytes.length }));
    io.readFile.mockResolvedValue(labelBytes);
    const result = await scanUsageFolder("/chosen", signal(), vi.fn());
    expect(result.complete).toBe(false);
    expect(result.issues.map((issue) => issue.path)).toEqual(["external", "changed.master"]);
    expect(io.readFile).toHaveBeenCalledExactlyOnceWith("/chosen/one.label");
    expect(analyzeMasterUsage(result).groups[0].labels[0].status).toBe("unknown");
    expect(io.readDir).toHaveBeenCalledExactlyOnceWith("/chosen");
  });

  it("reports permission errors and leaves incomplete scope distinct from an empty folder", async () => {
    io.readDir.mockRejectedValue(new Error("Directory permission denied"));
    const result = await scanUsageFolder("/chosen", signal(), vi.fn());
    expect(result).toMatchObject({ complete: false, files: [], issues: [{ path: "/chosen", detail: "Directory permission denied" }] });
    io.readDir.mockResolvedValue([regular("unreadable.master")]);
    io.readFile.mockRejectedValue(new Error("File permission denied"));
    const unreadable = await scanUsageFolder("/chosen", signal(), vi.fn());
    expect(unreadable.files[0]).toMatchObject({ path: "unreadable.master", error: "File permission denied" });
  });

  it("uses browser relative paths, ignores unrelated files and rejects traversal or mixed roots without reading them", async () => {
    const bad = file("chosen/../escape.master");
    const mixed = file("different/design.master");
    const image = file("chosen/art.png");
    const reads = [bad, mixed, image].map((entry) => vi.spyOn(entry, "arrayBuffer"));
    const selected = file("chosen/templates/design.master");
    const result = await scanUsageFolder([selected, bad, mixed, image], signal(), vi.fn());
    expect(result.files.map((entry) => entry.path)).toEqual(["templates/design.master"]);
    expect(result.complete).toBe(false);
    expect(result.issues).toHaveLength(2);
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    expect(io.readFile).not.toHaveBeenCalled();
    expect(io.readDir).not.toHaveBeenCalled();
  });

  it("keeps equal basenames in distinct browser subfolders as duplicate IDs, not one file", async () => {
    const result = await scanUsageFolder([file("chosen/a/design.master"), file("chosen/b/design.master")], signal(), vi.fn());
    expect(analyzeMasterUsage(result).groups[0].masters.map((entry) => entry.path)).toEqual(["a/design.master", "b/design.master"]);
    const repeated = file("chosen/design.master");
    const read = vi.spyOn(repeated, "arrayBuffer");
    const duplicatePaths = await scanUsageFolder([repeated, repeated], signal(), vi.fn());
    expect(read).toHaveBeenCalledOnce();
    expect(duplicatePaths.complete).toBe(false);
    expect(duplicatePaths.issues[0].detail).toContain("duplicate file paths");
  });

  it("rejects oversized files before allocating bytes and bounds entry counts", async () => {
    const oversized = file("chosen/large.master");
    Object.defineProperty(oversized, "size", { value: 257 * 1024 * 1024 });
    const read = vi.spyOn(oversized, "arrayBuffer");
    const result = await scanUsageFolder([oversized], signal(), vi.fn());
    expect(read).not.toHaveBeenCalled();
    expect(result.files[0].error).toContain("256 MiB");
    const unrelated = file("chosen/ignore.png");
    const limited = await scanUsageFolder(Array.from({ length: 10_001 }, () => unrelated), signal(), vi.fn());
    expect(limited.complete).toBe(false);
    expect(limited.issues[0].detail).toContain("scan limit reached");
    expect(limited.files).toEqual([]);
  });

  it("bounds project counts and excessive folder depth without expensive fixtures", async () => {
    const entries = Array.from({ length: 1_001 }, (_, index) => file(`chosen/${index}.master`));
    for (const entry of entries) Object.defineProperty(entry, "size", { value: 257 * 1024 * 1024 });
    const limited = await scanUsageFolder(entries, signal(), vi.fn());
    expect(limited.files).toHaveLength(1_000);
    expect(limited.complete).toBe(false);
    const deep = file(`chosen/${"nested/".repeat(33)}design.master`);
    const read = vi.spyOn(deep, "arrayBuffer");
    const depth = await scanUsageFolder([deep], signal(), vi.fn());
    expect(read).not.toHaveBeenCalled();
    expect(depth.complete).toBe(false);
  });

  it("reports missing browser relative-path support without guessing an accessible folder", async () => {
    const selected = new File(["archive"], "design.master");
    const read = vi.spyOn(selected, "arrayBuffer");
    const result = await scanUsageFolder([selected], signal(), vi.fn());
    expect(read).not.toHaveBeenCalled();
    expect(result.complete).toBe(false);
    expect(result.issues[0].detail).toContain("safe relative file paths");
  });

  it("bounds native file and cumulative reads using metadata before allocating bytes", async () => {
    io.readDir.mockResolvedValue([regular("large.master")]);
    io.lstat.mockImplementation(async (path: string) => ({ isDirectory: path === "/chosen", isFile: path !== "/chosen", isSymlink: false, size: 257 * 1024 * 1024 }));
    const oversized = await scanUsageFolder("/chosen", signal(), vi.fn());
    expect(io.readFile).not.toHaveBeenCalled();
    expect(oversized.files[0].error).toContain("256 MiB");
    io.readDir.mockResolvedValue([regular("one.master"), regular("two.master"), regular("three.master")]);
    io.lstat.mockImplementation(async (path: string) => ({ isDirectory: path === "/chosen", isFile: path !== "/chosen", isSymlink: false, size: 256 * 1024 * 1024 }));
    const total = await scanUsageFolder("/chosen", signal(), vi.fn());
    expect(io.readFile.mock.calls.map(([path]) => path)).toEqual(["/chosen/one.master", "/chosen/two.master"]);
    expect(total.complete).toBe(false);
    expect(total.issues[0].detail).toContain("512 MiB");
  });

  it("stops after cancellation without reading the next file or returning partial success", async () => {
    const controller = new AbortController();
    const next = file("chosen/next.master");
    const read = vi.spyOn(next, "arrayBuffer");
    await expect(scanUsageFolder([file("chosen/first.master"), next], controller.signal, () => controller.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(read).not.toHaveBeenCalled();
  });
});
