import { useEffect, useMemo, useRef, useState } from "react";
import { Maximize2Icon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import type { MasterAssets } from "@/model/files";
import type { LabelFile, Master } from "@/model/layers";
import type { MasterPreviewMode, MasterSnapshot } from "./masterPreviewRender";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MasterComparisonArtwork } from "./MasterComparisonArtwork";
import { constrainComparisonNavigation, fittedComparison, type ComparisonLayout } from "./ComparisonViewport";

interface MasterPreviewProps {
  master: Master;
  label?: LabelFile;
  assets?: MasterAssets;
  alt: string;
  className?: string;
  mode?: MasterPreviewMode;
  edge?: number;
}

function PreviewCanvas({ master, label, assets, alt, className, mode = "label", edge = 768 }: MasterPreviewProps) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const snapshot = useMemo(() => ({ master, label, assets }), [master, label, assets]);
  const [result, setResult] = useState<{ snapshot: MasterSnapshot; mode: MasterPreviewMode; edge: number; status: "ready" | "error" } | null>(null);
  const status = result?.snapshot === snapshot && result.mode === mode && result.edge === edge ? result.status : "loading";

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: "160px" });
    if (host.current) observer.observe(host.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const target = canvas.current;
    let release: (() => void) | undefined;
    setResult(null);
    // The editor's DOM suites mock its rendering modules. Loading the real
    // canvas backend only for visible previews also avoids startup decoding
    // and canvas capability probes for closed dialogs and offscreen entries.
    void import("./masterPreviewRender").then(async ({ requestMasterPreview }) => {
      if (controller.signal.aborted) return;
      const request = requestMasterPreview(snapshot, edge, controller.signal, mode);
      release = request.release;
      const rendered = await request.promise;
      if (controller.signal.aborted || !target) return;
      target.width = rendered.width;
      target.height = rendered.height;
      const context = target.getContext("2d");
      if (!context) throw new Error("Could not display the preview canvas");
      context.drawImage(rendered, 0, 0);
      setResult({ snapshot, mode, edge, status: "ready" });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ snapshot, mode, edge, status: "error" });
    });
    return () => {
      controller.abort();
      release?.();
      if (target) target.width = target.height = 0;
    };
  }, [snapshot, mode, edge, visible]);

  const ready = visible && status === "ready";
  return (
    <div ref={host} className={cn("relative flex w-full items-center justify-center overflow-hidden rounded-md border bg-muted", className)}
      style={{ aspectRatio: `${master.physical.labelWidthIn} / ${master.physical.labelHeightIn}` }}
      aria-busy={visible && status === "loading"}>
      <canvas ref={canvas} role="img" aria-label={alt} hidden={!ready} className="size-full object-contain" />
      {!ready && <span role="status" className="p-3 text-center text-xs text-muted-foreground">
        {status === "error" ? t("Preview unavailable") : t("Loading preview…")}
      </span>}
    </div>
  );
}

/** A flat, self-contained render. No label means exactly the master's own
 * content and no enabled variants or values from an active editor. */
export function MasterPreview(props: MasterPreviewProps) {
  return <PreviewCanvas {...props} />;
}

interface MasterComparisonProps {
  before: MasterSnapshot;
  after: MasterSnapshot;
  className?: string;
  onReady?: (ready: boolean) => void;
  inlineInspect?: boolean;
}

export function MasterComparison({ before, after, className, onReady, inlineInspect = false }: MasterComparisonProps) {
  const { t } = useTranslation();
  const [inspect, setInspect] = useState(false);
  const section = useRef<HTMLElement>(null);
  const inspectButton = useRef<HTMLButtonElement>(null);
  const wasInspecting = useRef(false);
  useEffect(() => {
    if (inlineInspect && inspect) section.current?.focus();
    else if (inlineInspect && wasInspecting.current) inspectButton.current?.focus();
    wasInspecting.current = inspect;
  }, [inlineInspect, inspect]);
  const [navigation, setNavigation] = useState(fittedComparison);
  const [wipe, setWipe] = useState(50);
  const [mode, setMode] = useState<MasterPreviewMode>("label");
  const [layout, setLayout] = useState<ComparisonLayout>("side");
  const controls = () => (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/50 p-2">
      <ToggleGroup variant="outline" size="sm" className="max-w-full flex-wrap" value={[mode]} aria-label={t("Comparison view")}
        onValueChange={(values) => {
          const selected = values[0];
          if (selected === "label" || selected === "mask" || selected === "rendered") setMode(selected);
        }}>
        <ToggleGroupItem value="label">{t("Label")}</ToggleGroupItem>
        <ToggleGroupItem value="mask">{t("Mask")}</ToggleGroupItem>
        <ToggleGroupItem value="rendered">{t("Rendered")}</ToggleGroupItem>
      </ToggleGroup>
      <ToggleGroup variant="outline" size="sm" className="max-w-full flex-wrap" value={[layout]} aria-label={t("Comparison layout")}
        onValueChange={(values) => {
          const selected = values[0];
          if (selected === "side" || selected === "difference" || selected === "wipe") setLayout(selected);
        }}>
        <ToggleGroupItem value="side">{t("Side by side")}</ToggleGroupItem>
        <ToggleGroupItem value="difference">{t("Difference overlay")}</ToggleGroupItem>
        <ToggleGroupItem value="wipe">{t("Wipe")}</ToggleGroupItem>
      </ToggleGroup>
      <Button type="button" variant="outline" size="sm" aria-label={t("Zoom out")} disabled={navigation.zoom <= 1}
        onClick={() => setNavigation((value) => constrainComparisonNavigation({ ...value, zoom: value.zoom / 1.5 }))}>
        <ZoomOutIcon data-icon="inline-start" />
      </Button>
      <Button type="button" variant="outline" size="sm" aria-label={t("Zoom in")} disabled={navigation.zoom >= 8}
        onClick={() => setNavigation((value) => constrainComparisonNavigation({ ...value, zoom: value.zoom * 1.5 }))}>
        <ZoomInIcon data-icon="inline-start" />
      </Button>
      <Button type="button" variant="outline" size="sm" aria-pressed={navigation.zoom > 1}
        onClick={() => setNavigation(navigation.zoom > 1 ? fittedComparison : { zoom: 2, x: 0, y: 0 })}>
        {navigation.zoom > 1 ? t("Fit comparison") : t("Enlarge comparison")}
      </Button>
      <span className="text-xs tabular-nums text-muted-foreground">{Math.round(navigation.zoom * 100)}%</span>
    </div>
  );
  const artwork = (edge: number, readyCallback?: (ready: boolean) => void) => (
    <MasterComparisonArtwork before={before} after={after} mode={mode} layout={layout} edge={edge}
      navigation={navigation} onNavigate={setNavigation} wipe={wipe} onWipe={setWipe} onReady={readyCallback} />
  );
  return (
    <section ref={section} tabIndex={inlineInspect ? -1 : undefined}
      className={cn("@container flex min-w-0 flex-col gap-3 outline-offset-2", className)} aria-label={t("Master comparison")}
      onKeyDown={(event) => {
        if (inlineInspect && inspect && event.key === "Escape") { event.stopPropagation(); setInspect(false); }
      }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium">{t("Master comparison")}</h4>
        <Button ref={inspectButton} type="button" variant="outline" size="sm" aria-expanded={inlineInspect ? inspect : undefined}
          onClick={() => setInspect((value) => !value)}>
          <Maximize2Icon data-icon="inline-start" />{inlineInspect && inspect ? t("Close inspection") : t("Inspect comparison")}
        </Button>
      </div>
      {controls()}
      {artwork(inlineInspect && inspect ? 1600 : 768, onReady)}
      <p className="text-xs text-muted-foreground">{t("Drag to pan when zoomed. Pinch or Ctrl/⌘ + scroll to zoom. Arrow keys pan; +/− zoom; Home fits.")}</p>
      {layout === "difference" && <p className="text-xs text-muted-foreground">{t("Magenta marks changed pixels, including transparency. Comparison uses preview resolution, aligned at the top left.")}</p>}
      {!inlineInspect && <Dialog open={inspect} onOpenChange={setInspect}>
        <DialogContent className="@container max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)_auto] sm:max-w-[min(96vw,1400px)]">
          <DialogHeader>
            <DialogTitle>{t("Master comparison")}</DialogTitle>
            <DialogDescription>{t("Compare the label artwork before and after this change.")}</DialogDescription>
          </DialogHeader>
          {controls()}
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain">
            {artwork(1600)}
            <p className="text-xs text-muted-foreground">{t("Drag to pan when zoomed. Pinch or Ctrl/⌘ + scroll to zoom. Arrow keys pan; +/− zoom; Home fits.")}</p>
            {layout === "difference" && <p className="text-xs text-muted-foreground">{t("Magenta marks changed pixels, including transparency. Comparison uses preview resolution, aligned at the top left.")}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setInspect(false)}>{t("Close")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </section>
  );
}
