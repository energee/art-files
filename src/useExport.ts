// useExport.ts — the editor's full-resolution exports, split out of App.tsx
// (#416): the print PDF, Illustrator file and PSD (White Ink inside) or, with two-file export,
// the art + mask pairs, built on demand from the same layers the preview draws,
// the export-in-flight state, the toast that reports each export's result
// (saved, left half-saved, failed, or saved beside a stale mask — a cancel
// reports nothing), and where this tab's desktop exports were last written (so
// a repeat export needs no dialog).
import { useRef } from "react";
import { declined, useExportRun, type PdfColors } from "@/useExportRun";
import { activePrinterProfile, cmykPdf } from "@/settings";
import { readPrinterProfile } from "@/printerProfiles";
import { nativeExists, saveThrough, type FileTarget } from "@/files";
import { baseName, errMsg } from "@/lib/utils";
import { notify } from "@/notify";
import { revealAction } from "@/reveal";
import { t } from "@/i18n";
import { prepareRasterTints, type RasterTint } from "@/exportRasters";
import { PAGE_ART_ID, type Layer } from "@/model/layers";
import type { PlacedLayer } from "@/planLayers";
import { planOutput as planPrintOutput } from "@/printPlan";
import { describePrintPreflightIssue } from "@/components/PrintPreflight";
import type { BatchExportJob, BatchJobOptions } from "@/batchExport";
import type { ApprovalSettings } from "@/artworkApproval";
import { printPreflight, type PrintPreflightIssue } from "@/printPreflight";
import { MissingGlyphError, type PlanAssets } from "@/plan";
import { importedFamilies, labelFontCss, loadLabelFaces } from "@/fonts";
import { drawPlate, releasePreviewLayers } from "@/canvas/draw";
import { liveGeometry, PSD_DOC, withGeometry, type Geometry } from "@/layout";
import type { FontFamilyId } from "@/fontCatalog";
import type { PortableProjectInput } from "@/portableProject";
import type { PreflightPreviewInput } from "@/preflightPreview";
// The builders are imported dynamically at export time (pdfInputs, psdInputs,
// which run them in workers) so they stay out of the initial bundle; only
// their types are needed up front.
import type { CollabImage } from "@/pdf/build";
import type { PdfJob } from "@/pdf/offThread";
import type { PsdAssets, PsdOpts, Rgba } from "@/psd/build";
import { bitmapPixels, rasterPixelsNatural, saveBytes, tintedPng, type CustomFile } from "@/assets/io";

/** `path` with its extension (if any) replaced by `suffix`: the one rule for
 *  every export name derived from a .label or an art file. */
const withSuffix = (path: string, suffix: string) => path.replace(/(\.[^./\\]+)?$/, suffix);
/** Where an export pair's mask sits beside its art file: `<stem>-mask.<ext>`. */
const maskBeside = (path: string, extension: string) => withSuffix(path, `-mask.${extension}`);
/** The desktop path a save wrote to; browser saves have a handle or none. */
const pathOf = (target: FileTarget | undefined) => target && "path" in target ? target.path : undefined;

/** The texture/mask bytes for a build (App.tsx pageArt): absent when the
 *  slot is empty or its page-art layer is switched off. */
type PageArt = {
  texture?: { bytes: Uint8Array; kind: "png" | "jpg" };
  maskPng?: Uint8Array;
};

/** The page's texture and mask as export images, under their page ids, so
 *  the plan's background and mask items draw them (PDFs and PSD plates). */
function pageImages(art: PageArt): Record<string, CollabImage> {
  return {
    ...(art.texture ? { [PAGE_ART_ID.background]: art.texture } : {}),
    ...(art.maskPng ? { [PAGE_ART_ID.mask]: { kind: "png" as const, bytes: art.maskPng } } : {}),
  };
}

type FlatPlate = NonNullable<PsdOpts["composite"]>;

/** Both plates flattened by the preview's canvas renderer at the export's
 *  `geometry`: each PSD's composite (PsdOpts.composite), the image Finder and
 *  Preview show, and the mask the print PSD turns into White Ink.
 *  Both plates draw one after the other on one canvas. SVG art plans as paths,
 *  so `bitmaps` has no entry for it. Undefined without a 2D canvas.
 *  ponytail: draws on the main thread; an OffscreenCanvas in the PSD worker
 *  would free the UI if high-DPI exports stall it. */
function flattenPlates(
  plan: readonly PlacedLayer[], bitmaps: Record<string, ImageBitmap>, fontCss: string, geometry: Geometry,
): Record<"art" | "mask", FlatPlate> | undefined {
  return withGeometry(geometry, () => {
    const { w, h } = PSD_DOC;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const assets = { images: bitmaps };
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) return undefined;
      const flat = (mode: "art" | "mask"): FlatPlate => {
        ctx.resetTransform();
        ctx.clearRect(0, 0, w, h);
        // PDF mask images retain their source samples (no /Interpolate).
        // Match those ink/knockout boundaries without changing art smoothing
        // or the vector/text antialiasing used by either plate.
        ctx.imageSmoothingEnabled = mode === "art";
        try {
          drawPlate(ctx, plan, assets, mode, fontCss);
          const { data, width, height } = ctx.getImageData(0, 0, w, h);
          return { data, width, height };
        } finally {
          // These full-resolution layers are single-use, unlike preview layers.
          releasePreviewLayers(assets);
        }
      };
      return { art: flat("art"), mask: flat("mask") };
    } finally {
      canvas.width = canvas.height = 0;
    }
  });
}

type ExportInputs = {
  /** The layers that draw — what the preview plans from, and so the exports. */
  drawLayers: Layer[];
  /** The master's font family (fontCatalog fontFamilyOf). */
  family: FontFamilyId;
  /** The image assets the document still names (App.tsx liveImages). */
  liveImages: Record<string, CustomFile>;
  /** The planner's asset descriptors (App.tsx planAssetsOf). */
  planAssets: () => PlanAssets;
  pageArt: (preview: boolean) => PageArt;
  /** The document title the PDFs carry, and the base of every file name. */
  title: string;
  exportBase: string;
  /** What a warning's Export again does: App runs its own "Export … As…" pair
   *  command for `format`, so the export gate and the label's current state
   *  are the menu's, not this hook's. */
  exportAgain: (format: "pdf" | "psd") => void;
  onMissingGlyph?: (id: string, characters: string) => void;
  inspect?: (review: {
    issues: PrintPreflightIssue[]; layers: readonly Layer[]; standalone: boolean; approvalWarning?: string | null;
    preview?: PreflightPreviewInput;
  }) => Promise<boolean>;
  getApprovalWarning?: (pair?: boolean, settings?: ApprovalSettings) => Promise<string | null>;
  getValidationErrors?: () => readonly string[];
};

/** Where an export writes. `labelPath` is the tab's bound .label (desktop
 *  only): a first export's dialog opens beside it, under its name. `ask`
 *  (Export … As…) opens the dialog even when a file is remembered. */
type ExportRequest = { labelPath?: string | null; ask?: boolean };
type ExportSnapshot = { art: PageArt; assets: PlanAssets };
const FORMATS = {
  pdf: { type: "application/pdf", key: "printPdf" },
  psd: { type: "image/vnd.adobe.photoshop", key: "printPsd" },
  ai: { type: "application/illustrator", key: "printAi" },
} as const;
type ExportFormat = keyof typeof FORMATS;

// Tabs share the process's memory. Build one export at a time, but release
// the slot before its save dialog so a slow destination never blocks another tab.
let buildQueue: Promise<unknown> = Promise.resolve();
function queueBuild<T>(build: () => Promise<T>): Promise<T> {
  const result = buildQueue.then(build);
  buildQueue = result.then(() => {}, () => {});
  return result;
}

export function useExport({
  drawLayers, family, liveImages, planAssets, pageArt, title, exportBase, exportAgain, onMissingGlyph, inspect,
  getApprovalWarning, getValidationErrors,
}: ExportInputs) {
  // The export in flight, if any: it blurs the preview under a note naming
  // the files being built (#401), and blocks a second export.
  const { exporting, checking, exportStale, closed, busy, reserve, release, runExport } = useExportRun();
  const currentApproval = useRef(getApprovalWarning);
  currentApproval.current = getApprovalWarning;
  // Desktop export destinations, scoped to the label they were chosen from.
  // The one-file print PDF and PSD remember their destinations separately
  // from the two-file pairs, but both default to `<label>.pdf`/`.psd`: a
  // print export into a folder holding an older pair replaces its art file
  // and leaves its `-mask` file behind. The print PDF save warns when it
  // finds a `-mask.pdf` (warnIfStaleMask).
  const exportPaths = useRef<{
    label?: string | null;
    pdf?: string;
    printPdf?: string;
    psd?: string;
    printPsd?: string;
    printAi?: string;
  }>({});
  function forgetExportPaths() {
    exportStale();
    exportPaths.current = {};
  }
  // Capture the object before building. A late dialog or write may finish
  // after an Open or Save As, but can only update the old label's object.
  function destinations(label: string | null = null) {
    if (exportPaths.current.label !== label) exportPaths.current = { label };
    return exportPaths.current;
  }

  /** Save one exported file through the platform's save dialog. Tauri uses
   *  the OS dialog; supported browsers use File System Access; Safari/Firefox
   *  keep the plain-download fallback. A `target` writes there with no
   *  dialog. */
  async function saveVia(bytes: Uint8Array, name: string, extension: ExportFormat, target?: FileTarget, pairedWith?: string) {
    const { type } = FORMATS[extension];
    const description = t("{{format}} file", { format: extension.toUpperCase() });
    return await saveThrough(bytes, {
      name, type, target, pairedWith, filter: { name: description, extensions: [extension] },
      types: [{ description, accept: { [type]: [`.${extension}`] } }],
    }, saveBytes);
  }

  /** Original images plus each placed source/fill pair's embed bytes.
   *  Tinting belongs to a layer, never to its shared upload. The preview
   *  instead tints the original bitmap at draw time (#414). */
  async function imageAssets(plan: readonly PlacedLayer[], tints: RasterTint[]): Promise<Record<string, CollabImage>> {
    const out: Record<string, CollabImage> = {};
    for (const item of plan) {
      if ((item.kind !== "image" && item.kind !== "page") || !item.asset) continue;
      const source = liveImages[item.asset];
      if (source) out[item.asset] = source.image;
    }
    for (const { source, target, fill } of tints) {
      const image = liveImages[source]?.image;
      if (image && image.kind !== "svg")
        out[target] = { kind: "png", bytes: await tintedPng(image.bytes, fill) };
    }
    return out;
  }

  /** The full-resolution display list for an export: the same layers the
   *  preview draws, planned with the pdf-lib widths the PDF draws with
   *  (pdfMeasureFace — unkerned, #86) and the full-size asset descriptors.
   *  Only the families the layers use load and parse (#736), and a layer's
   *  own font is one of them, so it measures true.
   *  An output plan: an empty field's placeholder is left out (#604). */
  function planOutput(geometry: Geometry, assets = planAssets()) {
    return planPrintOutput(geometry, assets, family, drawLayers);
  }

  type Output = Awaited<ReturnType<typeof planOutput>>;
  async function preflightIssues(output: Output) {
    // Keep fontkit's physical-outline checks behind the output-planning gate.
    const { typographyPreflight } = await import("@/typographyPreflight");
    return [
      ...printPreflight({ layers: drawLayers, items: output.items, assets: output.assets, bleedIn: output.bleedIn }),
      ...typographyPreflight(drawLayers, family, new Map(Object.entries(output.packs) as [FontFamilyId, Output["packs"][FontFamilyId]][])),
    ];
  }
  async function review(
    output: Output, standalone: boolean, pair?: boolean,
    settings: ApprovalSettings = { ...liveGeometry(), cmykPdf, printerProfile: activePrinterProfile },
  ) {
    const issues = await preflightIssues(output);
    const blockers = issues.filter(issue => issue.severity === "error");
    if (!inspect) {
      if (blockers.length) throw new Error(blockers.map(describePrintPreflightIssue).join(" · "));
      return;
    }
    const approvalWarning = await getApprovalWarning?.(pair, settings);
    if (!standalone && !issues.length && !approvalWarning) return;
    const art = pageArt(false);
    const preview: PreflightPreviewInput = {
      family, packs: output.packs, assets: output.assets, items: output.items,
      geometry: { bleedIn: output.bleedIn, dpi: settings.dpi },
      images: async () => ({ ...await imageAssets(output.items, []), ...pageImages(art) }),
    };
    if (closed.current || !await inspect({ issues, layers: drawLayers, standalone, approvalWarning, preview }) || blockers.length) throw declined;
  }

  // Don't open a review until parallel profile and worker imports succeeded.
  // Otherwise a failed build could leave a live approval dialog behind.
  async function exportPlan(output: Output, skipReview = false, pair = false, settings?: ApprovalSettings) {
    if (!skipReview) await review(output, false, pair, settings);
    const { items, packs } = output;
    const { plan, tints } = prepareRasterTints(items);
    const families = new Set(plan.flatMap((run) => run.kind === "text" && run.fontFamily ? [run.fontFamily] : []));
    const fontFamilies = Object.fromEntries([...families].map((id) => [id, packs[id]]));
    return { plan, images: await imageAssets(plan, tints), fonts: packs[family], fontFamilies };
  }

  async function checkPrint() {
    if (!reserve("check")) return;
    const geometry = liveGeometry();
    const settings = { ...geometry, cmykPdf, printerProfile: activePrinterProfile };
    try {
      if (getValidationErrors?.().length) {
        await inspect?.({ issues: [], layers: drawLayers, standalone: true });
        return;
      }
      await review(await planOutput(geometry), true, undefined, settings);
    } catch (error) {
      if (error === declined || closed.current) return;
      if (error instanceof MissingGlyphError && error.layerId && onMissingGlyph)
        onMissingGlyph(error.layerId, error.characters);
      else notify.error(t("Print preflight"), { description: errMsg(error) });
    } finally {
      release();
    }
  }
  async function exportPair(
    extension: "pdf" | "psd", { labelPath, ask }: ExportRequest,
    build: (geometry: Geometry, colors: PdfColors, snapshot: ExportSnapshot) => Promise<[art: Uint8Array, mask: Uint8Array]>,
  ) {
    // What the dialog suggests when no destination is remembered. It is also
    // the file an error is blamed on until the first save starts (a failed build).
    const defaultName = labelPath != null ? withSuffix(labelPath, `.${extension}`) : `${exportBase}.${extension}`;
    const saved: string[] = [];
    let pending = defaultName;
    return runExport(`${extension}s`, async ({ toastId, geometry, colors, isCurrent }) => {
      const paths = destinations(labelPath);
      const snapshot = { art: pageArt(false), assets: planAssets() };
      const pair = await queueBuild(() => build(geometry, colors, snapshot));
      // The art file: the remembered one, written with no dialog unless
      // `ask`; otherwise the dialog opens on it, or beside the tab's .label
      // under its name, or (neither) on the bare export name. Memory belongs
      // to the .label path it was chosen under: once that changes (Save
      // Label As, a first save) it is dropped, so ⌘E can never rewrite the
      // previous beer's PDFs.
      const remembered = paths[extension];
      const artTarget = ask ? undefined : remembered;
      const artName = remembered ?? defaultName;
      // On desktop the mask is written beside the art file, as
      // `<stem>-mask.<extension>` (the export's own extension, so the
      // capability globs cover it), replacing any file there: confirming the
      // art file confirms the pair. Toasts name the derived file.
      let artPath: string | undefined;
      let maskPath: string | undefined;
      for (const [index, bytes] of pair.entries()) {
        pending = index ? maskPath ?? `${exportBase}-mask.${extension}` : artName;
        const target = index ? maskPath : artTarget;
        const result = await saveVia(bytes, pending, extension, target ? { path: target } : undefined, index ? artPath : undefined);
        if (!result) {
          // A cancel is the user's own choice, so it says nothing, unless it
          // leaves a pair half saved: that warns and offers to redo the pair.
          if (saved.length) notify.warning(t("{{file}} wasn't saved", { file: baseName(pending) }), {
            id: toastId,
            description: t("Export again to save both files."),
            // Not for a tab that closed while this export was in flight.
            action: closed.current ? undefined : { label: t("Export again"), onClick: () => exportAgain(extension) },
          });
          return;
        }
        saved.push(baseName(result.name));
        const path = pathOf(result.target);
        if (!index && path) {
          artPath = path;
          paths[extension] = path;
          maskPath = maskBeside(path, extension);
        }
      }
      if (isCurrent()) notify.success(t("Saved {{files}}", { files: saved.join(", ") }), {
        id: toastId, action: revealAction(artPath),
      });
    }, (error, { toastId }) => {
      notify.error(t("Couldn't save {{file}}", { file: baseName(pending) }), {
        id: toastId,
        description: saved.length ? `${t("Saved {{files}}.", { files: saved.join(", ") })} ${errMsg(error)}` : errMsg(error),
      });
    });
  }

  /** Everything a PDF build needs, gathered on the main thread: the plan and
   *  the file's assets. `build` runs one PDF in its own worker (#713), which
   *  gets the run's `geometry` in the assets. */
  async function pdfInputs(
    geometry: Geometry, { cmyk, profile }: PdfColors, snapshot: ExportSnapshot,
    options: { output?: Output; skipReview?: boolean; pair?: boolean } = {},
  ) {
    const { art } = snapshot;
    const [printerProfile, { buildPdfOffThread }, output] = await Promise.all([
      profile && readPrinterProfile(profile), import("@/pdf/offThread"),
      options.output ?? planOutput(geometry, snapshot.assets),
    ]);
    const { plan, images, fonts, fontFamilies } = await exportPlan(
      output, options.skipReview, options.pair, { ...geometry, cmykPdf: cmyk, printerProfile: profile },
    );
    const assets: PdfJob["assets"] = {
      fonts, fontFamilies, title, geometry, cmyk,
      images: { ...images, ...pageImages(art) },
    };
    const build = (plate: PdfJob["plate"], transfer: ArrayBuffer[] = []) => {
      // The mask is a coverage map, not press artwork. Only the art/print
      // worker consumes this run's fresh IndexedDB copy of the profile.
      if (printerProfile && plate !== "mask") {
        transfer.push(printerProfile.bytes.buffer as ArrayBuffer);
        return buildPdfOffThread({ plate, items: plan, assets: { ...assets, printerProfile } }, undefined, transfer);
      }
      return buildPdfOffThread({ plate, items: plan, assets }, undefined, transfer);
    };
    return { art, assets, build };
  }

  /** One file through one dialog: the print PDF, AI or PSD (art with White Ink
   *  inside), or a single legacy PDF plate; `mode` names the file and `build`
   *  makes it. Only the print files remember a destination; individual
   *  plates always ask. */
  async function exportSingle(
    format: ExportFormat, mode: "print" | "art" | "mask", request: ExportRequest,
    build: (geometry: Geometry, colors: PdfColors, snapshot: ExportSnapshot) => Promise<Uint8Array>,
  ) {
    const labelPath = request.labelPath ?? null;
    const suffix = `${mode === "mask" ? "-mask" : ""}.${format}`;
    let name = labelPath != null ? withSuffix(labelPath, suffix) : `${exportBase}${suffix}`;
    return runExport(format, async ({ toastId, geometry, colors, isCurrent, isLatest }) => {
      const { key } = FORMATS[format];
      const paths = mode === "print" ? destinations(labelPath) : undefined;
      const remembered = paths?.[key];
      name = remembered ?? name;
      const target = !request.ask && remembered ? { path: remembered } : undefined;
      const snapshot = { art: pageArt(false), assets: planAssets() };
      const bytes = await queueBuild(() => build(geometry, colors, snapshot));
      const result = await saveVia(bytes, name, format, target);
      if (!result) return; // a cancel is the user's own choice: nothing to report
      const path = pathOf(result.target);
      if (isCurrent()) notify.success(t("Saved {{files}}", { files: baseName(result.name) }), {
        id: toastId, action: revealAction(path),
      });
      if (paths && path) {
        paths[key] = path;
        if (format === "pdf") void warnIfStaleMask(path, result.name, toastId, isLatest);
      }
    }, (error, { toastId, isCurrent }) => {
      if (format === "ai" && error instanceof MissingGlyphError && error.layerId && onMissingGlyph) {
        if (isCurrent()) onMissingGlyph(error.layerId, error.characters);
        return;
      }
      notify.error(t("Couldn't save {{file}}", { file: baseName(name) }), { id: toastId, description: errMsg(error) });
    }, mode === "mask");
  }

  /** The print PDF carries the white ink, so an older pair's `-mask.pdf`
   *  beside it would reach the printer as a second plate: turn the saved toast
   *  into a warning that offers to reveal the old mask. Never deletes it. Runs
   *  after the export has finished, so a slow volume can't hold the export
   *  open; a failed check (a scope refusal, say) still reaches UncaughtErrors.
   *  Not held back by an edit (#400): the old mask is stale whatever was edited,
   *  so the warning comes even when the Saved confirmation was withheld. */
  async function warnIfStaleMask(pdfPath: string, file: string, toastId: string, isLatest: () => boolean) {
    const mask = maskBeside(pdfPath, "pdf");
    const stale = await nativeExists(mask).catch((error: unknown) => { void Promise.reject(error); return false; });
    if (!stale || !isLatest()) return;
    notify.warning(t("Saved {{file}}", { file: baseName(file) }), {
      id: toastId,
      description: t("Don't send the old {{mask}} with it. This PDF already has the white ink.", { mask: baseName(mask) }),
      action: revealAction(mask),
    });
  }

  /** Archive the editable document, even when its print content is unfinished.
   * The shared run guard prevents print and package exports from overlapping. */
  async function exportPackage(input: PortableProjectInput, request: ExportRequest = {}) {
    const name = request.labelPath != null ? withSuffix(request.labelPath, ".zip") : `${exportBase}.zip`;
    return runExport("package", async ({ toastId, isCurrent }) => {
      // Like the print builders, archive/font parsers must not enter the
      // editor's startup chunk. Load them only for the requested export.
      const bytes = await queueBuild(async () => {
        const { buildPortableProject } = await import("@/portableProject");
        return buildPortableProject(input, exportBase);
      });
      const description = t("Portable project ZIP");
      const result = await saveThrough(bytes, {
        name, type: "application/zip",
        filter: { name: description, extensions: ["zip"] },
        types: [{ description, accept: { "application/zip": [".zip"] } }],
      }, saveBytes);
      if (result && isCurrent()) notify.success(t("Saved {{files}}", { files: baseName(result.name) }), {
        id: toastId, action: revealAction(pathOf(result.target)),
        description: t("Choose Open portable project… to edit this ZIP without extracting it."),
      });
    }, (error, { toastId }) => {
      notify.error(t("Couldn't save {{file}}", { file: baseName(name) }), { id: toastId, description: errMsg(error) });
    });
  }

  async function combinedPdf(inputs: Awaited<ReturnType<typeof pdfInputs>>, plate: "ai" | "print") {
    const { art, assets, build } = inputs;
    if (!art.maskPng) return build(plate);
    const pixels = await rasterPixelsNatural(art.maskPng);
    assets.maskPixels = {
      data: new Uint8ClampedArray(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength),
      width: pixels.width,
      height: pixels.height,
    };
    // Only this job reads the mask pixels, so they move to the worker
    // rather than copy (#780).
    return build(plate, [pixels.data.buffer as ArrayBuffer]);
  }

  /** Illustrator outlines the same combined artwork that the print PDF draws. */
  function exportCombined(format: "pdf" | "ai", request: ExportRequest) {
    return exportSingle(format, "print", request, async (geometry, colors, snapshot) =>
      combinedPdf(await pdfInputs(geometry, colors, snapshot), format === "ai" ? "ai" : "print"));
  }

  /** Freeze the editor, not its saved file or preview. Hidden tabs retain the
   * resolved layers and original asset bytes even after preview eviction.
   * The shell supplies the live pair setting, while geometry and PDF colours
   * are read from their process-wide authorities before the first await. */
  function createBatchJob({ pair = false, approving = false }: BatchJobOptions = {}): BatchExportJob & { planned: () => Promise<Output> } {
    if (busy.current) throw new Error(t("This label is already exporting. Wait for it to finish."));
    const errors = getValidationErrors?.() ?? [];
    if (errors.length) throw new Error(errors.join(" · "));
    const geometry = liveGeometry();
    const colors: PdfColors = { cmyk: cmykPdf, profile: activePrinterProfile };
    const snapshot = { art: pageArt(false), assets: planAssets() };
    reserve(pair ? "pdfs" : "pdf");
    let released = false;
    let output: Promise<Output> | undefined;
    const planned = () => output ??= queueBuild(() => planOutput(geometry, snapshot.assets)).catch(error => {
      output = undefined;
      throw error;
    });
    return {
      name: exportBase,
      planned,
      async approved() {
        const current = liveGeometry();
        if (released || current.dpi !== geometry.dpi || current.bleedIn !== geometry.bleedIn
          || cmykPdf !== colors.cmyk || activePrinterProfile !== colors.profile) return false;
        if (!getApprovalWarning || !currentApproval.current) return false;
        const settings = { ...geometry, cmykPdf: colors.cmyk, printerProfile: colors.profile };
        if (await getApprovalWarning(pair, settings)) return false;
        return currentApproval.current === getApprovalWarning
          || !await currentApproval.current(pair, settings);
      },
      async inspect() {
        const output = await planned();
        const names = new Map(drawLayers.map(layer => [layer.id, layer.name]));
        const issues = await preflightIssues(output);
        const blockers = issues.filter(issue => issue.severity === "error");
        if (blockers.length) throw new Error(blockers.map(describePrintPreflightIssue).join(" · "));
        const warnings = issues.map(issue => {
          const name = names.get(issue.layerIds[0]);
          return `${name ? `${name}: ` : ""}${describePrintPreflightIssue(issue)}`;
        });
        if (!approving) {
          const warning = await getApprovalWarning?.(pair, {
            ...geometry, cmykPdf: colors.cmyk, printerProfile: colors.profile,
          });
          if (warning) warnings.push(warning);
        }
        return warnings;
      },
      async *build(signal, completed) {
        signal.throwIfAborted();
        const ready = await planned();
        signal.throwIfAborted();
        const inputs = await queueBuild(() => pdfInputs(geometry, colors, snapshot, { output: ready, skipReview: true }));
        signal.throwIfAborted();
        if (!pair) {
          if (completed?.has(".pdf")) return;
          const bytes = await queueBuild(() => combinedPdf(inputs, "print"));
          signal.throwIfAborted();
          yield { suffix: ".pdf", bytes };
          return;
        }
        if (!completed?.has(".pdf")) {
          const bytes = await queueBuild(() => inputs.build("art"));
          signal.throwIfAborted();
          yield { suffix: ".pdf", bytes };
        }
        signal.throwIfAborted();
        if (!completed?.has("-mask.pdf")) {
          const mask = await queueBuild(() => inputs.build("mask"));
          signal.throwIfAborted();
          yield { suffix: "-mask.pdf", bytes: mask };
        }
      },
      release() {
        if (released) return;
        released = true;
        output = undefined;
        release();
      },
    };
  }

  function exportAi(request: ExportRequest = {}) {
    return exportCombined("ai", request);
  }

  /** Build one combined print PDF by default; the retained pair is explicit. */
  async function buildFull(request: ExportRequest = {}, kind: "print" | "pair" = "print") {
    if (kind === "print") return exportCombined("pdf", request);
    await exportPair("pdf", request, async (geometry, colors, snapshot) => {
      const { build } = await pdfInputs(geometry, colors, snapshot, { pair: true });
      const art = await build("art");
      return [art, await build("mask")];
    });
  }

  function exportPdfPlate(mode: "art" | "mask", request: ExportRequest = {}) {
    return exportSingle("pdf", mode, request, async (geometry, colors, snapshot) => (await pdfInputs(geometry, colors, snapshot)).build(mode));
  }

  /** Everything a PSD build needs, gathered on the main thread: the plan,
   *  ag-psd's decoded pixels, and both plates flattened (flattenPlates). Each
   *  image decodes once, for both uses (#723). Each build then runs in its own
   *  worker (#415), which gets the run's `geometry` with the job. */
  async function psdInputs(geometry: Geometry, snapshot: ExportSnapshot, pair = false) {
    const [{ buildPsdOffThread }, output] = await Promise.all([
      import("@/psd/offThread"), planOutput(geometry, snapshot.assets),
    ]);
    const { plan, images, fonts, fontFamilies } = await exportPlan(output, false, pair);
    const { art } = snapshot;
    // The flattened plates draw with the preview's registered faces.
    await loadLabelFaces(family, Object.keys(fontFamilies ?? {}) as FontFamilyId[]);
    const bitmaps: Record<string, ImageBitmap> = {};
    try {
      for (const [id, image] of Object.entries({ ...images, ...pageImages(art) }))
        if (image.kind !== "svg") bitmaps[id] = await createImageBitmap(new Blob([image.bytes as BlobPart]));
      // Flatten before allocating natural-size RGBA copies. Then retire each
      // native bitmap as its pixels are read, rather than holding both sets.
      const plates = flattenPlates(plan, bitmaps, labelFontCss(family), geometry);
      const pixels: Record<string, Rgba> = {};
      for (const [id, bitmap] of Object.entries(bitmaps)) {
        pixels[id] = bitmapPixels(bitmap);
        bitmap.close();
        delete bitmaps[id];
      }
      const assets: PsdAssets = { fonts, fontFamily: family, importedFamilies: importedFamilies(), images: pixels };
      const build = (mode: "art" | "mask", opts: PsdOpts, transfer?: ArrayBuffer[]) =>
        buildPsdOffThread({ items: plan, assets, mode, geometry, opts: { layers: drawLayers, ...opts } }, transfer);
      return { plates, pixels, build };
    } finally {
      releasePreviewLayers({ images: bitmaps });
      for (const bitmap of Object.values(bitmaps)) bitmap.close();
    }
  }

  /** The one-file print PSD: the art layers with the White Ink plate as a
   *  spot channel. The mask plate's red channel is the ink, as the print
   *  PDF reads it (embedWhiteInkMask): blue R=0 is full ink, white R=255 a
   *  knockout — already Photoshop's spot storage (0 = 100% ink). Without a
   *  canvas there is no White Ink to add, so it fails rather than save a
   *  print file without it. This job is the only reader of its pixels, so
   *  they transfer to the worker instead of copying (#723). */
  async function printPsd(geometry: Geometry, snapshot: ExportSnapshot): Promise<Uint8Array> {
    const { plates, pixels, build } = await psdInputs(geometry, snapshot);
    if (!plates) throw new Error(t("No canvas to draw the White Ink plate."));
    const buffers = [...Object.values(pixels), plates.art, plates.mask].map(({ data }) => data.buffer as ArrayBuffer);
    return build("art", { composite: plates.art, whiteInk: plates.mask }, buffers);
  }

  /** Layered Photoshop files, built full-resolution on demand like the PDFs:
   *  one print PSD by default, or the art + mask pair. Saved like the PDFs
   *  (see buildFull). */
  async function exportPsd(request: ExportRequest = {}, kind: "print" | "pair" = "print") {
    if (kind === "print") return exportSingle("psd", "print", request, (geometry, _colors, snapshot) => printPsd(geometry, snapshot));
    await exportPair("psd", request, async (geometry, _colors, snapshot) => {
      const { plates, pixels, build } = await psdInputs(geometry, snapshot, true); // no canvas: ag-psd's black previews
      // Only source pixels are shared. Each composite moves to its own job,
      // and the final job takes the sources after the first worker retires.
      const art = await build("art", { composite: plates?.art }, plates ? [plates.art.data.buffer as ArrayBuffer] : []);
      const buffers = Object.values(pixels).map(({ data }) => data.buffer as ArrayBuffer);
      if (plates) buffers.push(plates.mask.data.buffer as ArrayBuffer);
      return [art, await build("mask", { composite: plates?.mask }, buffers)];
    });
  }

  return {
    exporting, checking, checkPrint, exportStale, forgetExportPaths,
    buildFull, exportPdfPlate, exportPsd, exportAi, exportPackage, createBatchJob,
  };
}
