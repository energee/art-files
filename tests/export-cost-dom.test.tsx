// @vitest-environment happy-dom
// export-cost-dom.test.tsx — what one export costs: font families in use
// (#736), and for a print PSD the image decodes and the pixels its job copies
// rather than transfers (#723), and how much of a PDF build stays on the main
// thread (#713). The real builders run; only the dialog, the font loader and
// the canvas are faked.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import * as L from "../src/layout";
import { PAGE_ART_ID, type Layer } from "../src/model/layers";
import { notify } from "../src/notify";

const cost = vi.hoisted(() => ({
  fontsLoaded: [] as string[],
  saved: [] as { name: string; bytes: Uint8Array }[],
  psdJobs: [] as { job: import("../src/psd/offThread").PsdJob; transfer?: ArrayBuffer[] }[],
}));
vi.mock("../src/files", () => ({
  saveThrough: async (bytes: Uint8Array, { name }: { name: string }) => {
    const file = { name, bytes };
    cost.saved.push(file);
    return file;
  },
  nativeExists: async () => false,
}));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  labelFontCss: () => "sans-serif",
  loadLabelFaces: async () => {},
  loadFonts: async (id: string) => {
    cost.fontsLoaded.push(id);
    return (await import("./fixtures")).assets.fonts;
  },
}));

vi.mock("../src/canvas/draw", () => ({ drawPlate: () => {}, releasePreviewLayers: () => {} }));
vi.mock("../src/psd/offThread", async (real) => {
  const actual = await real<typeof import("../src/psd/offThread")>();
  return {
    ...actual,
    buildPsdOffThread: (...args: Parameters<typeof actual.buildPsdOffThread>) => {
      cost.psdJobs.push({ job: args[0], transfer: args[1] });
      return actual.buildPsdOffThread(...args);
    },
  };
});

const { useExport } = await import("../src/useExport");
const { laurelCustom, lolevLayers, onePxPng } = await import("./fixtures");

let pageArt: ReturnType<Parameters<typeof useExport>[0]["pageArt"]> = {};
let api: ReturnType<typeof useExport>;
function Probe({ layers }: { layers: Layer[] }) {
  api = useExport({
    drawLayers: layers, family: "poppins", liveImages: {},
    planAssets: () => ({ custom: {
      ...laurelCustom, [PAGE_ART_ID.background]: { aspect: 1.5 }, [PAGE_ART_ID.mask]: { aspect: 1.5 },
    } }),
    pageArt: () => pageArt,
    title: "T", exportBase: "Lupula", exportAgain: () => {},
  });
  return null;
}

let root: ReturnType<typeof createRoot>;
const mount = (layers: Layer[]) => act(async () => { root.render(createElement(Probe, { layers })); });
beforeEach(() => {
  cost.fontsLoaded = [];
  cost.psdJobs = [];
  cost.saved = [];
  pageArt = {};
  L.setOutputDpi(36); // a small document: these tests count, they don't look
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  L.setOutputDpi(L.DESIGN_DPI);
});

/** Each decode of an image: a 20x10 bitmap, whatever the bytes hold. */
function stubDecodes() {
  const decodes = vi.fn(async () => ({ width: 20, height: 10, close() {} }));
  vi.stubGlobal("createImageBitmap", decodes);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this, resetTransform() {}, clearRect() {}, drawImage() {},
      getImageData: (_x: number, _y: number, width: number, height: number) =>
        ({ data: new Uint8ClampedArray(width * height * 4).fill(255), width, height }),
    } as never;
  });
  return decodes;
}

async function exported(run: () => Promise<void>) {
  const failed = vi.spyOn(notify, "error");
  await act(async () => { await run(); });
  expect(failed.mock.calls).toEqual([]);
}

it("loads only the label's family and embeds it on both saved plates (#736)", async () => {
  await mount(lolevLayers());
  await exported(() => api.buildFull({}, "pair"));
  expect(new Set(cost.fontsLoaded)).toEqual(new Set(["poppins"]));
  expect(cost.saved.map(file => file.name)).toEqual(["Lupula.pdf", "Lupula-mask.pdf"]);
  for (const { bytes } of cost.saved) {
    const doc = await PDFDocument.load(bytes);
    const names = doc.context.enumerateIndirectObjects().flatMap(([, object]) =>
      object instanceof PDFDict && object.get(PDFName.of("Type")) === PDFName.of("Font")
        ? [String(object.get(PDFName.of("BaseFont")))] : []);
    expect(names).toContainEqual(expect.stringContaining("Poppins-Regular"));
    expect(names.every(name => name.includes("Poppins"))).toBe(true);
  }
}, 30_000);

it("still measures a family only one layer picks (#736)", async () => {
  const layers = lolevLayers();
  const text = layers.find((l) => l.kind === "text")!;
  await mount(layers.map((l) => l === text ? { ...l, fontFamily: "barlow-condensed" } as Layer : l));
  await exported(() => api.buildFull({}, "pair"));
  expect(new Set(cost.fontsLoaded)).toEqual(new Set(["poppins", "barlow-condensed"]));
}, 30_000);

it("decodes each image once for a print PSD, at its natural size (#723, #88)", async () => {
  const decodes = stubDecodes();
  pageArt = { texture: { bytes: onePxPng, kind: "png" }, maskPng: onePxPng };
  await mount(lolevLayers());
  await exported(() => api.exportPsd());
  expect(decodes).toHaveBeenCalledTimes(2); // the texture and the mask
  const { images } = cost.psdJobs[0].job.assets;
  expect([images![PAGE_ART_ID.background]!.width, images![PAGE_ART_ID.mask]!.height]).toEqual([20, 10]);
}, 30_000);

it("transfers a print PSD's pixels and plates, and never the cached fonts (#723)", async () => {
  stubDecodes();
  pageArt = { texture: { bytes: onePxPng, kind: "png" }, maskPng: onePxPng };
  await mount(lolevLayers());
  await exported(() => api.exportPsd());
  const [{ job, transfer }] = cost.psdJobs;
  const pixels = [
    job.assets.images![PAGE_ART_ID.background]!, job.assets.images![PAGE_ART_ID.mask]!,
    job.opts.composite!, job.opts.whiteInk!,
  ];
  expect(new Set(transfer)).toEqual(new Set(pixels.map(({ data }) => data.buffer)));
  for (const font of Object.values(job.assets.fonts)) expect(transfer).not.toContain(font.buffer);
}, 30_000);

it("copies shared pixels only for the first PSD, then transfers them with each job's own composite", async () => {
  stubDecodes();
  pageArt = { texture: { bytes: onePxPng, kind: "png" } };
  await mount(lolevLayers());
  await exported(() => api.exportPsd({}, "pair"));
  const [art, mask] = cost.psdJobs;
  expect(art.transfer).toEqual([art.job.opts.composite!.data.buffer]);
  expect(new Set(mask.transfer)).toEqual(new Set([
    mask.job.assets.images![PAGE_ART_ID.background]!.data.buffer, mask.job.opts.composite!.data.buffer,
  ]));
}, 30_000);

/** A Worker that loads, takes its job and answers with a stand-in file. */
function stubWorkers() {
  const spawned: FakeWorker[] = [];
  class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror = null;
    /** The transfer list its job was posted with. */
    transfer: Transferable[] = [];
    constructor() {
      spawned.push(this);
      queueMicrotask(() => this.onmessage?.({ data: { ready: true } }));
    }
    postMessage(_job: unknown, transfer: Transferable[]) {
      this.transfer = transfer;
      queueMicrotask(() => this.onmessage?.({ data: { bytes: new Uint8Array([1]) } }));
    }
    terminate() {}
  }
  vi.stubGlobal("Worker", FakeWorker);
  return spawned;
}

it.each([
  ["print PDF", () => api.buildFull(), 1],
  ["Illustrator file", () => api.exportAi(), 1],
  ["PDF pair", () => api.buildFull({}, "pair"), 2],
  ["art plate", () => api.exportPdfPlate("art"), 1],
  ["mask plate", () => api.exportPdfPlate("mask"), 1],
] as const)("a %s builds in workers, never on the main thread (#713)", async (_name, run, workers) => {
  const spawned = stubWorkers();
  const saves = vi.spyOn(PDFDocument.prototype, "save");
  await mount(lolevLayers());
  await exported(run);
  expect(spawned).toHaveLength(workers);
  expect(saves).not.toHaveBeenCalled();
}, 30_000);

it("transfers a print PDF's mask pixels, and copies for the pair: two jobs read it (#780)", async () => {
  stubDecodes();
  pageArt = { texture: { bytes: onePxPng, kind: "png" }, maskPng: onePxPng };
  await mount(lolevLayers());
  const print = stubWorkers();
  await exported(() => api.buildFull());
  expect(print.map((worker) => worker.transfer.length)).toEqual([1]);
  expect(print[0].transfer[0]).toBeInstanceOf(ArrayBuffer);
  const pair = stubWorkers();
  await exported(() => api.buildFull({}, "pair"));
  expect(pair.map((worker) => worker.transfer)).toEqual([[], []]);
}, 30_000);
