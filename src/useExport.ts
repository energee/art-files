// useExport.ts — the editor's full-resolution exports, split out of App.tsx
// (#416): the print PDF, Illustrator file and PSD (White Ink inside) or, with two-file export,
// the art + mask pairs, built on demand from the same layers the preview draws,
// the export-in-flight state, the toast that reports each export's result
// (saved, left half-saved, failed, or saved beside a stale mask — a cancel
// reports nothing), and where this tab's desktop exports were last written (so
// a repeat export needs no dialog).
import { useEffect, useId, useRef, useState } from "react";
import { exportBegan, exportEnded } from "@/exportsRunning";
import { activePrinterProfile, cmykPdf, type RenderSettings } from "@/settings";
import { readPrinterProfile } from "@/printerProfiles";
import { nativeExists, saveThrough, type FileTarget } from "@/files";
import { baseName, errMsg } from "@/lib/utils";
import { notify } from "@/notify";
import { revealAction } from "@/reveal";
import { t } from "@/i18n";
import { prepareRasterTints, type RasterTint } from "@/exportRasters";
import { PAGE_ART_ID, type Layer } from "@/model/layers";
import { planLayers, type PlacedLayer } from "@/planLayers";
import { MissingGlyphError, type PlanAssets } from "@/plan";
import { importedFamilies, labelFontCss, loadFonts, loadLabelFaces } from "@/fonts";
import { drawPlate } from "@/canvas/draw";
import { liveGeometry, PSD_DOC, withGeometry, type Geometry } from "@/layout";
import { usedFontFamilies, type FontFamilyId } from "@/fontCatalog";
// The builders are imported dynamically at export time (pdfInputs, psdInputs,
// which run them in workers) so they stay out of the initial bundle; only
// their types are needed up front.
import type { Assets, CollabImage } from "@/pdf/build";
import type { PdfJob } from "@/pdf/offThread";
import type { PsdAssets, PsdOpts } from "@/psd/build";
import { bitmapPixels, rasterPixelsNatural, saveBytes, tintedPng, type CustomFile } from "@/assets/io";

/** `path` with its extension (if any) replaced by `suffix`: the one rule for
 *  every export name derived from a .label or an art file. */
const withSuffix = (path: string, suffix: string) => path.replace(/(\.[^./\\]+)?$/, suffix);
/** Where an export pair's mask sits beside its art file: `<stem>-mask.<ext>`. */
const maskBeside = (path: string, extension: string) => withSuffix(path, `-mask.${extension}`);
/** The toast id of export run number `run` in the editor whose id prefix is `base`. */
const runToastId = (base: string, run: number) => `${base}:${run}`;
/** The desktop path a save wrote to; browser saves have a handle or none. */
const pathOf = (target: FileTarget | undefined) => target && "path" in target ? target.path : undefined;

/** The texture/mask bytes for a build (useLabelArt.ts pageArt): absent when the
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
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    const flat = (mode: "art" | "mask"): FlatPlate => {
      ctx.resetTransform();
      ctx.clearRect(0, 0, w, h);
      drawPlate(ctx, plan, { images: bitmaps }, mode, fontCss);
      const { data, width, height } = ctx.getImageData(0, 0, w, h);
      return { data, width, height };
    };
    return { art: flat("art"), mask: flat("mask") };
  });
}

type ExportInputs = {
  /** The layers that draw — what the preview plans from, and so the exports. */
  drawLayers: Layer[];
  /** The master's font family (fontCatalog fontFamilyOf). */
  family: FontFamilyId;
  /** The image assets the document still names (useLabelArt.ts liveImages). */
  liveImages: Record<string, CustomFile>;
  /** The planner's asset descriptors (useLabelArt.ts planAssetsOf). */
  planAssets: () => PlanAssets;
  pageArt: (preview: boolean) => PageArt;
  /** The document title the PDFs carry, and the base of every file name. */
  title: string;
  exportBase: string;
  /** What a warning's Export again does: run the menu's own "Export … As…" pair
   *  command for `format`, so the export gate and the label's current state
   *  are the menu's, not this hook's. */
  exportAgain: (format: "pdf" | "psd") => void;
  onMissingGlyph?: (id: string, characters: string) => void;
};

/** Where an export writes. `labelPath` is the tab's bound .label (desktop
 *  only): a first export's dialog opens beside it, under its name. `ask`
 *  (Export … As…) opens the dialog even when a file is remembered. */
type ExportRequest = { labelPath?: string | null; ask?: boolean };
type PdfColors = { cmyk: boolean; profile?: RenderSettings["printerProfile"] };
const FORMATS = {
  pdf: { type: "application/pdf", key: "printPdf" },
  psd: { type: "image/vnd.adobe.photoshop", key: "printPsd" },
  ai: { type: "application/illustrator", key: "printAi" },
} as const;
type ExportFormat = keyof typeof FORMATS;

export function useExport({
  drawLayers, family, liveImages, planAssets, pageArt, title, exportBase, exportAgain, onMissingGlyph,
}: ExportInputs) {
  // The export in flight, if any: it blurs the preview under a note naming
  // the files being built (#401), and blocks a second export.
  /** What is building, for the overlay: one file ("pdf") or a pair ("pdfs"). */
  const [exporting, setExporting] = useState<ExportFormat | "pdfs" | "psds" | null>(null);
  // Each export run reports under its own toast id (runToastId), and a new run
  // dismisses only the previous run's. Sonner keeps a dismissed id for ~250 ms
  // and folds a toast shown under it into the dying one (useOwnedToast.ts makes
  // the same split), so a repeat export that failed quickly would lose its
  // error if runs shared an id. All of a run's toasts (saved, then the stale
  // mask warning that replaces it) share its id, so they replace each other
  // instead of stacking. Nothing else dismisses a run's toast (an edit leaves
  // it up) but closing the tab. Results are events, shown whichever tab is in
  // front.
  const toastBase = `${useId()}:export`;
  // exportFresh goes false on any edit (#400), so an export that an edit
  // overlapped confirms nothing: its files hold the label as it was when the
  // export began. Output settings live outside the document, so the run
  // compares its snapshot with the live values before confirming a save.
  const exportFresh = useRef(false);
  // Bumped by every export start, so a slow check from an older export can't
  // replace a newer export's toast.
  const exportRun = useRef(0);
  const exportStale = () => { exportFresh.current = false; };
  /** Snapshot live settings before the first await, even for Export again
   *  from a hidden tab whose render props are frozen (#688, #691). */
  function startRun(format: ExportFormat, maskOnly = false) {
    notify.dismiss(runToastId(toastBase, exportRun.current));
    exportFresh.current = true;
    exportRun.current++;
    const geometry = liveGeometry();
    const colors: PdfColors = {
      cmyk: format !== "psd" && cmykPdf,
      profile: format !== "psd" && !maskOnly ? activePrinterProfile : undefined,
    };
    const isCurrent = () => {
      const live = liveGeometry();
      return !closed.current && exportFresh.current && live.bleedIn === geometry.bleedIn && live.dpi === geometry.dpi
        && (format === "psd" || (colors.cmyk === cmykPdf
          && (maskOnly || colors.profile?.id === activePrinterProfile?.id)));
    };
    return { toastId: runToastId(toastBase, exportRun.current), geometry, colors, isCurrent };
  }
  // A closed tab's export toasts go with it, and none offers Export again for a
  // label that no longer exists (see closed.current in exportPair).
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the run in flight when the tab closes is the one to dismiss, so the ref is read at cleanup time on purpose
      notify.dismiss(runToastId(toastBase, exportRun.current));
    };
  }, [toastBase]);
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
  async function saveVia(bytes: Uint8Array, name: string, extension: ExportFormat, target?: FileTarget) {
    const { type } = FORMATS[extension];
    const description = t("{{format}} file", { format: extension.toUpperCase() });
    return await saveThrough(bytes, {
      name, type, target, filter: { name: description, extensions: [extension] },
      types: [{ description, accept: { [type]: [`.${extension}`] } }],
    }, saveBytes);
  }

  /** Original images plus each placed source/fill pair's embed bytes.
   *  Tinting belongs to a layer, never to its shared upload. The preview
   *  instead tints the original bitmap at draw time (#414). */
  async function imageAssets(tints: RasterTint[]): Promise<Record<string, CollabImage>> {
    const out: Record<string, CollabImage> = {};
    for (const [id, c] of Object.entries(liveImages)) out[id] = c.image;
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
  async function exportPlan(geometry: Geometry): Promise<{ plan: PlacedLayer[]; images: Record<string, CollabImage>; fontFamilies: Assets["fontFamilies"] }> {
    const [{ pdfMeasureFace }, loaded] = await Promise.all([
      import("@/pdf/build"),
      Promise.all(usedFontFamilies(family, drawLayers).map(async (id) => [id, await loadFonts(id)] as const)),
    ]);
    const packs = Object.fromEntries(loaded) as Record<FontFamilyId, Assets["fonts"]>;
    const measure = await pdfMeasureFace(packs, family);
    const { plan, tints } = prepareRasterTints(
      withGeometry(geometry, () => planLayers(drawLayers, measure, planAssets(), { output: true })),
    );
    const families = new Set(plan.flatMap((run) => run.kind === "text" && run.fontFamily ? [run.fontFamily] : []));
    const fontFamilies = Object.fromEntries([...families].map((id) => [id, packs[id]]));
    return { plan, images: await imageAssets(tints), fontFamilies };
  }

  const exportRunning = useRef(false);
  async function exportPair(
    extension: "pdf" | "psd", { labelPath, ask }: ExportRequest,
    build: (geometry: Geometry, colors: PdfColors) => Promise<[art: Uint8Array, mask: Uint8Array]>,
  ) {
    if (exportRunning.current) return;
    exportRunning.current = true;
    setExporting(`${extension}s`);
    const { toastId, geometry, colors, isCurrent } = startRun(extension);
    const paths = destinations(labelPath);
    // What the dialog suggests when no destination is remembered. It is also
    // the file an error is blamed on until the first save starts (a failed build).
    const defaultName = labelPath != null ? withSuffix(labelPath, `.${extension}`) : `${exportBase}.${extension}`;
    const saved: string[] = [];
    let pending = defaultName;
    exportBegan(); // a quit waits for it, even once this tab is closed (#765)
    let failed = false;
    try {
      const pair = await build(geometry, colors);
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
        const result = await saveVia(bytes, pending, extension, target ? { path: target } : undefined);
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
    } catch (error) {
      failed = true;
      notify.error(t("Couldn't save {{file}}", { file: baseName(pending) }), {
        id: toastId,
        description: saved.length ? `${t("Saved {{files}}.", { files: saved.join(", ") })} ${errMsg(error)}` : errMsg(error),
      });
    } finally {
      exportRunning.current = false;
      setExporting(null);
      exportEnded(failed);
    }
  }

  /** Everything a PDF build needs, gathered on the main thread: the plan and
   *  the file's assets. `build` runs one PDF in its own worker (#713), which
   *  gets the run's `geometry` in the assets. */
  async function pdfInputs(geometry: Geometry, { cmyk, profile }: PdfColors) {
    const art = pageArt(false);
    const [printerProfile, { buildPdfOffThread }, { plan, images, fontFamilies }, fonts] = await Promise.all([
      profile && readPrinterProfile(profile),
      import("@/pdf/offThread"), exportPlan(geometry), loadFonts(family),
    ]);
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
    build: (geometry: Geometry, colors: PdfColors) => Promise<Uint8Array>,
  ) {
    if (exportRunning.current) return;
    exportRunning.current = true;
    setExporting(format);
    const { toastId, geometry, colors, isCurrent } = startRun(format, mode === "mask");
    const labelPath = request.labelPath ?? null;
    const { key } = FORMATS[format];
    const paths = mode === "print" ? destinations(labelPath) : undefined;
    const remembered = paths?.[key];
    const suffix = `${mode === "mask" ? "-mask" : ""}.${format}`;
    const name = remembered ?? (labelPath != null ? withSuffix(labelPath, suffix) : `${exportBase}${suffix}`);
    exportBegan(); // a quit waits for it, even once this tab is closed (#765)
    let failed = false;
    try {
      const target = !request.ask && remembered ? { path: remembered } : undefined;
      const result = await saveVia(await build(geometry, colors), name, format, target);
      if (!result) return; // a cancel is the user's own choice: nothing to report
      const path = pathOf(result.target);
      if (isCurrent()) notify.success(t("Saved {{files}}", { files: baseName(result.name) }), {
        id: toastId, action: revealAction(path),
      });
      if (paths && path) {
        paths[key] = path;
        if (format === "pdf") void warnIfStaleMask(path, result.name);
      }
    } catch (error) {
      failed = true;
      if (format === "ai" && error instanceof MissingGlyphError && error.layerId && onMissingGlyph) {
        if (isCurrent()) onMissingGlyph(error.layerId, error.characters);
        return;
      }
      notify.error(t("Couldn't save {{file}}", { file: baseName(name) }), { id: toastId, description: errMsg(error) });
    } finally {
      exportRunning.current = false;
      setExporting(null);
      exportEnded(failed);
    }
  }

  /** The print PDF carries the white ink, so an older pair's `-mask.pdf`
   *  beside it would reach the printer as a second plate: turn the saved toast
   *  into a warning that offers to reveal the old mask. Never deletes it. Runs
   *  after the export has finished, so a slow volume can't hold the export
   *  open; a failed check (a scope refusal, say) still reaches UncaughtErrors.
   *  Not held back by an edit (#400): the old mask is stale whatever was edited,
   *  so the warning comes even when the Saved confirmation was withheld. */
  async function warnIfStaleMask(pdfPath: string, file: string) {
    const run = exportRun.current;
    const mask = maskBeside(pdfPath, "pdf");
    const stale = await nativeExists(mask).catch((error: unknown) => { void Promise.reject(error); return false; });
    if (!stale || run !== exportRun.current) return;
    notify.warning(t("Saved {{file}}", { file: baseName(file) }), {
      id: runToastId(toastBase, run),
      description: t("Don't send the old {{mask}} with it. This PDF already has the white ink.", { mask: baseName(mask) }),
      action: revealAction(mask),
    });
  }

  /** Illustrator outlines the same combined artwork that the print PDF draws. */
  function exportCombined(format: "pdf" | "ai", request: ExportRequest) {
    const plate = format === "ai" ? "ai" : "print";
    return exportSingle(format, "print", request, async (geometry, colors) => {
      const { art, assets, build } = await pdfInputs(geometry, colors);
      if (art.maskPng) {
        const pixels = await rasterPixelsNatural(art.maskPng);
        assets.maskPixels = {
          data: new Uint8ClampedArray(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength),
          width: pixels.width,
          height: pixels.height,
        };
        // Only this job reads the mask pixels, so they move to the worker
        // rather than copy (#780). The pair below must copy: two jobs share it.
        return build(plate, [pixels.data.buffer as ArrayBuffer]);
      }
      return build(plate);
    });
  }

  function exportAi(request: ExportRequest = {}) {
    return exportCombined("ai", request);
  }

  /** Build one combined print PDF by default; the retained pair is explicit. */
  async function buildFull(request: ExportRequest = {}, kind: "print" | "pair" = "print") {
    if (kind === "print") return exportCombined("pdf", request);
    await exportPair("pdf", request, async (geometry, colors) => {
      const { build } = await pdfInputs(geometry, colors);
      return await Promise.all([build("art"), build("mask")]);
    });
  }

  function exportPdfPlate(mode: "art" | "mask", request: ExportRequest = {}) {
    return exportSingle("pdf", mode, request, async (geometry, colors) => (await pdfInputs(geometry, colors)).build(mode));
  }

  /** Everything a PSD build needs, gathered on the main thread: the plan,
   *  ag-psd's decoded pixels, and both plates flattened (flattenPlates). Each
   *  image decodes once, for both uses (#723). Each build then runs in its own
   *  worker (#415), which gets the run's `geometry` with the job. */
  async function psdInputs(geometry: Geometry) {
    const [{ buildPsdOffThread }, fonts, { plan, images, fontFamilies }] = await Promise.all([
      import("@/psd/offThread"), loadFonts(family), exportPlan(geometry),
    ]);
    const art = pageArt(false);
    // The flattened plates draw with the preview's registered faces.
    await loadLabelFaces(family, Object.keys(fontFamilies ?? {}) as FontFamilyId[]);
    const bitmaps: Record<string, ImageBitmap> = {};
    try {
      for (const [id, image] of Object.entries({ ...images, ...pageImages(art) }))
        if (image.kind !== "svg") bitmaps[id] = await createImageBitmap(new Blob([image.bytes as BlobPart]));
      const pixels = Object.fromEntries(Object.entries(bitmaps).map(([id, bmp]) => [id, bitmapPixels(bmp)]));
      const plates = flattenPlates(plan, bitmaps, labelFontCss(family), geometry);
      const assets: PsdAssets = { fonts, fontFamily: family, importedFamilies: importedFamilies(), images: pixels };
      const build = (mode: "art" | "mask", opts: PsdOpts, transfer?: ArrayBuffer[]) =>
        buildPsdOffThread({ items: plan, assets, mode, geometry, opts: { layers: drawLayers, ...opts } }, transfer);
      return { plates, pixels, build };
    } finally {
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
  async function printPsd(geometry: Geometry): Promise<Uint8Array> {
    const { plates, pixels, build } = await psdInputs(geometry);
    if (!plates) throw new Error(t("No canvas to draw the White Ink plate."));
    const buffers = [...Object.values(pixels), plates.art, plates.mask].map(({ data }) => data.buffer as ArrayBuffer);
    return build("art", { composite: plates.art, whiteInk: plates.mask }, buffers);
  }

  /** Layered Photoshop files, built full-resolution on demand like the PDFs:
   *  one print PSD by default, or the art + mask pair. Saved like the PDFs
   *  (see buildFull). */
  async function exportPsd(request: ExportRequest = {}, kind: "print" | "pair" = "print") {
    if (kind === "print") return exportSingle("psd", "print", request, printPsd);
    await exportPair("psd", request, async (geometry) => {
      const { plates, build } = await psdInputs(geometry); // no canvas: ag-psd's black previews
      return await Promise.all([build("art", { composite: plates?.art }), build("mask", { composite: plates?.mask })]);
    });
  }

  return {
    exporting, exportStale, forgetExportPaths,
    buildFull, exportPdfPlate, exportPsd, exportAi,
  };
}
export type LabelExport = ReturnType<typeof useExport>;
