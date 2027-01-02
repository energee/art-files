// @vitest-environment happy-dom
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bytesPart } from "../src/filePickers";
import { importedFamilies } from "../src/fonts";
import { liveGeometry } from "../src/layout";
import { checkMasterFolder, inspectProposedLabel, type FolderProposal } from "../src/masterFolderCheck";
import { readUsageFile, scanUsageFolder } from "../src/masterUsageFiles";
import { packLabel, packMaster, type MasterAssets } from "../src/model/files";
import type { LabelFile, Layer, TextLayer } from "../src/model/layers";
import { starterMaster } from "../src/model/starterLayers";

const io = vi.hoisted(() => ({ native: false, readDir: vi.fn(), lstat: vi.fn(), readFile: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => io.native }));
vi.mock("@tauri-apps/plugin-fs", () => ({ readDir: io.readDir, lstat: io.lstat, readFile: io.readFile }));
const style = { fill: "#000000", layer: "white" } as const;
const copy: TextLayer = { id: "copy", kind: "text", name: "Copy", enabled: true, x: 40, y: 40, anchor: "left", size: 10, align: "left", style, lines: [{ text: "Proof", ...style }] };
function proposal(layers: Layer[] = [copy]): FolderProposal {
  const before = { ...starterMaster(), physical: { ...starterMaster().physical, bleedIn: 0.125 }, layers, variants: [] };
  return { before, master: structuredClone(before), beforeAssets: {}, assets: {} };
}
const label = (extra: Partial<LabelFile> = {}): LabelFile => ({ formatVersion: 3, masterId: "starter", values: {}, enabledVariants: [], ...extra });
function selected(path: string, content = packLabel(label(), {})): File {
  const file = new File([bytesPart(content)], path.split("/").pop()!);
  Object.defineProperty(file, "webkitRelativePath", { value: `chosen/${path}` });
  return file;
}
const signal = () => new AbortController().signal;
const svg = (fill: string) => ({ name: "art.svg", bytes: new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="${fill}" d="M0 0H100V100H0Z"/></svg>`) });

beforeEach(() => {
  io.native = false;
  io.readDir.mockReset(); io.lstat.mockReset(); io.readFile.mockReset();
  vi.stubGlobal("fetch", async (url: string) => {
    const bytes = await readFile(`${process.cwd()}/src/assets/fonts/${url.split("/").pop()}`);
    return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("folder-wide proposed master validation", () => {
  it("checks actual label archives against the proposal, honoring private overrides and variants instead of the master on disk", async () => {
    const value = proposal();
    value.master.layers = [{ ...copy, size: 5 }];
    value.before.variants = value.master.variants = [{ id: "private", name: "Private", layers: { copy: { size: 10 } } }];
    const disk = { ...value.before, layers: [] };
    const files = [selected("disk.master", packMaster(disk, {})), selected("affected.label"),
      selected("private.label", packLabel(label({ overrides: { copy: { size: 10 } } }), {})),
      selected("variant.label", packLabel(label({ enabledVariants: ["private"] }), {})),
      selected("other.label", packLabel(label({ masterId: "different" }), {}))];
    const saved = files.map(file => file.size);
    const fonts = importedFamilies();
    const geometry = liveGeometry();
    const original = structuredClone(value);
    const progress: string[] = [];
    const result = await checkMasterFolder(files, value, signal(), update => progress.push(update.phase));
    expect(result.labels.flatMap(row => row.unchecked ? row.issues : [])).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.unrelated).toBe(1);
    expect(result.labels.map(row => [row.path, row.affected, row.unchecked])).toEqual([
      ["affected.label", true, false], ["private.label", false, false], ["variant.label", false, false],
    ]);
    expect(result.labels[0].issues).toContainEqual({ severity: "advisory", message: expect.stringContaining("5.00 pt") });
    expect(result.labels[1].issues).toEqual([]);
    expect(progress).toContain("inventory"); expect(progress).toContain("validation");
    expect(value).toEqual(original);
    expect(files.map(file => file.size)).toEqual(saved);
    expect(importedFamilies()).toBe(fonts);
    expect(liveGeometry()).toEqual(geometry);
    expect(await result.labels[0].compare!()).toEqual(new Uint8Array(await files[1].arrayBuffer()));
  });

  it("checks proposed artwork and respects private artwork ownership", async () => {
    const image: Layer = { ...copy, id: "image", name: "Artwork", kind: "image", asset: "source", w: 72 };
    const value = proposal([image]);
    value.beforeAssets = { customImages: { source: svg("red") } };
    value.assets = { customImages: { source: svg("blue") } };
    const privateAssets: MasterAssets = { customImages: { source: svg("green") } };
    const result = await checkMasterFolder([selected("inherits.label"), selected("owns.label", packLabel(label(), privateAssets))], value, signal(), () => {});
    expect(result.labels.map(row => row.affected)).toEqual([true, false]);
    expect(result.labels.flatMap(row => row.issues)).toEqual([]);
    expect(result.labels.every(row => !row.unchecked)).toBe(true);
    value.assets = {};
    const missing = await inspectProposedLabel(label(), {}, value, signal());
    expect(missing.issues).toContainEqual({ severity: "error", message: expect.stringContaining("Missing artwork") });
  });

  it("reports broken bindings and missing fonts as errors and incomplete checks, never a clean pass", async () => {
    const broken = await inspectProposedLabel(label({ overrides: { copy: { y: { below: "gone", gap: 2 } } } }), {}, proposal(), signal());
    expect(broken.unchecked).toBe(true);
    expect(broken.issues).toContainEqual({ severity: "error", message: expect.stringContaining("gone") });
    const value = proposal();
    value.master.fontFamily = "imported:1234567890abcdef";
    const missing = await inspectProposedLabel(label(), {}, value, signal());
    expect(missing.unchecked).toBe(true);
    expect(missing.issues.some(issue => issue.severity === "error" && issue.message.includes("Font"))).toBe(true);
  });

  it("includes typography overflow advisories from the real output fonts", async () => {
    const value = proposal([{ ...copy, width: 4, lines: [{ text: "WWWWWWWW", ...style }] }]);
    const result = await inspectProposedLabel(label(), {}, value, signal());
    expect(result.unchecked).toBe(false);
    expect(result.issues).toContainEqual({ severity: "advisory", message: expect.stringMatching(/wrap|width|fit/i) });
  });

  it("caps reread allocations across files before allocating the next archive", async () => {
    const one = selected("one.label");
    const two = selected("two.label");
    const scan = await scanUsageFolder([one, two], signal(), () => {});
    const budget = { remaining: one.size };
    await readUsageFile(scan, "one.label", signal(), budget);
    const read = vi.spyOn(two, "arrayBuffer");
    await expect(readUsageFile(scan, "two.label", signal(), budget)).rejects.toThrow("scan limit");
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps malformed files and unsafe or capped folder scope explicitly unchecked", async () => {
    const bad = selected("bad.label", new TextEncoder().encode("not a label"));
    const oversized = selected("large.label");
    Object.defineProperty(oversized, "size", { value: 257 * 1024 * 1024 });
    const read = vi.spyOn(oversized, "arrayBuffer");
    const result = await checkMasterFolder([bad, oversized, selected("../outside.label")], proposal(), signal(), () => {});
    expect(result.complete).toBe(false);
    expect(result.labels.map(row => row.unchecked)).toEqual([true, true]);
    expect(result.scan.issues[0].detail).toContain("safe relative");
    expect(read).not.toHaveBeenCalled();
  });

  it("cancels between folder validation files without returning partial success", async () => {
    const controller = new AbortController();
    await expect(checkMasterFolder([selected("one.label"), selected("two.label")], proposal(), controller.signal, update => {
      if (update.phase === "validation" && update.count === 1) controller.abort();
    })).rejects.toThrow();
  });

  it("rechecks native ancestors and bytes before validation or comparison, without following saved external hints", async () => {
    io.native = true;
    const original = packLabel(label({ masterHint: "../../outside.master" }), {});
    io.readDir.mockResolvedValue([{ name: "one.label", isFile: true, isDirectory: false, isSymlink: false }]);
    io.lstat.mockImplementation(async (path: string) => ({ isFile: path.endsWith(".label"), isDirectory: !path.endsWith(".label"), isSymlink: false, size: original.length }));
    io.readFile.mockResolvedValue(original);
    const result = await checkMasterFolder("/chosen", proposal(), signal(), () => {});
    expect(result.labels.flatMap(row => row.unchecked ? row.issues : [])).toEqual([]);
    expect(result.complete).toBe(true);
    expect(io.readFile.mock.calls.every(([path]) => path === "/chosen/one.label")).toBe(true);
    io.readFile.mockResolvedValue(packLabel(label({ values: { copy: "Changed" } }), {}));
    await expect(result.labels[0].compare!()).rejects.toThrow("changed");
    const scan = await scanUsageFolder("/chosen", signal(), () => {});
    io.lstat.mockResolvedValue({ isDirectory: true, isFile: false, isSymlink: true });
    io.readFile.mockClear();
    await expect(readUsageFile(scan, "one.label", signal())).rejects.toThrow("symbolic links");
    expect(io.readFile).not.toHaveBeenCalled();
  });
});
