// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import { useExport } from "../src/useExport";
import { notify } from "../src/notify";
import type { PsdJob } from "../src/psd/offThread";
import type { PdfJob } from "../src/pdf/offThread";
import type { BuildReply } from "../src/offThread";
import type { Layer } from "../src/model/layers";
import { PAGE_ART_ID } from "../src/model/layers";
import * as L from "../src/layout";

vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), labelFontCss: () => "sans-serif", loadLabelFaces: async () => {},
  loadFonts: async () => ({ regular: new Uint8Array([1]), semibold: new Uint8Array([2]), bold: new Uint8Array([3]) }),
}));
vi.mock("../src/pdf/build", () => {
  const workerOnly = () => { throw new Error("The footprint proxy must build in a worker"); };
  return {
    pdfMeasureFace: async () => () => 1,
    buildArtPdf: workerOnly, buildMaskPdf: workerOnly, buildPrintPdf: workerOnly, buildAiFile: workerOnly,
  };
});
vi.mock("../src/files", () => ({ saveThrough: async (_bytes: Uint8Array, options: { name: string }) => ({ name: options.name }), nativeExists: async () => false }));
vi.mock("../src/notify", () => ({ notify: { dismiss: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

const artwork = new Uint8Array([1]);
const layers: Layer[] = [
  { kind: "image", role: "background", id: "background", name: "Art", enabled: true, asset: PAGE_ART_ID.background, x: 0, y: 0, w: 100, anchor: "left", style: { fill: "#FFFFFF", layer: "white" } },
  { kind: "image", role: "mask", id: "mask", name: "Mask", enabled: true, asset: PAGE_ART_ID.mask, x: 0, y: 0, w: 100, anchor: "left", style: { fill: "#FFFFFF", layer: "white" } },
];
let api: {
  exportPsd: (request?: object, kind?: "print" | "pair") => Promise<void>;
  buildFull: (request?: object, kind?: "print" | "pair") => Promise<void>;
}[];
let labelArtwork: Uint8Array[];
function Probe({ index }: { index: number }) {
  api[index] = useExport({
    drawLayers: layers, family: "poppins", liveImages: {},
    planAssets: () => ({ custom: { [PAGE_ART_ID.background]: { aspect: 2 }, [PAGE_ART_ID.mask]: { aspect: 2 } } }),
    pageArt: () => ({ texture: { kind: "png", bytes: labelArtwork[index] }, maskPng: artwork }),
    title: "Memory proxy", exportBase: "Proxy", exportAgain: () => {},
  });
  return null;
}
let root: Root;
let canvases: Set<HTMLCanvasElement>;
let activeWorkers: number;
let peakWorkers: number;
let jobs: { job: PsdJob | PdfJob; transfers: Transferable[] }[];
let closes: Mock[];
let failReadback: boolean;
let failWorker: boolean;

beforeEach(async () => {
  vi.mocked(notify.error).mockClear();
  api = []; canvases = new Set(); activeWorkers = peakWorkers = 0; jobs = []; closes = [];
  failReadback = failWorker = false;
  labelArtwork = [artwork, artwork];
  L.setOutputDpi(36);
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((name: string) => {
    const element = create(name);
    if (name === "canvas") canvases.add(element as HTMLCanvasElement);
    return element;
  }) as typeof document.createElement);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this, setTransform() {}, resetTransform() {}, clearRect() {}, fillRect() {}, drawImage() {},
      translate() {}, save() {}, restore() {},
      getImageData: (_x: number, _y: number, width: number, height: number) => {
        if (failReadback) { failReadback = false; throw new Error("Readback failed"); }
        return { data: new Uint8ClampedArray(width * height * 4).fill(255), width, height };
      },
    } as never;
  });
  vi.stubGlobal("createImageBitmap", async () => {
    const close = vi.fn(); closes.push(close);
    return { width: 20, height: 10, close };
  });
  vi.stubGlobal("Worker", class {
    onmessage: ((event: { data: BuildReply }) => void) | null = null;
    onerror = null;
    constructor() {
      peakWorkers = Math.max(peakWorkers, ++activeWorkers);
      queueMicrotask(() => this.onmessage?.({ data: { ready: true } }));
    }
    postMessage(job: PsdJob | PdfJob, transfers: Transferable[]) {
      jobs.push({ job, transfers });
      const failed = failWorker;
      failWorker = false;
      queueMicrotask(() => this.onmessage?.({ data: failed ? { error: "Worker failed" } : { bytes: new Uint8Array([1]) } }));
    }
    terminate() { activeWorkers--; }
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render([createElement(Probe, { key: 0, index: 0 }), createElement(Probe, { key: 1, index: 1 })]));
});
afterEach(async () => {
  await act(async () => root.unmount());
  L.setOutputDpi(L.DESIGN_DPI);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it("releases scratch backing stores after repeated PSD exports across open labels", async () => {
  await act(async () => {
    await Promise.all([api[0].exportPsd({}, "pair"), api[1].exportPsd({}, "pair")]);
    await api[0].exportPsd();
  });
  expect(notify.error).not.toHaveBeenCalled();
  const retainedPixels = [...canvases].reduce((sum, canvas) => sum + canvas.width * canvas.height, 0);
  console.info("Export footprint proxy", JSON.stringify({ dpi: 36, exports: 3, retainedPixels, peakWorkers, decoded: closes.length }));
  expect(closes.every((close) => close.mock.calls.length === 1)).toBe(true);
  expect(activeWorkers).toBe(0);
  expect(retainedPixels).toBe(0);
  expect(peakWorkers).toBe(1);
});

it("snapshots a queued label's artwork before edits or tab switches can replace its source", async () => {
  const old = labelArtwork[1];
  await act(async () => {
    const first = api[0].buildFull();
    const second = api[1].buildFull();
    labelArtwork[1] = new Uint8Array([9]);
    await Promise.all([first, second]);
  });
  expect(notify.error).not.toHaveBeenCalled();
  const second = jobs[1].job as PdfJob;
  expect(second.assets.images![PAGE_ART_ID.background]).toHaveProperty("bytes", old);
  expect(peakWorkers).toBe(1);
});

it.each(["readback", "worker"] as const)("releases resources after a failed %s and allows the next queued label to export", async (stage) => {
  failReadback = stage === "readback";
  failWorker = stage === "worker";
  await act(async () => { await Promise.all([api[0].exportPsd(), api[1].exportPsd()]); });
  expect(notify.error).toHaveBeenCalledOnce();
  expect(activeWorkers).toBe(0);
  expect(closes.every((close) => close.mock.calls.length === 1)).toBe(true);
  expect([...canvases].every((canvas) => canvas.width * canvas.height === 0)).toBe(true);
  expect(jobs.at(-1)!.job).toHaveProperty("opts.whiteInk");
});

it("moves each pair composite once and transfers shared raster pixels only to the final PSD job", async () => {
  await act(async () => { await api[0].exportPsd({}, "pair"); });
  expect(notify.error).not.toHaveBeenCalled();
  const [art, mask] = jobs as { job: PsdJob; transfers: Transferable[] }[];
  expect(art.transfers).toContain(art.job.opts.composite!.data.buffer);
  expect(art.transfers).not.toContain(art.job.assets.images![PAGE_ART_ID.background]!.data.buffer);
  expect(mask.transfers).toContain(mask.job.opts.composite!.data.buffer);
  for (const image of Object.values(mask.job.assets.images!)) expect(mask.transfers).toContain(image!.data.buffer);
});
