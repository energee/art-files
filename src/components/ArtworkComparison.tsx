import { useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ZoomInIcon, ZoomOutIcon } from "lucide-react";
import type { ApprovalSettings } from "@/artworkApproval";
import type { BatchDocumentHandle, BatchExportJob } from "@/batchExport";
import { buildProofOutput, PROCESS_INKS, proofInspectionRegion, waitForProofStep, type ProofDifference, type ProofInspection, type ProofPage, type ProofPlate, type ProofRaster, type ProofRegion, type ProofViews } from "@/artworkComparison";
import { ProofDetail } from "./ProofDetail";
import { PORTABLE_PROJECT_CAP } from "@/portableZip";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ComparisonViewport, constrainComparisonNavigation, fittedComparison, type ComparisonLayout, type ComparisonNavigation } from "./ComparisonViewport";
import { nativeLinkInfo, openThrough, readTarget, type FileTarget } from "@/files";
import { useCachedT } from "@/i18n";
import { cn, errMsg } from "@/lib/utils";
import type { PrintApproval } from "@/model/layers";
import { COARSE, useMedia } from "@/usePhoneLayout";

interface Props {
  approval: PrintApproval;
  settings: ApprovalSettings & { twoFilePdfExport: boolean };
  source: unknown;
  createJob: BatchDocumentHandle["createBatchJob"];
  blocked: string;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
}
type Comparison = { source: unknown; name: string; plates: ProofPlate[]; warnings: string[]; settings: Props["settings"] };

function ProofCanvas({ raster, label, description, frame }: {
  raster: ProofRaster | ProofDifference;
  label: string;
  description?: string;
  frame?: Pick<ProofRaster, "width" | "height">;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = frame?.width ?? raster.width;
    canvas.height = frame?.height ?? raster.height;
    canvas.getContext("2d")?.putImageData(new ImageData(raster.data as Uint8ClampedArray<ArrayBuffer>, raster.width, raster.height), 0, 0);
    return () => { canvas.width = canvas.height = 0; };
  }, [raster, frame]);
  return <canvas ref={ref} role="img" aria-label={label} aria-describedby={description} className="size-full object-contain" />;
}

function ComparisonPlate({ plate, layout, navigation, onNavigate }: {
  plate: ProofPlate;
  layout: ComparisonLayout;
  navigation: ComparisonNavigation;
  onNavigate: Dispatch<SetStateAction<ComparisonNavigation>>;
}) {
  const t = useCachedT();
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const [viewportAspect, setViewportAspect] = useState(1.6);
  const [inspection, setInspection] = useState<ProofInspection>("art");
  useEffect(() => {
    const viewport = section.current!.querySelector<HTMLElement>("[data-comparison-viewport]");
    if (!viewport) return;
    const measure = () => { if (viewport.clientHeight && viewport.clientWidth) setViewportAspect(viewport.clientWidth / viewport.clientHeight); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [layout, inspection]);
  const pageAspect = plate.difference.width / plate.difference.height;
  const fit = { width: Math.min(1, pageAspect / viewportAspect), height: Math.min(1, viewportAspect / pageAspect) };
  const [wipe, setWipe] = useState(50);
  const [highResolution, setHighResolution] = useState(true);
  const [detail, setDetail] = useState<{ key: string; views: ProofViews; region: ProofRegion }>();
  const [detailError, setDetailError] = useState<{ key: string; message: string }>();
  const detailKey = `${inspection}:${navigation.zoom}:${navigation.x}:${navigation.y}:${viewportAspect}`;
  const visibleRegion = proofInspectionRegion(navigation, fit);
  useEffect(() => {
    if (!plate.inspect || navigation.zoom <= 1 || !highResolution) return;
    const region = proofInspectionRegion(navigation, {
      width: Math.min(1, pageAspect / viewportAspect), height: Math.min(1, viewportAspect / pageAspect),
    });
    if (!region) return;
    const controller = new AbortController();
    // Pan/pinch can generate many events. Retire the previous worker at once,
    // then rasterize only the settled visible region, never a giant full page.
    const timer = setTimeout(() => {
      void plate.inspect!(inspection, region, controller.signal).then(views => {
        if (!controller.signal.aborted) { setDetail({ key: detailKey, views, region }); setDetailError(undefined); }
      }, error => {
        if (!controller.signal.aborted) setDetailError({ key: detailKey, message: errMsg(error) });
      });
    }, 140);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [plate, inspection, navigation, detailKey, highResolution, pageAspect, viewportAspect]);
  const isolated = inspection === "white" && plate.whiteInk;
  const process = inspection !== "art" && inspection !== "white" ? plate.process?.[inspection] : undefined;
  const selected = isolated || process || plate;
  const { before, after, difference } = selected;
  const activeDetail = highResolution && detail?.key === detailKey ? detail : undefined;
  const incomplete = !!process && !!(plate.unavailable?.before || plate.unavailable?.after);
  const kind = plate.kind === "art" ? t("Art PDF") : t("Mask PDF");
  const view = isolated ? t("White Ink content") : process ? t(inspection) : kind;
  const transform = `translate(${navigation.x * 100}%, ${navigation.y * 100}%) scale(${navigation.zoom})`;
  const summary = incomplete ? t("Process plates cannot be compared because one source is unavailable.") : difference.changed
    ? t("{{count}} changed preview pixels ({{percent}}%).", { count: difference.changed.toLocaleString(), percent: (100 * difference.changed / (difference.width * difference.height)).toFixed(2) })
    : t("No changed preview pixels. Print settings and separations still need review.");
  const bounds = difference.bounds;
  const viewportSize = layout === "side" ? "w-full aspect-[8/5] max-h-[40dvh]" : "h-[min(50dvh,480px)]";
  function page(page: ProofPage | undefined, label: string, overlay = false) {
    return <figure aria-hidden={layout === "wipe" && !overlay ? true : undefined}
      className={cn("flex min-w-0 flex-col gap-2", layout === "wipe" && "col-start-1 row-start-1", layout === "wipe" && !overlay && "pointer-events-none")}>
      <figcaption className={cn("font-medium", layout === "wipe" && !overlay && "invisible")}>{overlay ? `${t("Approved proof")} / ${t("Current output")}` : label}</figcaption>
      <ComparisonViewport navigation={navigation} onNavigate={onNavigate} label={`${view}: ${label}`} description={id}
        tabIndex={layout === "wipe" && !overlay ? -1 : 0}
        className={cn(viewportSize, overlay ? "bg-transparent" : "bg-muted")}
        wipe={overlay ? wipe : undefined} onWipe={setWipe}>
        <div className="absolute inset-0" style={{ clipPath: overlay ? `inset(0 0 0 ${wipe}%)` : undefined }}>
          <div className="absolute inset-0 bg-muted" style={{ transform }}>
            {page ? <ProofCanvas raster={page.raster} frame={difference} label={`${view}: ${label}`} />
              : <p className="p-3 text-sm text-muted-foreground">{process ? t("Process plate source unavailable.") : isolated ? t("No isolated White Ink content in this output.") : t("This output has no separate mask PDF.")}</p>}
            {activeDetail && (overlay || label === t("Current output") ? activeDetail.views.after : activeDetail.views.before)?.raster
              && <ProofDetail raster={(overlay || label === t("Current output") ? activeDetail.views.after : activeDetail.views.before)!.raster}
                region={activeDetail.region} frame={difference} tileFrame={activeDetail.views.frame ?? activeDetail.views.difference}
                label={`${view}: ${label}: ${t("High-resolution region")}`} />}
          </div>
        </div>
      </ComparisonViewport>
      {page && layout === "side" && <p className="text-xs text-muted-foreground">{t("{{width}} × {{height}} in", { width: (page.widthPt / 72).toFixed(3), height: (page.heightPt / 72).toFixed(3) })}</p>}
    </figure>;
  }
  return <section ref={section} className="flex min-w-0 flex-col gap-3" aria-label={kind}>
    <h3 className="font-medium">{kind}</h3>
    {(plate.whiteInk || Object.keys(plate.process ?? {}).length > 0) && <ToggleGroup variant="outline" size="sm" className="max-w-full flex-wrap" value={[inspection]} aria-label={t("Proof inspection")}
      onValueChange={values => {
        const value = values[0];
        if (value === "art" || value === "white" || value === "Cyan" || value === "Magenta" || value === "Yellow" || value === "Black") setInspection(value);
      }}>
      <ToggleGroupItem value="art">{t("Process artwork")}</ToggleGroupItem>
      {PROCESS_INKS.map(ink => plate.process?.[ink] && <ToggleGroupItem key={ink} value={ink}>{t(ink)}</ToggleGroupItem>)}
      {plate.whiteInk && <ToggleGroupItem value="white">{t("White Ink content")}</ToggleGroupItem>}
    </ToggleGroup>}
    {plate.unavailable?.before && <p className="text-xs text-muted-foreground">{plate.unavailable.before === "rgb"
      ? t("Approved proof: no CMYK plate source. RGB is not converted into separations.")
      : t("Approved proof: process plates unavailable for unsupported PDF color, overprint or transparency semantics.")}</p>}
    {plate.unavailable?.after && <p className="text-xs text-muted-foreground">{plate.unavailable.after === "rgb"
      ? t("Current output: no CMYK plate source. RGB is not converted into separations.")
      : t("Current output: process plates unavailable for unsupported PDF color, overprint or transparency semantics.")}</p>}
    {plate.inspect && <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={!difference.bounds || incomplete} onClick={() => {
        const bounds = difference.bounds!;
        const zoom = Math.min(8, Math.max(1, Math.min(difference.width / ((bounds.right - bounds.left) * fit.width), difference.height / ((bounds.bottom - bounds.top) * fit.height)) * 0.85));
        onNavigate(constrainComparisonNavigation({ zoom, x: zoom * fit.width * (0.5 - (bounds.left + bounds.right) / (2 * difference.width)), y: zoom * fit.height * (0.5 - (bounds.top + bounds.bottom) / (2 * difference.height)) }));
      }}>{t("Inspect changed region")}</Button>
      {navigation.zoom > 1 && <Button variant="outline" size="sm" aria-pressed={highResolution}
        onClick={() => { setHighResolution(value => !value); setDetail(undefined); setDetailError(undefined); }}>
        {highResolution ? t("Cancel high-resolution inspection") : t("Resume high-resolution inspection")}
      </Button>}
    </div>}
    {before && after && (before.widthPt !== after.widthPt || before.heightPt !== after.heightPt)
      && <p role="status" className="text-sm">{t("Page size changed. Pages share a physical scale and top-left origin; they are not stretched.")}</p>}
    <div className={cn("grid min-w-0 gap-4", layout === "side" ? "grid-cols-1 @md:grid-cols-3" : "grid-cols-1")}>
      {layout !== "difference" && page(before, t("Approved proof"))}
      {layout !== "difference" && page(after, t("Current output"), layout === "wipe")}
      {layout !== "wipe" && !incomplete && <figure className="flex min-w-0 flex-col gap-2">
        <figcaption className="font-medium">{t("Highlighted differences")}</figcaption>
        <ComparisonViewport navigation={navigation} onNavigate={onNavigate} label={`${view}: ${t("Highlighted differences")}`} description={id}
          className={cn(viewportSize, "bg-muted")}>
          <div className="absolute inset-0" style={{ transform }}>
            <ProofCanvas raster={difference} label={`${view}: ${t("Highlighted differences")}`} description={id} />
            {activeDetail && <ProofDetail raster={activeDetail.views.difference} region={activeDetail.region}
              frame={difference} tileFrame={activeDetail.views.frame ?? activeDetail.views.difference}
              label={`${view}: ${t("Highlighted differences")}: ${t("High-resolution region")}`} />}
          </div>
        </ComparisonViewport>
      </figure>}
    </div>
    {layout === "wipe" && <label className="flex flex-wrap items-center gap-3 text-xs">{t("Wipe position")}
      <input className="min-h-11 min-w-0 flex-1 accent-primary" type="range" min="0" max="100" value={wipe}
        aria-label={`${view}: ${t("Wipe position")}`}
        aria-valuetext={`${t("Approved proof")} ${Math.round(wipe)}% / ${t("Current output")} ${Math.round(100 - wipe)}%`}
        onChange={event => setWipe(Number(event.target.value))} />
    </label>}
    <div id={id} className="flex flex-col gap-1 text-sm" role="status">
      <p>{summary}</p>
      {bounds && !incomplete && <p>{t("Changed region: x {{left}}–{{right}}, y {{top}}–{{bottom}} preview pixels from the top left.", bounds)}</p>}
      {plate.inspect && visibleRegion && navigation.zoom > 1 && highResolution && !incomplete && detailError?.key !== detailKey && <p>{activeDetail
        ? t("Region: {{count}} changed high-resolution pixels. Detail is rendered from the PDF, up to 1400 pixels per region.", { count: activeDetail.views.difference.changed.toLocaleString() })
        : t("Rendering high-resolution region…")}</p>}
      {detailError?.key === detailKey && <p role="alert">{detailError.message}</p>}
      <p className="text-xs text-muted-foreground">{t("Hatched highlights mark changed pixels, including added or removed page area.")}</p>
    </div>
  </section>;
}

function ComparisonResults({ plates }: { plates: ProofPlate[] }) {
  const t = useCachedT();
  const [layout, setLayout] = useState<ComparisonLayout>("side");
  const [navigation, setNavigation] = useState(fittedComparison);
  const controls = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // On a phone the results start below the fold. Bring the inspection
    // controls into view once, without scrolling again on pan or zoom.
    const group = controls.current!;
    group.querySelector("button")?.focus({ preventScroll: true });
    group.scrollIntoView({ block: "start" });
  }, []);
  return <div ref={controls} className="@container flex min-w-0 scroll-mt-4 flex-col gap-4">
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup variant="outline" size="sm" className="max-w-full flex-wrap" value={[layout]} aria-label={t("Comparison layout")}
        onValueChange={values => {
          const value = values[0];
          if (value === "side" || value === "difference" || value === "wipe") setLayout(value);
        }}>
        <ToggleGroupItem value="side">{t("Side by side")}</ToggleGroupItem>
        <ToggleGroupItem value="difference">{t("Highlighted differences")}</ToggleGroupItem>
        <ToggleGroupItem value="wipe">{t("Wipe")}</ToggleGroupItem>
      </ToggleGroup>
      <Button variant="outline" size="sm" aria-label={t("Zoom out")} disabled={navigation.zoom <= 1}
        onClick={() => setNavigation(value => constrainComparisonNavigation({ ...value, zoom: value.zoom / 1.5 }))}><ZoomOutIcon data-icon="inline-start" /></Button>
      <Button variant="outline" size="sm" aria-label={t("Zoom in")} disabled={navigation.zoom >= 8}
        onClick={() => setNavigation(value => constrainComparisonNavigation({ ...value, zoom: value.zoom * 1.5 }))}><ZoomInIcon data-icon="inline-start" /></Button>
      <Button variant="outline" size="sm" onClick={() => setNavigation(fittedComparison)}>{t("Fit comparison")}</Button>
      <span className="text-xs tabular-nums text-muted-foreground">{Math.round(navigation.zoom * 100)}%</span>
    </div>
    <p className="text-xs text-muted-foreground">{t("Drag to pan when zoomed. Pinch or Ctrl/⌘ + scroll to zoom. Arrow keys pan; +/− zoom; Home fits.")}</p>
    {plates.map(plate => <ComparisonPlate key={plate.kind} plate={plate} layout={layout} navigation={navigation} onNavigate={setNavigation} />)}
  </div>;
}

/** Results are scoped to the exact live inputs that produced the job. Closing,
 * changing settings/artwork, changing tabs or cancelling aborts and retires it. */
export function ArtworkComparison({ approval, settings, source, createJob, blocked, disabled, onBusy }: Props) {
  const t = useCachedT();
  const coarse = useMedia(COARSE);
  const input = useRef<HTMLInputElement>(null);
  const running = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<Comparison>();
  const [failure, setFailure] = useState<{ source: unknown; message: string }>();
  const current = result?.source === source ? result : undefined;
  const error = failure && failure.source === source ? failure.message : undefined;
  useEffect(() => {
    setResult(undefined);
    setFailure(undefined);
    return () => { running.current?.abort(); };
  }, [source]);
  useEffect(() => { onBusy(busy); return () => onBusy(false); }, [busy, onBusy]);
  const tooLarge = t("Choose an approved proof ZIP up to 256 MiB, with PDFs up to 128 MiB each.");

  async function readFile(file: File) {
    if (file.size > PORTABLE_PROJECT_CAP) throw new Error(tooLarge);
    return new Uint8Array(await file.arrayBuffer());
  }
  async function readPicked(target: FileTarget) {
    if ("handle" in target) return readFile(await target.handle.getFile());
    if ((await nativeLinkInfo(target.path)).size > PORTABLE_PROJECT_CAP) throw new Error(tooLarge);
    return (await readTarget(target)).bytes;
  }

  async function compare(controller: AbortController, read: () => Promise<Uint8Array>, name: string) {
    const { signal } = controller;
    let job: BatchExportJob | undefined;
    try {
      signal.throwIfAborted();
      // Freeze before the first read/import await. Never use approving:true.
      job = createJob({ pair: settings.twoFilePdfExport });
      const bytes = await waitForProofStep(read(), signal);
      signal.throwIfAborted();
      // Preserve the approval/export lazy boundary; PDF parsing is never part
      // of editor startup and is loaded only for an explicit comparison.
      const { readApprovedProof } = await waitForProofStep(import("@/artworkApproval"), signal);
      const approved = await waitForProofStep(readApprovedProof(bytes, approval, signal), signal);
      const warnings = await waitForProofStep(job.inspect(), signal);
      signal.throwIfAborted();
      const output = await waitForProofStep(buildProofOutput(job, settings.twoFilePdfExport, signal), signal);
      signal.throwIfAborted();
      // This lazy chunk contains PDF.js and its bundled offline worker.
      const { renderProofComparison } = await waitForProofStep(import("@/approvalPdf"), signal);
      signal.throwIfAborted();
      const plates = await waitForProofStep(renderProofComparison(approved, output, signal), signal);
      signal.throwIfAborted();
      setResult({ source, name, plates, warnings, settings });
    } catch (error) {
      if (!signal.aborted) setFailure({ source, message: errMsg(error) });
    } finally {
      job?.release();
      if (running.current === controller) { running.current = null; setBusy(false); setCancelling(false); }
    }
  }

  function begin() {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setCancelling(false);
    setFailure(undefined);
    setResult(undefined);
    return controller;
  }

  async function pick() {
    const controller = begin();
    if (!controller) return;
    try {
      const description = t("Saved approved proof ZIP");
      const target = await openThrough({
        filter: { name: description, extensions: ["zip"] },
        types: [{ description, accept: { "application/zip": [".zip"] } }],
      });
      if (controller.signal.aborted) return;
      if (target === undefined) input.current?.click();
      else if (target) {
        await compare(controller, () => readPicked(target), "path" in target ? target.path.split(/[\\/]/).pop()! : target.handle.name);
      }
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ source, message: errMsg(error) });
    } finally {
      if (running.current === controller) { running.current = null; setBusy(false); setCancelling(false); }
    }
  }

  return <section className="flex flex-col gap-4 rounded-lg border p-3" aria-label={t("Proof comparison")} aria-busy={busy}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-medium">{t("Proof comparison")}</h2>
      <Button variant="outline" disabled={disabled || busy || !!blocked} onClick={() => void pick()}>{t("Compare saved proof…")}</Button>
      {busy && <Button variant="outline" disabled={cancelling} onClick={() => { setCancelling(true); running.current?.abort(); }}>{t("Cancel comparison")}</Button>}
    </div>
    {!current && <>
      <p className="text-xs text-muted-foreground">{t("Choose the ZIP saved for this label's approval. Comparison does not approve, save or change the label.")}</p>
      <p className="text-xs text-muted-foreground">{t("ZIP metadata must match the label's saved approval. File hashes detect changed bytes, not the approver's identity.")}</p>
    </>}
    <p className="text-xs text-muted-foreground">{t("Overview up to 1400 pixels. Zoom renders the visible PDF region again for more detail. Screen inspection is not color accuracy, overprint simulation or press approval.")}</p>
    {busy && <p role="status">{cancelling ? t("Cancelling comparison…") : t("Comparing proof PDFs…")}</p>}
    {error && <p role="alert" className="text-sm text-destructive-text">{error}</p>}
    {current && <>
      <p className="wrap-anywhere text-sm">{current.name}</p>
      <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
        <p>{t("Approved settings: {{dpi}} dpi, {{bleed}} in bleed, {{color}}, {{mode}}.", { dpi: approval.dpi, bleed: approval.bleedIn, color: approval.cmyk ? "CMYK" : "RGB", mode: approval.pair ? t("Art and mask PDFs") : t("PDF with White Ink") })}</p>
        <p>{t("Current settings: {{dpi}} dpi, {{bleed}} in bleed, {{color}}, {{mode}}.", { dpi: current.settings.dpi, bleed: current.settings.bleedIn, color: current.settings.cmykPdf ? "CMYK" : "RGB", mode: current.settings.twoFilePdfExport ? t("Art and mask PDFs") : t("PDF with White Ink") })}</p>
      </div>
      {approval.cmyk && <p className="wrap-anywhere text-xs">{t("Approved ICC SHA-256: {{profile}}", { profile: approval.profile ?? t("No printer profile") })}</p>}
      {current.settings.cmykPdf && <p className="wrap-anywhere text-xs">{t("Current ICC profile: {{profile}}", { profile: current.settings.printerProfile?.name ?? t("No printer profile") })}</p>}
      {current.warnings.length > 0 && <ul className="list-inside list-disc text-sm" aria-label={t("Current output warnings")}>{current.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
      <ComparisonResults plates={current.plates} />
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p>{t("Cyan, Magenta, Yellow and Black use original PDF ink values, shown as black coverage on white. White Ink is isolated from its PDF layer and shown in magenta. Separate masks keep their blue/white encoding.")}</p>
        {current.plates.some(plate => plate.whiteInk) && <p>{t("Art PDF highlights also include isolated White Ink changes. Unsupported process plate sources are identified, never approximated from RGB.")}</p>}
      </div>
    </>}
    <input ref={input} type="file" accept={coarse ? undefined : ".zip"} hidden aria-label={t("Saved approved proof ZIP")} onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || disabled || blocked || running.current) return;
      const controller = begin();
      if (controller) void compare(controller, () => readFile(file), file.name);
    }} />
  </section>;
}
