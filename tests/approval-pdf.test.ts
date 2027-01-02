// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderProofComparison } from "../src/approvalPdf";
import { PDFDocument, rgb } from "pdf-lib";
import { separateProof, type SeparationSource } from "../src/proofSeparations";
import type { ProcessInk } from "../src/artworkComparison";
import { OPS } from "pdfjs-dist";
import type * as PdfJs from "pdfjs-dist";
import type { RenderParameters } from "pdfjs-dist/types/src/display/api";

const { getDocument, destroyWorker, terminatePort } = vi.hoisted(() => ({ getDocument: vi.fn(), destroyWorker: vi.fn(), terminatePort: vi.fn() }));
vi.mock("pdfjs-dist", async importOriginal => {
  const { OPS } = await importOriginal<typeof PdfJs>();
  return { OPS, getDocument, PDFWorker: { create: () => ({ destroy: destroyWorker }) } };
});
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?worker", () => ({ default: class { terminate = terminatePort; } }));

// happy-dom has no browser workers. Keep the actual separation logic and
// original PDF bytes; only transport the reply in this process.
vi.mock("../src/proofSeparation.worker?worker", () => ({
  default: class {
    onmessage!: (message: { data: SeparationSource }) => void;
    onerror!: (error: Error) => void;
    terminate = vi.fn();
    postMessage({ bytes, ink }: { bytes: Uint8Array; ink: ProcessInk }) {
      void separateProof(bytes, ink).then(data => this.onmessage({ data }), this.onerror);
    }
  },
}));

function documentPage(widthPt: number, heightPt: number) {
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({ width: widthPt * scale, height: heightPt * scale }),
    render: vi.fn((_options: RenderParameters) => ({ promise: Promise.resolve(), cancel: vi.fn() })), cleanup: vi.fn(),
  };
  const pdf = { numPages: 1, getPage: async () => page, getOptionalContentConfig: async () => new Map() };
  return { page, pdf, loading: { promise: Promise.resolve(pdf), destroy: vi.fn(async () => {}) } };
}
const rgbProof = await PDFDocument.create();
rgbProof.addPage([144, 36]).drawRectangle({ width: 24, height: 12, color: rgb(1, 0, 1) });
const rgbBytes = await rgbProof.save();
const proof = () => ({ art: rgbBytes.slice() });

beforeEach(() => {
  getDocument.mockReset();
  destroyWorker.mockReset();
  terminatePort.mockReset();
  const canvas: { getContext(id: "2d"): CanvasRenderingContext2D | null } = HTMLCanvasElement.prototype;
  vi.spyOn(canvas, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return { getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4).fill(255) }) } as unknown as CanvasRenderingContext2D;
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("PDF screen comparison resource boundaries", () => {
  it("uses one physical scale for changed page sizes instead of normalizing their widths", async () => {
    const before = documentPage(72, 36);
    const after = documentPage(144, 36);
    getDocument.mockReturnValueOnce(before.loading).mockReturnValueOnce(after.loading);
    const [plate] = await renderProofComparison(proof(), proof(), new AbortController().signal);
    expect(plate.before?.raster.width).toBe(700);
    expect(plate.after?.raster.width).toBe(1400);
    expect(plate.before?.raster.height).toBe(plate.after?.raster.height);
    expect(plate.difference.changed).toBe(700 * 350);
    expect(plate.difference.bounds).toEqual({ left: 700, top: 0, right: 1400, bottom: 350 });
    expect(before.loading.destroy).toHaveBeenCalled();
    expect(after.loading.destroy).toHaveBeenCalled();
    expect(destroyWorker).toHaveBeenCalled();
    expect(terminatePort).toHaveBeenCalled();
  });

  it("isolates actual White Ink operations, excluding process magenta and detecting an ink-only edit", async () => {
    const saved = documentPage(1400, 1);
    const current = documentPage(1400, 1);
    let pixels = new Uint8ClampedArray(1400 * 4).fill(255);
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ getImageData: () => ({ data: pixels }) } as never);
    for (const [document, edited] of [[saved, false], [current, true]] as const) {
      const layers = Object.assign(new Map([["ink", { name: "White Ink", visible: true }]]), {
        setVisibility: (id: string, visible: boolean) => { layers.get(id)!.visible = visible; },
      });
      document.pdf.getOptionalContentConfig = async () => layers;
      document.page.render.mockImplementation(({ operationsFilter }) => {
        // A magenta process path and process image must not become white ink.
        const operators = {
          fnArray: [OPS.transform, OPS.constructPath, OPS.paintImageXObject, OPS.beginMarkedContentProps,
            OPS.beginMarkedContent, OPS.dependency, OPS.constructPath, OPS.endMarkedContent,
            OPS.endMarkedContent, OPS.rawFillPath],
          argsArray: [[], [OPS.fill], [], ["OC", { type: "OCG", id: "ink" }],
            ["Artifact"], [], [OPS.fill], [], [], []],
          lastChunk: true,
        };
        const allowed = operators.fnArray.map((_, index) => !operationsFilter || operationsFilter(index, operators));
        if (operationsFilter) {
          expect(allowed).toEqual([true, false, false, true, true, true, true, true, true, false]);
          // Replayed indices must not unbalance nested marked-content state.
          expect(operationsFilter(5, operators)).toBe(true);
          expect(operationsFilter(9, operators)).toBe(false);
        }
        pixels = new Uint8ClampedArray(1400 * 4).fill(255);
        if (allowed[1]) pixels.set([255, 0, 255, 255], 0);
        if (allowed[6] && layers.get("ink")!.visible) pixels.set([255, edited ? 255 : 0, 255, 255], 4);
        return { promise: Promise.resolve(), cancel: vi.fn() };
      });
    }
    getDocument.mockReturnValueOnce(saved.loading).mockReturnValueOnce(current.loading);
    const [plate] = await renderProofComparison(proof(), proof(), new AbortController().signal);
    expect(plate.before?.raster.data.slice(0, 8)).toEqual(new Uint8ClampedArray([255, 0, 255, 255, 255, 255, 255, 255]));
    expect(plate.after?.raster.data).toEqual(plate.before?.raster.data);
    expect(plate.whiteInk?.before?.raster.data.slice(0, 8)).toEqual(new Uint8ClampedArray([255, 255, 255, 255, 255, 0, 255, 255]));
    expect(plate.whiteInk?.after?.raster.data.slice(0, 8)).toEqual(new Uint8ClampedArray(8).fill(255));
    expect(plate.difference.changed).toBe(1);
    expect(plate.whiteInk?.difference.bounds).toEqual({ left: 1, top: 0, right: 2, bottom: 1 });
  });

  it("keeps paired masks separate and never invents White Ink from a process RGB composite", async () => {
    const documents = Array.from({ length: 4 }, () => documentPage(1400, 1));
    for (const document of documents) getDocument.mockReturnValueOnce(document.loading);
    const pair = { ...proof(), mask: new Uint8Array([4, 5]) };
    const plates = await renderProofComparison(pair, pair, new AbortController().signal);
    expect(plates.map(plate => plate.kind)).toEqual(["art", "mask"]);
    expect(plates.every(plate => plate.whiteInk === undefined)).toBe(true);
    expect(plates[0].unavailable).toEqual({ before: "rgb", after: "rgb" });
    expect(Object.keys(plates[0].process ?? {})).toEqual([]);
    expect(plates[1]).toMatchObject({
      before: { raster: { width: 1400, height: 1 } },
      after: { raster: { width: 1400, height: 1 } },
      difference: { changed: 0 },
    });
  });

  it("cancels in-progress isolated ink rendering and frees its canvas and PDF resources", async () => {
    const saved = documentPage(1400, 1);
    const layers = Object.assign(new Map([["ink", { name: "White Ink" }]]), { setVisibility: vi.fn() });
    saved.pdf.getOptionalContentConfig = async () => layers;
    let canvas: HTMLCanvasElement | undefined;
    let finish!: () => void;
    // The project's ES2022 library does not include Promise.withResolvers.
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const cancel = vi.fn();
    saved.page.render.mockImplementation(options => {
      canvas = options.canvas!;
      return { promise: pending, cancel };
    });
    const current = documentPage(1400, 1);
    getDocument.mockReturnValueOnce(saved.loading).mockReturnValueOnce(current.loading);
    const controller = new AbortController();
    const result = renderProofComparison(proof(), proof(), controller.signal);
    await vi.waitFor(() => expect(saved.page.render).toHaveBeenCalledOnce(), { interval: 5 });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledOnce();
    expect([canvas?.width, canvas?.height]).toEqual([0, 0]);
    for (const loaded of [saved, current]) {
      expect(loaded.page.cleanup).toHaveBeenCalledOnce();
      expect(loaded.loading.destroy).toHaveBeenCalled();
    }
    expect(current.page.render).not.toHaveBeenCalled();
    finish();
  });

  it("rejects multi-page PDFs rather than silently comparing only page one", async () => {
    const saved = documentPage(72, 36);
    saved.pdf.numPages = 2;
    getDocument.mockReturnValue(saved.loading);
    await expect(renderProofComparison(proof(), proof(), new AbortController().signal)).rejects.toThrow(/exactly one page/);
    expect(saved.page.render).not.toHaveBeenCalled();
    expect(saved.loading.destroy).toHaveBeenCalled();
    expect(terminatePort).toHaveBeenCalled();
  });

  it("bounds unsafe page geometry before allocating a preview canvas", async () => {
    const saved = documentPage(1e9, 36);
    getDocument.mockReturnValue(saved.loading);
    await expect(renderProofComparison(proof(), proof(), new AbortController().signal)).rejects.toThrow(/cannot be compared safely/);
    expect(saved.page.render).not.toHaveBeenCalled();
    expect(terminatePort).toHaveBeenCalled();
  });

  it("cancels a stuck parsing worker without awaiting a shutdown reply from the terminated worker", async () => {
    let finishParsing!: (value: unknown) => void;
    const neverParsed = new Promise(resolve => { finishParsing = resolve; });
    // PDF.js destroy can be awaiting a Terminate RPC when the worker is killed.
    const loading = { promise: neverParsed, destroy: vi.fn(() => neverParsed.then(() => undefined)) };
    getDocument.mockReturnValue(loading);
    const controller = new AbortController();
    const result = renderProofComparison(proof(), proof(), controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(terminatePort).toHaveBeenCalled();
    expect(destroyWorker).toHaveBeenCalled();
    finishParsing(undefined);
  });
});
