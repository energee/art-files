// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bytesPart } from "../src/filePickers";
import { chooseMasterHealthFiles, inspectKnownMasterHealth, inspectMasterHealthFiles } from "../src/masterHealthFiles";
import { duplicateMasterHealthIds } from "../src/masterHealth";
import { packMaster } from "../src/model/files";
import { starterMaster } from "../src/model/starterLayers";
import { healthRepairSource } from "../src/masterRepairSources";

const io = vi.hoisted(() => ({ native: true, read: vi.fn(), cache: vi.fn(), open: vi.fn(), target: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => io.native }));
vi.mock("@/files", () => ({ readNativeFile: io.read, openThrough: io.open, readTarget: io.target }));
vi.mock("@/masterCache", () => ({ cachedMaster: io.cache }));
const master = starterMaster();
const bytes = packMaster(master, {});

beforeEach(() => {
  io.native = true;
  for (const mock of [io.read, io.cache, io.open, io.target]) mock.mockReset();
  io.read.mockResolvedValue(bytes);
  io.target.mockImplementation(async (target) => ({ name: target.path ?? target.handle.name, bytes }));
  localStorage.clear();
});

describe("master health file scope", () => {
  it("preserves original native permission errors without falling back to a healthy cache or changing location", async () => {
    localStorage.setItem("labellab.master:starter", JSON.stringify({ name: "Starter", path: "/original.master", lastSeen: "today" }));
    const before = localStorage.getItem("labellab.master:starter");
    io.read.mockRejectedValue(new Error("Permission denied: /original.master"));
    io.cache.mockResolvedValue(bytes);
    const report = await inspectKnownMasterHealth(master.id, "/original.master");
    expect(report.location).toBe("/original.master");
    expect(report.checked).toEqual([]);
    expect(report.findings).toEqual([{ category: "data", detail: "Permission denied: /original.master" }]);
    expect(io.cache).not.toHaveBeenCalled();
    expect(io.open).not.toHaveBeenCalled();
    expect(localStorage.getItem("labellab.master:starter")).toBe(before);
  });

  it("reports a mismatched native ID without reassigning the original row", async () => {
    const report = await inspectKnownMasterHealth("expected-id", "/original.master");
    expect(report.id).toBe(master.id);
    expect(report.findings).toEqual([{ category: "data", detail: expect.stringContaining("Expected master ID expected-id") }]);
    expect(localStorage.length).toBe(0);
  });

  it("does not claim a browser cached copy proves its original file is available", async () => {
    io.native = false;
    io.cache.mockResolvedValue(bytes);
    const report = await inspectKnownMasterHealth(master.id, "original.master");
    expect(report.findings).toContainEqual({ category: "data", detail: "Original file not checked. Choose it with Check files." });
    expect(report.location).toBe("Remembered copy: original.master");
    expect(io.read).not.toHaveBeenCalled();
    expect(io.open).not.toHaveBeenCalled();
  });

  it("checks explicit distinct native files once each and surfaces duplicate IDs", async () => {
    io.open.mockResolvedValue([{ path: "/one.master" }, { path: "/one.master" }, { path: "/two.master" }]);
    const reports = await chooseMasterHealthFiles();
    expect(duplicateMasterHealthIds(reports!)).toEqual([{ id: master.id, locations: ["/one.master", "/two.master"] }]);
    expect(io.target.mock.calls.map(([target]) => target.path)).toEqual(["/one.master", "/two.master"]);
    expect(localStorage.length).toBe(0);
  });

  it("distinguishes equal browser filenames by file identity instead of inventing or hiding duplicates", async () => {
    io.native = false;
    const one = { name: "same.master", getFile: vi.fn(async () => new File([bytesPart(bytes)], "same.master")), isSameEntry: async (other: unknown) => other === one || other === alias };
    const alias = { name: "same.master", isSameEntry: async () => true };
    const two = { name: "same.master", getFile: vi.fn(async () => new File([bytesPart(bytes)], "same.master")), isSameEntry: async () => false };
    io.open.mockResolvedValue([{ handle: one }, { handle: alias }, { handle: two }]);
    const reports = await chooseMasterHealthFiles();
    expect(duplicateMasterHealthIds(reports!)).toEqual([{ id: master.id, locations: ["Selected file 1: same.master", "Selected file 2: same.master"] }]);
    expect(one.getFile).toHaveBeenCalledOnce();
    expect(two.getFile).toHaveBeenCalledOnce();
    // A repeated selection starts a new scope, not another claimed file.
    io.open.mockResolvedValue([{ handle: one }]);
    expect(duplicateMasterHealthIds((await chooseMasterHealthFiles())!)).toEqual([]);
  });

  it("handles file-input batches and inaccessible files without changing the index", async () => {
    const one = new File([bytesPart(bytes)], "one.master");
    const two = new File([bytesPart(bytes)], "two.master");
    vi.spyOn(one, "arrayBuffer").mockRejectedValueOnce(new Error("File is no longer readable"));
    const reports = await inspectMasterHealthFiles([one, one, two]);
    expect(reports[0].checked).toEqual([]);
    expect(reports[0].findings[0].detail).toBe("File is no longer readable");
    expect(reports[1].id).toBe(master.id);
    expect(localStorage.length).toBe(0);
  });

  it("rejects a checked file changed before repair even if its master ID is unchanged", async () => {
    io.open.mockResolvedValue([{ path: "/checked.master" }]);
    const [report] = (await chooseMasterHealthFiles())!;
    const read = healthRepairSource(report)!;
    io.target.mockResolvedValue({ name: "checked.master", bytes: packMaster({ ...master, name: "New disk contents" }, {}) });
    await expect(read()).rejects.toThrow("The checked file changed.");
    expect(localStorage.length).toBe(0);
  });

  it("refuses oversized browser masters before allocating their bytes", async () => {
    const file = new File([], "too-large.master");
    Object.defineProperty(file, "size", { value: 256 * 1024 * 1024 + 1 });
    const read = vi.spyOn(file, "arrayBuffer");
    const [report] = await inspectMasterHealthFiles([file]);
    expect(read).not.toHaveBeenCalled();
    expect(report.checked).toEqual([]);
    expect(report.findings[0].detail).toContain("Archive is too large");
  });

  it("preserves picker cancellation and the ordinary browser input fallback", async () => {
    io.open.mockResolvedValueOnce(null).mockResolvedValueOnce(undefined);
    expect(await chooseMasterHealthFiles()).toBeNull();
    expect(await chooseMasterHealthFiles()).toBeUndefined();
    expect(io.read).not.toHaveBeenCalled();
    expect(io.target).not.toHaveBeenCalled();
  });
});
