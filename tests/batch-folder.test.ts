// @vitest-environment happy-dom
import { assets } from "./fixtures";
import { printSignature } from "../src/artworkApproval";
import { strToU8, unzipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildBatchArchive, type BatchExportJob } from "../src/batchExport";
import { chooseBatchFolder, readBatchFolder } from "../src/batchFolder";
import { bytesPart } from "../src/filePickers";
import { readImportedFont } from "../src/fontImport";
import { importedFamilies } from "../src/fonts";
import { liveGeometry, setBleed, setOutputDpi } from "../src/layout";
import { packLabel, packMaster } from "../src/model/files";
import { guideLines } from "../src/model/convert";
import type { LabelFile, Master } from "../src/model/layers";
import { starterMaster } from "../src/model/starterLayers";
import type { PdfJob } from "../src/pdf/offThread";
import { setCmykPdf } from "../src/settings";

const io = vi.hoisted(() => ({ native: false, read: vi.fn(), info: vi.fn(), directory: vi.fn(), open: vi.fn(), jobs: [] as PdfJob[] }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => io.native }));
vi.mock("../src/files", () => ({ readNativeFile: io.read, nativeLinkInfo: io.info, readNativeDirectory: io.directory, openNativeDirectory: io.open }));
vi.mock("../src/fonts", () => ({ loadFonts: async () => assets.fonts, importedFamilies: () => new Map() }));
vi.mock("../src/pdf/offThread", () => ({ buildPdfOffThread: async (job: PdfJob) => {
  io.jobs.push(job);
  return new TextEncoder().encode(JSON.stringify({ plate: job.plate, items: job.items, assets: job.assets }));
} }));

function master(id = "folder-master"): Master {
  const result = starterMaster();
  result.id = id;
  result.layers = [{ id: "name", name: "Name", kind: "text", enabled: true, x: 40, y: 40, anchor: "left", size: 12, align: "left", lines: [{ text: "Folder beer", fill: "#000000", layer: "white" }], style: { fill: "#000000", layer: "white" } }];
  return result;
}
function label(masterId = "folder-master", values: LabelFile["values"] = {}, masterHint = "./template.master"): LabelFile {
  return { formatVersion: 3, masterId, values, enabledVariants: [], masterHint };
}
function file(path: string, bytes: Uint8Array): File {
  const result = new File([bytesPart(bytes)], path.split("/").pop()!);
  Object.defineProperty(result, "webkitRelativePath", { value: path });
  return result;
}
const signal = () => new AbortController().signal;
const leases: BatchExportJob[] = [];
function lease(document: { createJob: (options: { pair?: boolean }) => BatchExportJob }, pair = false) {
  const job = document.createJob({ pair });
  leases.push(job);
  return job;
}
let geometry = liveGeometry();
beforeEach(() => {
  io.native = false;
  io.jobs = [];
  for (const mock of [io.read, io.info, io.directory, io.open]) mock.mockReset();
  geometry = liveGeometry();
  setOutputDpi(72);
  setCmykPdf(false);
});
afterEach(() => {
  for (const job of leases.splice(0)) job.release();
  setOutputDpi(geometry.dpi);
  setBleed(geometry.bleedIn);
  setCmykPdf(false);
});

it("selects browser folder labels individually, keeps equal names separate and reports mixed failures", async () => {
  const template = packMaster(master(), {});
  const folder = await readBatchFolder([
    file("chosen/template.master", template),
    file("chosen/one/beer.label", packLabel(label("folder-master", { name: "FIRST" }, "../template.master"), {})),
    file("chosen/two/beer.label", packLabel(label("folder-master", { name: "SECOND" }, "../../outside.master"), {})),
    file("chosen/missing.label", packLabel(label("absent"), {})),
    file("chosen/broken.label", strToU8("not a label")),
  ], signal(), () => {});
  expect(folder.documents.map(entry => entry.title)).toEqual(["one/beer.label", "two/beer.label", "missing.label", "broken.label"]);
  const labels = [];
  for (const document of folder.documents) {
    try {
      const job = lease(document);
      labels.push({ id: document.id, title: document.title, job, warnings: await job.inspect() });
    } catch (cause) {
      labels.push({ id: document.id, title: document.title, warnings: [], error: String(cause) });
    }
  }
  const result = await buildBatchArchive(labels, signal(), () => {});
  expect(Object.keys(unzipSync(result.bytes!))).toHaveLength(2);
  expect(result.labels.filter(entry => entry.error)).toHaveLength(2);
  const text = io.jobs.flatMap(job => job.items.flatMap(item => item.kind === "text" ? [item.text] : []));
  expect(text.join(" ")).toContain("FIRST");
  expect(text.join(" ")).toContain("SECOND");
  expect(io.read).not.toHaveBeenCalled();
});

it("refuses duplicate master IDs, redirected relative links and duplicate input paths instead of choosing arbitrary files", async () => {
  const duplicate = await readBatchFolder([
    file("chosen/a.master", packMaster(master(), {})), file("chosen/b.master", packMaster(master(), {})),
    file("chosen/beer.label", packLabel(label(), {})),
  ], signal(), () => {});
  expect(() => lease(duplicate.documents[0])).toThrow("ambiguous");
  const redirected = await readBatchFolder([
    file("chosen/template.master", packMaster(master("other"), {})), file("chosen/actual.master", packMaster(master(), {})),
    file("chosen/beer.label", packLabel(label(), {})),
  ], signal(), () => {});
  expect(() => lease(redirected.documents[0])).toThrow("different master");
  const repeated = file("chosen/beer.label", packLabel(label(), {}));
  const paths = await readBatchFolder([file("chosen/template.master", packMaster(master(), {})), repeated, repeated], signal(), () => {});
  expect(() => lease(paths.documents[0])).toThrow("duplicate or unsafe");
});

it("captures output settings before async checks and leaves global geometry and font registries alone", async () => {
  const beforeFonts = importedFamilies();
  const folder = await readBatchFolder([
    file("chosen/template.master", packMaster(master(), {})), file("chosen/beer.label", packLabel(label(), {})),
  ], signal(), () => {});
  const job = lease(folder.documents[0], true);
  const captured = liveGeometry();
  await job.inspect();
  setOutputDpi(144);
  setBleed(0.2);
  setCmykPdf(true);
  const afterSettings = liveGeometry();
  for await (const _file of job.build(signal())) { /* consume both plates */ }
  expect(io.jobs.map(entry => entry.plate)).toEqual(["art", "mask"]);
  expect(io.jobs.every(entry => entry.assets.geometry.dpi === captured.dpi && entry.assets.geometry.bleedIn === captured.bleedIn && !entry.assets.cmyk)).toBe(true);
  expect(liveGeometry()).toEqual(afterSettings);
  expect(importedFamilies()).toEqual(beforeFonts);
});

it("uses the selected archives' imported font and embedded SVG bytes without registering either globally", async () => {
  const source = assets.fonts.regular;
  const bytes = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  const imported = await readImportedFont([{ name: "Poppins-Regular.ttf", bytes }]);
  const template = master();
  template.fontFamily = imported.id;
  template.layers.push({ id: "logo", name: "Logo", kind: "image", enabled: true, x: 80, y: 80, anchor: "left", w: 12, asset: "logo", style: { fill: "#000000", layer: "white" } });
  const svg = '<svg viewBox="0 0 2 2"><rect width="2" height="2"/></svg>';
  const folder = await readBatchFolder([
    file("chosen/template.master", packMaster(template, { fonts: { [imported.id]: imported.font } })),
    file("chosen/beer.label", packLabel(label(), { customImages: { logo: { name: "logo.svg", bytes: strToU8(svg) } } })),
  ], signal(), () => {});
  const job = lease(folder.documents[0]);
  await job.inspect();
  for await (const _file of job.build(signal())) { /* inspect the actual worker input */ }
  expect(io.jobs[0].assets.fonts.regular).toEqual(bytes);
  expect(io.jobs[0].assets.fontFamilies?.[imported.id]?.regular).toEqual(bytes);
  expect(io.jobs[0].assets.images?.logo).toEqual({ kind: "svg", svg });
  expect(importedFamilies().size).toBe(0);
});

it("reuses saved artwork approval checks for the actual folder content and captured output mode", async () => {
  const template = master();
  const settings = { ...liveGeometry(), cmykPdf: false };
  const signature = await printSignature({
    drawLayers: template.layers, family: "poppins", liveImages: {}, texture: null, mask: null,
    planAssets: () => ({ guides: guideLines(template) }),
  }, settings, false);
  const approved = { ...label(), approval: { ...signature, approvedAt: 1_800_000_000_000 } };
  const folder = await readBatchFolder([
    file("chosen/template.master", packMaster(template, {})),
    file("chosen/approved.label", packLabel(approved, {})),
    file("chosen/changed.label", packLabel({ ...approved, values: { name: "UNAPPROVED" } }, {})),
  ], signal(), () => {});
  const matchingJob = lease(folder.documents[0]);
  const changedJob = lease(folder.documents[1]);
  const pairJob = lease(folder.documents[0], true);
  const matching = await matchingJob.inspect();
  const changed = await changedJob.inspect();
  const pair = await pairJob.inspect();
  expect(await matchingJob.approved!()).toBe(true);
  expect(await changedJob.approved!()).toBe(false);
  expect(await pairJob.approved!()).toBe(false);
  const result = await buildBatchArchive([
    { id: 1, title: "matching", warnings: matching, job: matchingJob },
    { id: 2, title: "changed", warnings: changed, job: changedJob },
    { id: 3, title: "pair", warnings: pair, job: pairJob },
  ], signal(), () => {}, undefined, { approvedOnly: true });
  expect(result.labels.map(entry => entry.status)).toEqual(["completed", "skipped", "skipped"]);
  expect(Object.keys(unzipSync(result.bytes!))).toHaveLength(1);
  setCmykPdf(true);
  expect(await matchingJob.approved!()).toBe(false);
  expect(matching.join(" ")).not.toContain("not approved");
  expect(changed.join(" ")).toContain("not approved");
  expect(pair.join(" ")).toContain("not approved");
});

function nativeFolder() {
  io.native = true;
  const data = new Map([
    ["/chosen/template.master", packMaster(master(), {})],
    ["/chosen/beer.label", packLabel(label(), {})],
  ]);
  io.directory.mockResolvedValue([...data.keys()].map(path => ({ name: path.split("/").pop(), isFile: true, isDirectory: false, isSymlink: false })));
  io.info.mockImplementation(async (path: string) => {
    if (path === "/chosen") return { isDirectory: true, isFile: false, isSymlink: false, size: 0 };
    const bytes = data.get(path);
    if (!bytes) throw new Error("File missing");
    return { isDirectory: false, isFile: true, isSymlink: false, size: bytes.length };
  });
  io.read.mockImplementation(async (path: string) => {
    const bytes = data.get(path);
    if (!bytes) throw new Error("File missing");
    return bytes;
  });
  return data;
}

it.each(["label", "master", "missing", "symlink"])("refuses a %s changed after review without reading any path outside the chosen native root", async kind => {
  const data = nativeFolder();
  const folder = await readBatchFolder("/chosen", signal(), () => {});
  const job = lease(folder.documents[0]);
  await job.inspect();
  if (kind === "label") data.set("/chosen/beer.label", packLabel(label("folder-master", { name: "CHANGED" }), {}));
  if (kind === "master") data.set("/chosen/template.master", packMaster({ ...master(), name: "Changed" }, {}));
  if (kind === "missing") data.delete("/chosen/beer.label");
  if (kind === "symlink") io.info.mockResolvedValue({ isDirectory: true, isFile: false, isSymlink: true, size: 0 });
  const result = await buildBatchArchive([{ id: 1, title: "beer", warnings: [], job }], signal(), () => {});
  expect(result.bytes).toBeNull();
  expect(result.labels[0].error).toMatch(/changed after review|missing|symbolic links/);
  expect(io.jobs).toEqual([]);
  expect(io.read.mock.calls.every(([path]) => String(path).startsWith("/chosen/"))).toBe(true);
});

it("preserves picker cancellation, uses the browser fallback, and cancels inventory before the next archive read", async () => {
  expect(await chooseBatchFolder()).toBeUndefined();
  io.native = true;
  io.open.mockResolvedValue(null);
  expect(await chooseBatchFolder()).toBeNull();
  const controller = new AbortController();
  nativeFolder();
  await expect(readBatchFolder("/chosen", controller.signal, () => controller.abort())).rejects.toThrow();
  expect(io.read).toHaveBeenCalledTimes(1);
});
