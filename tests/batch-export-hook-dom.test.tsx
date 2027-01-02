// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BatchExportJob } from "../src/batchExport";
import { liveGeometry, setBleed, setOutputDpi, type Geometry } from "../src/layout";
import type { Layer, TextLayer } from "../src/model/layers";
import type { PdfJob } from "../src/pdf/offThread";
import { setCmykPdf } from "../src/settings";
import { useExport } from "../src/useExport";

const io = vi.hoisted(() => ({ jobs: [] as PdfJob[], saves: [] as { name: string; target?: unknown }[] }));
vi.mock("../src/pdf/offThread", () => ({ buildPdfOffThread: async (job: PdfJob) => {
  io.jobs.push(job);
  return new TextEncoder().encode(job.plate);
} }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), loadFonts: async () => (await import("./fixtures")).assets.fonts,
}));
vi.mock("../src/files", () => ({
  nativeExists: async () => false,
  saveThrough: async (bytes: Uint8Array, options: { name: string; target?: unknown }) => {
    io.saves.push(options);
    return { name: options.name, bytes, target: { path: "/single/remembered.pdf" } };
  },
}));
vi.mock("../src/notify", () => ({ notify: { dismiss: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("../src/reveal", () => ({ revealAction: () => undefined }));

const style = { fill: "#000000", layer: "white" } as const;
function text(value: string): TextLayer {
  return { id: "copy", name: "Copy", enabled: true, x: 40, y: 40, anchor: "left", kind: "text", size: 8, align: "left", lines: [{ text: value, ...style }], style };
}
let root: Root;
let api: ReturnType<typeof useExport>;
let geometry: Geometry;
const leases: BatchExportJob[] = [];
const approval = vi.fn(async (_pair?: boolean): Promise<string | null> => "Approval is outdated");
const inspect = vi.fn(async () => true);
function Probe({ layers = [text("Unsaved draft")], errors = [], warning = approval }: {
  layers?: Layer[]; errors?: string[]; warning?: (pair?: boolean) => Promise<string | null>;
}) {
  api = useExport({
    drawLayers: layers, family: "poppins", liveImages: {}, planAssets: () => ({}), pageArt: () => ({}),
    title: "Current draft", exportBase: "Draft", exportAgain: () => {}, getValidationErrors: () => errors,
    getApprovalWarning: warning, inspect,
  });
  return null;
}
function lease(options: Parameters<typeof api.createBatchJob>[0] = {}) {
  const job = api.createBatchJob(options);
  leases.push(job);
  return job;
}
async function build(job: BatchExportJob) {
  const result = [];
  for await (const file of job.build(new AbortController().signal)) result.push(file);
  return result;
}
beforeEach(async () => {
  geometry = liveGeometry();
  io.jobs = [];
  io.saves = [];
  approval.mockReset();
  approval.mockResolvedValue("Approval is outdated");
  inspect.mockClear();
  setCmykPdf(false);
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
});
afterEach(async () => {
  await act(async () => { for (const job of leases.splice(0)) job.release(); root.unmount(); });
  setBleed(geometry.bleedIn);
  setOutputDpi(geometry.dpi);
  setCmykPdf(false);
});

it("builds a hidden editor's current unsaved state with settings captured before later changes", async () => {
  setBleed(0.1);
  setOutputDpi(300);
  setCmykPdf(true);
  let job!: BatchExportJob;
  await act(async () => { job = lease(); });
  await act(async () => root.render(createElement(Probe, { layers: [text("Later edit")] })));
  setBleed(0.2);
  setOutputDpi(1200);
  setCmykPdf(false);
  await act(async () => { await job.inspect(); await build(job); });
  expect(io.jobs).toHaveLength(1);
  expect(io.jobs[0].plate).toBe("print");
  expect(io.jobs[0].assets).toMatchObject({ title: "Current draft", geometry: { bleedIn: 0.1, dpi: 300 }, cmyk: true });
  expect(approval).toHaveBeenCalledWith(false, { bleedIn: 0.1, dpi: 300, cmykPdf: true, printerProfile: undefined });
  expect(io.jobs[0].items.filter(item => item.kind === "text").map(item => item.text)).toEqual(["Unsaved draft"]);
  expect(io.saves).toEqual([]);
  expect(inspect).not.toHaveBeenCalled();
});

it("produces the requested pair and checks approval for that exact output mode", async () => {
  let job!: BatchExportJob;
  let warnings!: string[];
  let files!: Awaited<ReturnType<typeof build>>;
  await act(async () => {
    job = lease({ pair: true });
    warnings = await job.inspect();
    files = await build(job);
  });
  expect(warnings).toContain("Approval is outdated");
  expect(approval).toHaveBeenCalledWith(true, expect.objectContaining({ bleedIn: geometry.bleedIn, dpi: geometry.dpi, cmykPdf: false }));
  expect(files.map(file => file.suffix)).toEqual([".pdf", "-mask.pdf"]);
  expect(io.jobs.map(job => job.plate)).toEqual(["art", "mask"]);
});

it("requires exact approval and rejects output settings changed since review", async () => {
  approval.mockResolvedValue(null);
  let job!: BatchExportJob;
  await act(async () => { job = lease(); await job.inspect(); });
  expect(await job.approved!()).toBe(true);
  setCmykPdf(true);
  expect(await job.approved!()).toBe(false);
  setCmykPdf(false);
  setBleed(geometry.bleedIn + 0.01);
  expect(await job.approved!()).toBe(false);
  setBleed(geometry.bleedIn);
  approval.mockResolvedValue("Content changed");
  expect(await job.approved!()).toBe(false);
});

it("rechecks the current editor's approval as well as the leased artwork", async () => {
  approval.mockResolvedValue(null);
  let job!: BatchExportJob;
  await act(async () => { job = lease(); });
  await act(async () => root.render(createElement(Probe, { warning: async () => "New content is not approved" })));
  expect(await job.approved!()).toBe(false);
  await act(async () => root.render(createElement(Probe, { warning: async () => null })));
  expect(await job.approved!()).toBe(true);
});

it("does not rebuild a pair's retained art when only the mask needs retry", async () => {
  let job!: BatchExportJob;
  await act(async () => { job = lease({ pair: true }); await job.inspect(); });
  const files: string[] = [];
  await act(async () => {
    for await (const file of job.build(new AbortController().signal, new Set([".pdf"]))) files.push(file.suffix);
  });
  expect(files).toEqual(["-mask.pdf"]);
  expect(io.jobs.map(job => job.plate)).toEqual(["mask"]);
});

it("blocks invalid labels and missing artwork even when reapproving", async () => {
  await act(async () => root.render(createElement(Probe, { errors: ["Copy: required"] })));
  expect(() => api.createBatchJob()).toThrow("Copy: required");
  expect(api.exporting).toBeNull();
  const image: Layer = { id: "image", name: "Missing image", kind: "image", asset: "absent", w: 72, enabled: true, x: 40, y: 40, anchor: "left", style };
  await act(async () => root.render(createElement(Probe, { layers: [image] })));
  await act(async () => {
    await expect(lease({ approving: true }).inspect()).rejects.toThrow("Missing artwork. Attach the image or turn this layer off.");
  });
  expect(io.jobs).toEqual([]);
  expect(io.saves).toEqual([]);
  expect(approval).not.toHaveBeenCalled();
});

it("does not let export consent bypass a missing artwork blocker", async () => {
  const image: Layer = { id: "image", name: "Missing image", kind: "image", asset: "absent", w: 72, enabled: true, x: 40, y: 40, anchor: "left", style };
  await act(async () => root.render(createElement(Probe, { layers: [image] })));
  await act(async () => api.buildFull());
  expect(io.jobs).toEqual([]);
  expect(io.saves).toEqual([]);
  expect(api.exporting).toBeNull();
});

it("omits outdated approval warnings while checking a replacement approval", async () => {
  await act(async () => {
    expect(await lease({ approving: true }).inspect()).toEqual([]);
  });
  expect(approval).not.toHaveBeenCalled();
});

it("preserves remembered single-export destinations and releases cancelled batch leases", async () => {
  await act(async () => api.buildFull({ labelPath: "/single/source.label" }));
  let job!: BatchExportJob;
  await act(async () => { job = lease(); });
  expect(() => api.createBatchJob()).toThrow("already exporting");
  const controller = new AbortController();
  controller.abort();
  await expect(job.build(controller.signal).next()).rejects.toMatchObject({ name: "AbortError" });
  await act(async () => { job.release(); job.release(); });
  await act(async () => api.buildFull({ labelPath: "/single/source.label" }));
  expect(io.saves.map(save => save.target)).toEqual([undefined, { path: "/single/remembered.pdf" }]);
});

it("includes approval-only warnings in the normal export review, with actual pair mode", async () => {
  await act(async () => api.buildFull({}, "pair"));
  expect(approval).toHaveBeenCalledWith(true, expect.objectContaining({ bleedIn: geometry.bleedIn, dpi: geometry.dpi, cmykPdf: false }));
  expect(inspect).toHaveBeenCalledWith(expect.objectContaining({ issues: [], standalone: false, approvalWarning: "Approval is outdated" }));
});
