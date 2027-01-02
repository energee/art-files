import { getDocument, OPS, PDFWorker, type PDFDocumentLoadingTask, type PDFPageProxy, type RenderTask } from "pdfjs-dist";
import type { OperationsFilter } from "pdfjs-dist/types/src/display/api";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import type { OptionalContentConfig } from "pdfjs-dist/types/src/display/optional_content_config";
import type { ApprovedProof } from "@/artworkApproval";
import { compareProofPixels, PROCESS_INKS, waitForProofStep, type ProcessInk, type ProofInspection, type ProofPage, type ProofPlate, type ProofRegion } from "@/artworkComparison";
import SeparationWorker from "./proofSeparation.worker?worker";
import type { SeparationSource } from "./proofSeparations";
import { t } from "@/i18n";
import { WHITE_INK } from "@/layout";

type LoadedPage = { page: PDFPageProxy; widthPt: number; heightPt: number; layers?: OptionalContentConfig };

const paintOperations = new Set([
  OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke,
  OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke,
  OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText,
  OPS.shadingFill, OPS.paintXObject, OPS.endInlineImage,
  OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageXObject,
  OPS.paintInlineImageXObject, OPS.paintInlineImageXObjectGroup, OPS.paintImageXObjectRepeat,
  OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask, OPS.rawFillPath,
]);

/** Keep graphics state, clipping and resource dependencies, but suppress every
 * painting operation outside the actual White Ink optional-content group.
 * Never infer an ink plate from the composite's RGB colors. */
function whiteInkFilter(ids: Set<string>): OperationsFilter {
  const allowed: boolean[] = [];
  const stack: boolean[] = [];
  let ink = false;
  return (index, operators) => {
    // Render lists arrive in chunks and PDF.js may retry a dependency index.
    // Consume each marker once, using the actual display list, not a second RPC.
    while (allowed.length <= index) {
      const cursor = allowed.length;
      const op = operators.fnArray[cursor];
      const args = operators.argsArray[cursor];
      if (op === OPS.beginMarkedContent || op === OPS.beginMarkedContentProps) {
        stack.push(ink);
        if (op === OPS.beginMarkedContentProps && args?.[0] === "OC" && ids.has(args[1]?.id)) ink = true;
      }
      // PDF.js folds path painting into constructPath; endPath is clipping only.
      const paint = paintOperations.has(op) || (op === OPS.constructPath && args?.[0] !== OPS.endPath);
      allowed.push(ink || !paint);
      if (op === OPS.endMarkedContent) ink = stack.pop() ?? false;
    }
    return allowed[index];
  };
}

type Paint = (loaded: LoadedPage, canvas: HTMLCanvasElement, scale: number,
  options?: { left?: number; top?: number; operationsFilter?: OperationsFilter }) => Promise<ImageData>;

/** Open one plate at a time. Approval scans and comparisons share the same
 * offline worker, cancellation and bitmap ownership rules. */
export async function withProofPages<T>(
  files: (Uint8Array | undefined)[], kind: ProofPlate["kind"], signal: AbortSignal,
  inspect: (pages: (LoadedPage | undefined)[], paint: Paint) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const port = new PdfWorker();
  const worker = PDFWorker.create({ port });
  const tasks: PDFDocumentLoadingTask[] = [];
  let rendering: RenderTask | undefined;
  const abort = () => {
    rendering?.cancel();
    for (const task of tasks) void task.destroy().catch(() => undefined);
    port.terminate();
  };
  // Killing a parsing worker cannot deliver PDF.js's normal shutdown reply.
  // Race each RPC and cleanup against cancellation rather than awaiting it.
  const cancellable = <T,>(promise: Promise<T>) => waitForProofStep(promise, signal);
  signal.addEventListener("abort", abort, { once: true });
  const pages: (LoadedPage | undefined)[] = [];
  try {
    for (const bytes of files) {
      signal.throwIfAborted();
      if (!bytes) { pages.push(undefined); continue; }
      // PDF.js transfers its buffer. Keep the actual proof intact for the ZIP.
      const loading = getDocument({
        data: bytes.slice(), worker, useWorkerFetch: false,
        useWasm: false, useSystemFonts: false, disableFontFace: true,
        stopAtErrors: true, enableXfa: false, disableWorkerRendering: true,
        canvasMaxAreaInBytes: 32 * 1024 * 1024,
      });
      tasks.push(loading);
      const pdf = await cancellable(loading.promise);
      if (pdf.numPages !== 1) throw new Error(t("Choose a proof with exactly one page per PDF."));
      const page = await cancellable(pdf.getPage(1));
      const { width: widthPt, height: heightPt } = page.getViewport({ scale: 1 });
      if (!Number.isFinite(widthPt) || !Number.isFinite(heightPt) || widthPt <= 0 || heightPt <= 0
        || widthPt > 14400 || heightPt > 14400)
        throw new Error(t("The proof page cannot be compared safely."));
      const layers = kind === "art" ? await cancellable(pdf.getOptionalContentConfig()) : undefined;
      pages.push({ page, widthPt, heightPt, layers });
    }
    const paint: Paint = async ({ page, layers }, canvas, scale, { left = 0, top = 0, operationsFilter } = {}) => {
      signal.throwIfAborted();
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error(t("The proof page cannot be compared safely."));
      const viewport = page.getViewport({ scale, offsetX: -left, offsetY: -top });
      rendering = page.render({
        canvas, canvasContext: context, viewport, background: "rgb(255,255,255)",
        optionalContentConfigPromise: layers && Promise.resolve(layers), operationsFilter,
      });
      await cancellable(rendering.promise);
      rendering = undefined;
      signal.throwIfAborted();
      return context.getImageData(0, 0, canvas.width, canvas.height);
    };
    return await inspect(pages, paint);
  } finally {
    for (const loaded of pages) loaded?.page.cleanup();
    if (!signal.aborted)
      await cancellable(Promise.all(tasks.map(task => task.destroy().catch(() => undefined)))).catch(() => undefined);
    signal.removeEventListener("abort", abort);
    worker.destroy();
    port.terminate();
  }
}

/** Parsing and JPEG separation run off the UI thread. Aborting terminates the
 * worker, including synchronous PDF decompression and source-image decoding. */
async function plateSource(bytes: Uint8Array | undefined, ink: ProcessInk, signal: AbortSignal): Promise<SeparationSource | undefined> {
  signal.throwIfAborted();
  if (!bytes) return;
  const worker = new SeparationWorker();
  try {
    return await waitForProofStep(new Promise<SeparationSource>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<SeparationSource | { error: string }>) => {
        if ("error" in data) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = event => reject(new Error(event.message));
      // Do not transfer the actual approved/exported proof.
      worker.postMessage({ bytes, ink });
    }), signal);
  } finally {
    worker.terminate();
  }
}

async function renderViews(
  files: (Uint8Array | undefined)[], kind: ProofPlate["kind"], signal: AbortSignal,
  region: ProofRegion = { left: 0, top: 0, width: 1, height: 1 },
  frame?: { width: number; height: number }, maxPixels = 1400,
): Promise<ProofPlate> {
  if (![region.left, region.top, region.width, region.height].every(Number.isFinite)
    || region.left < 0 || region.top < 0 || region.width <= 0 || region.height <= 0
    || region.left + region.width > 1.000001 || region.top + region.height > 1.000001
    || region.width < 1 / 64 || region.height < 1 / 64)
    throw new Error(t("The proof page cannot be compared safely."));
  return withProofPages(files, kind, signal, async (pages, paint) => {
    const maxWidth = frame?.width ?? Math.max(...pages.map(page => page?.widthPt ?? 0));
    const maxHeight = frame?.height ?? Math.max(...pages.map(page => page?.heightPt ?? 0));
    const scale = Math.min(maxPixels / (maxWidth * region.width), maxPixels / (maxHeight * region.height));
    const left = Math.round(maxWidth * region.left * scale), top = Math.round(maxHeight * region.top * scale);
    const width = Math.max(1, Math.min(maxPixels, Math.ceil(maxWidth * region.width * scale)));
    const height = Math.max(1, Math.min(maxPixels, Math.ceil(maxHeight * region.height * scale)));
    const rendered: (ProofPage | undefined)[] = [];
    const inkPages: (ProofPage | undefined)[] = [];
    for (const loaded of pages) {
      signal.throwIfAborted();
      if (!loaded) { rendered.push(undefined); inkPages.push(undefined); continue; }
      const { page, widthPt, heightPt } = loaded;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(0, Math.min(width, Math.ceil(viewport.width) - left));
      canvas.height = Math.max(0, Math.min(height, Math.ceil(viewport.height) - top));
      if (!canvas.width || !canvas.height) { rendered.push(undefined); inkPages.push(undefined); continue; }
      try {
        const render = async (operationsFilter?: OperationsFilter) =>
          (await paint(loaded, canvas, scale, { left, top, operationsFilter })).data;
        const inkIds = new Set<string>();
        if (loaded.layers) {
          for (const [id, group] of loaded.layers) if (group.name === WHITE_INK) {
            inkIds.add(id);
            loaded.layers.setVisibility(id, true);
          }
        }
        const raster = (data: Uint8ClampedArray): ProofPage => ({
          widthPt, heightPt, raster: { width: canvas.width, height: canvas.height, data },
        });
        if (inkIds.size) {
          inkPages.push(raster(await render(whiteInkFilter(inkIds))));
          for (const id of inkIds) loaded.layers!.setVisibility(id, false);
        } else inkPages.push(undefined);
        rendered.push(raster(await render()));
      } finally {
        canvas.width = canvas.height = 0;
      }
    }
    const [approved, current] = rendered;
    const [approvedInk, currentInk] = inkPages;
    const withInk = approvedInk || currentInk ? { before: approvedInk?.raster.data, after: currentInk?.raster.data } : undefined;
    // A crop may lie wholly outside the smaller source page. Keep the shared
    // frame, so an absent page is not turned into a white/no-ink source.
    const difference = approved || current ? compareProofPixels(approved?.raster, current?.raster, withInk)
      : { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255), changed: 0, bounds: null };
    return {
      kind, before: approved, after: current, difference, frame: { width, height },
      ...(withInk && { whiteInk: {
        before: approvedInk, after: currentInk, frame: { width, height },
        difference: compareProofPixels(approvedInk?.raster, currentInk?.raster),
      } }),
    };
  });
}

export async function renderProofComparison(before: ApprovedProof, after: ApprovedProof, signal: AbortSignal): Promise<ProofPlate[]> {
  const result: ProofPlate[] = [];
  for (const kind of ["art", "mask"] as const) {
    if (!before[kind] && !after[kind]) continue;
    const files = [before[kind], after[kind]];
    const plate = await renderViews(files, kind, signal);
    const frame = {
      width: Math.max(plate.before?.widthPt ?? 0, plate.after?.widthPt ?? 0),
      height: Math.max(plate.before?.heightPt ?? 0, plate.after?.heightPt ?? 0),
    };
    if (kind === "art") {
      plate.process = {};
      plate.unavailable = {};
      for (const ink of PROCESS_INKS) {
        const sources: (Uint8Array | undefined)[] = [];
        for (const [index, bytes] of files.entries()) {
          const side = index === 0 ? "before" : "after";
          const source: SeparationSource | undefined = plate.unavailable[side] ? { unavailable: plate.unavailable[side]! } : await plateSource(bytes, ink, signal);
          sources.push(source && "bytes" in source ? source.bytes : undefined);
          if (source && "unavailable" in source) plate.unavailable[index === 0 ? "before" : "after"] = source.unavailable;
        }
        if (sources.some(Boolean)) plate.process[ink] = await renderViews(sources, kind, signal, undefined, frame, 700);
      }
    }
    plate.inspect = async (inspection: ProofInspection, region: ProofRegion, requestSignal: AbortSignal) => {
      let sources = files;
      if (inspection !== "art" && inspection !== "white") {
        sources = [];
        for (const bytes of files) {
          const source = await plateSource(bytes, inspection, requestSignal);
          sources.push(source && "bytes" in source ? source.bytes : undefined);
        }
      }
      const detail = await renderViews(sources, kind, requestSignal, region, frame);
      return inspection === "white" ? detail.whiteInk ?? {
        difference: { ...detail.difference, changed: 0, bounds: null },
      } : detail;
    };
    result.push(plate);
  }
  signal.throwIfAborted();
  return result;
}
