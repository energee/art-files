import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { ComparisonViewport, type ComparisonLayout, type ComparisonNavigation } from "./ComparisonViewport";
import type { MasterPreviewMode, MasterSnapshot } from "./masterPreviewRender";
import { highlightPixelDifferences } from "./masterComparisonPixels";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

interface Props {
  before: MasterSnapshot;
  after: MasterSnapshot;
  mode: MasterPreviewMode;
  layout: ComparisonLayout;
  edge: number;
  navigation: ComparisonNavigation;
  onNavigate: Dispatch<SetStateAction<ComparisonNavigation>>;
  wipe: number;
  onWipe: (value: number) => void;
  onReady?: (ready: boolean) => void;
}

export function MasterComparisonArtwork({ before, after, mode, layout, edge, navigation, onNavigate, wipe, onWipe, onReady }: Props) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const beforeCanvas = useRef<HTMLCanvasElement>(null);
  const afterCanvas = useRef<HTMLCanvasElement>(null);
  const differenceCanvas = useRef<HTMLCanvasElement>(null);
  const readyCallback = useRef(onReady);
  readyCallback.current = onReady;
  const [visible, setVisible] = useState(false);
  // Callers may rebuild snapshot wrappers on every render.
  const selection = useMemo(() => ({
    before: { master: before.master, label: before.label, assets: before.assets },
    after: { master: after.master, label: after.label, assets: after.assets },
    mode,
    edge,
  }), [before.master, before.label, before.assets, after.master, after.label, after.assets, mode, edge]);
  const [result, setResult] = useState<{ selection: typeof selection; status: "ready" | "error"; width: number; height: number } | null>(null);
  const current = visible && result?.selection === selection ? result : null;
  const ready = current?.status === "ready";
  const [difference, setDifference] = useState<{ selection: typeof selection; count: number | null } | null>(null);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    }, { rootMargin: "160px" });
    if (host.current) observer.observe(host.current);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    readyCallback.current?.(false);
    if (!visible) return;
    const controller = new AbortController();
    const targets = [beforeCanvas.current!, afterCanvas.current!];
    const releases: (() => void)[] = [];
    setResult(null);
    void import("./masterPreviewRender").then(async ({ requestMasterPreview }) => {
      if (controller.signal.aborted) return;
      const requests = [selection.before, selection.after].map((snapshot) => {
        const request = requestMasterPreview(snapshot, edge, controller.signal, mode);
        releases.push(request.release);
        return request;
      });
      // Copy each cache-owned raster as soon as it settles. A later render may
      // evict it while the other side is still queued; the pair stays hidden.
      await Promise.all(requests.map(async (request, index) => {
        const source = await request.promise;
        if (controller.signal.aborted) return;
        if (!source.width || !source.height) throw new Error("Missing comparison raster");
        const target = targets[index];
        target.width = source.width;
        target.height = source.height;
        const context = target.getContext("2d");
        if (!context) throw new Error("Comparison canvas unavailable");
        context.drawImage(source, 0, 0);
      }));
      if (controller.signal.aborted) return;
      const width = Math.max(...targets.map((target) => target.width));
      const height = Math.max(...targets.map((target) => target.height));
      for (const target of targets) {
        if (target.width === width && target.height === height) continue;
        const scratch = document.createElement("canvas");
        try {
          scratch.width = target.width;
          scratch.height = target.height;
          const scratchContext = scratch.getContext("2d");
          if (!scratchContext) throw new Error("Comparison canvas unavailable");
          scratchContext.drawImage(target, 0, 0);
          target.width = width;
          target.height = height;
          const context = target.getContext("2d");
          if (!context) throw new Error("Comparison canvas unavailable");
          context.drawImage(scratch, 0, 0);
        } finally {
          scratch.width = scratch.height = 0;
        }
      }
      setResult({ selection, status: "ready", width, height });
    }).catch(() => {
      if (controller.signal.aborted) return;
      targets.forEach((target) => { target.width = target.height = 0; });
      setResult({ selection, status: "error", width: 0, height: 0 });
      readyCallback.current?.(false);
      controller.abort();
      releases.splice(0).forEach((release) => release());
    });
    return () => {
      controller.abort();
      releases.splice(0).forEach((release) => release());
      targets.forEach((target) => { target.width = target.height = 0; });
      readyCallback.current?.(false);
    };
  }, [selection, visible, beforeCanvas, afterCanvas, edge, mode]);

  useLayoutEffect(() => {
    readyCallback.current?.(ready);
  }, [ready]);

  useLayoutEffect(() => {
    if (!ready || layout !== "difference") return;
    const target = differenceCanvas.current!;
    try {
      const width = current.width;
      const height = current.height;
      target.width = width;
      target.height = height;
      const left = beforeCanvas.current!.getContext("2d");
      const right = afterCanvas.current!.getContext("2d");
      const context = target.getContext("2d");
      if (!left || !right || !context) throw new Error("Pixel comparison unavailable");
      const output = context.createImageData(width, height);
      const count = highlightPixelDifferences(left.getImageData(0, 0, width, height).data, right.getImageData(0, 0, width, height).data, output.data);
      context.putImageData(output, 0, 0);
      setDifference({ selection, count });
    } catch {
      target.width = target.height = 0;
      setDifference({ selection, count: null });
    }
    return () => { target.width = target.height = 0; };
  }, [ready, current, selection, layout, beforeCanvas, afterCanvas]);

  const differenceResult = difference?.selection === selection ? difference : null;
  const differenceReady = ready && differenceResult?.count != null;
  const transform = `translate(${navigation.x * 100}%, ${navigation.y * 100}%) scale(${navigation.zoom})`;
  const frameMessage = current?.status === "error" ? t("Preview unavailable") : t("Loading preview…");
  let differenceMessage = t("Pixel comparison unavailable");
  if (differenceResult?.count === 0) differenceMessage = t("No pixel differences");
  else if (differenceResult?.count != null) differenceMessage = t("{{count}} changed pixels", { count: differenceResult.count });
  return (
    <div ref={host} className="flex min-w-0 flex-col gap-2" aria-busy={visible && !current}>
      <div className={cn("grid min-w-0 gap-3", layout === "side" ? "grid-cols-1 @md:grid-cols-2" : "grid-cols-1")}>
        {(["Before", "After"] as const).map((caption, index) => (
          <figure key={caption} aria-hidden={layout !== "side" && index === 0 ? true : undefined} className={cn("flex min-w-0 flex-col gap-2", layout !== "side" && "col-start-1 row-start-1", layout !== "side" && index === 0 && "pointer-events-none")}>
            <figcaption className={cn("text-xs font-medium text-muted-foreground", layout !== "side" && index === 0 && "invisible")}>{layout === "side" ? t(caption) : `${t("Before")} / ${t("After")}`}</figcaption>
            <ComparisonViewport navigation={navigation} onNavigate={onNavigate}
              label={layout === "side" ? `${t("Comparison artwork")}: ${t(caption)}` : t("Comparison artwork")}
              tabIndex={layout === "side" || index === 1 ? 0 : -1}
              className={cn(edge > 768 ? "h-[min(34dvh,360px)] @md:h-[min(50dvh,560px)]" : "h-[min(26dvh,220px)] @md:h-[min(38dvh,320px)]", layout === "wipe" && index === 1 ? "bg-transparent" : "bg-muted")}
              wipe={layout === "wipe" && index === 1 ? wipe : undefined} onWipe={onWipe}>
              <div className={cn("absolute inset-0", layout === "wipe" && index === 1 && "bg-muted")} style={{ clipPath: layout === "wipe" && index === 1 ? `inset(0 0 0 ${wipe}%)` : undefined }}>
                <div className="absolute inset-0" style={{ transform }}>
                  <canvas ref={index === 0 ? beforeCanvas : afterCanvas} role="img" aria-label={t(caption)} hidden={!ready} className="size-full object-contain"
                    style={{ opacity: layout === "difference" && index === 1 ? 0.35 : undefined }} />
                  {layout === "difference" && index === 1 && <canvas ref={differenceCanvas} role="img" aria-label={t("Difference overlay")} hidden={!differenceReady} className="absolute inset-0 size-full object-contain" />}
                </div>
              </div>
              {!ready && (layout === "side" || index === 1) && <span role="status" className="absolute inset-0 flex items-center justify-center p-3 text-center text-xs text-muted-foreground">{frameMessage}</span>}
            </ComparisonViewport>
          </figure>
        ))}
      </div>
      {layout === "wipe" && <label className="flex items-center gap-3 text-xs">{t("Wipe position")}<input className="min-h-11 min-w-0 flex-1 accent-primary" type="range" min="0" max="100" value={wipe} aria-label={t("Wipe position")} aria-valuetext={`${t("Before")} ${Math.round(wipe)}% / ${t("After")} ${Math.round(100 - wipe)}%`} onChange={(event) => onWipe(Number(event.target.value))} /></label>}
      {layout === "difference" && ready && <p role="status" className="text-xs text-muted-foreground">{differenceMessage}</p>}
    </div>
  );
}
