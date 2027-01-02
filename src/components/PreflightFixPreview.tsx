import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useCachedT } from "@/i18n";
import { errMsg } from "@/lib/utils";
import type { Layer } from "@/model/layers";
import type { PreflightPreviewInput, PreflightPreviewPages } from "@/preflightPreview";

interface Props {
  input: PreflightPreviewInput;
  layers: readonly Layer[];
  layer: Layer;
  patch: Partial<Layer>;
  onApply: () => void;
  onCancel: () => void;
}

function PreviewCanvas({ source, label }: { source: HTMLCanvasElement; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    canvas.width = source.width;
    canvas.height = source.height;
    canvas.getContext("2d")?.drawImage(source, 0, 0);
    return () => { canvas.width = canvas.height = 0; };
  }, [source]);
  return <canvas ref={ref} role="img" aria-label={label} className="h-auto w-full" />;
}

export function PreflightFixPreview({ input, layers, layer, patch, onApply, onCancel }: Props) {
  const t = useCachedT();
  const heading = useRef<HTMLHeadingElement>(null);
  const [zoom, setZoom] = useState(1);
  const [result, setResult] = useState<{ patch: Partial<Layer>; pages?: PreflightPreviewPages; error?: string }>();
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, [patch]);
  useEffect(() => {
    const controller = new AbortController();
    let pages: PreflightPreviewPages | undefined;
    // Keep the real renderer and font/PDF machinery outside the dialog bundle.
    void import("@/preflightPreview").then(({ renderPreflightPreview }) => renderPreflightPreview(
      input, layers.map(current => current.id === layer.id ? { ...current, ...patch } as Layer : current), controller.signal,
    )).then(output => {
      if (controller.signal.aborted) {
        output.before.width = output.before.height = output.after.width = output.after.height = 0;
        return;
      }
      pages = output;
      setResult({ patch, pages });
    }, error => {
      if (!controller.signal.aborted) setResult({ patch, error: errMsg(error) });
    });
    return () => {
      controller.abort();
      if (pages) pages.before.width = pages.before.height = pages.after.width = pages.after.height = 0;
    };
  }, [input, layers, layer, patch]);
  const pages = result?.patch === patch ? result.pages : undefined;
  const error = result?.patch === patch ? result.error : undefined;
  return <section className="flex min-w-0 flex-col gap-3 rounded-lg border p-3" aria-label={t("Preview correction")}>
    <h3 ref={heading} tabIndex={-1} className="font-medium">{layer.name}</h3>
    <p className="text-sm text-muted-foreground">{t("Review the real output before applying. This changes only this label and can be undone; export is cancelled.")}</p>
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm tabular-nums">
      {layer.kind === "text" && "width" in patch && <><dt>{t("Width")}</dt><dd>{layer.width?.toFixed(2)} → {patch.width?.toFixed(2)} pt</dd></>}
      {layer.kind === "text" && "leading" in patch && <><dt>{t("Leading")}</dt><dd>{layer.leading ?? 1.2} → {patch.leading}</dd></>}
      {layer.kind === "text" && "size" in patch && <><dt>{t("Size")}</dt><dd>{layer.size} → {patch.size} pt</dd></>}
    </dl>
    {pages && <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={zoom <= 1} onClick={() => setZoom(value => Math.max(1, value - 1))}>{t("Zoom out")}</Button>
      <span className="text-sm tabular-nums" role="status">{Math.round(zoom * 100)}%</span>
      <Button variant="outline" size="sm" disabled={zoom >= 4} onClick={() => setZoom(value => Math.min(4, value + 1))}>{t("Zoom in")}</Button>
    </div>}
    {pages ? <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      {(["before", "after"] as const).map(side => <figure key={side} className="min-w-0">
        <figcaption className="mb-2 text-sm font-medium">{side === "before" ? t("Before") : t("After")}</figcaption>
        <div className="max-h-[45dvh] overflow-auto rounded-md border bg-muted" tabIndex={0}
          role="region" aria-label={`${layer.name}: ${side === "before" ? t("Before") : t("After")}`}>
          <div style={{ width: `${zoom * 100}%` }}>
            <PreviewCanvas source={pages[side]} label={`${layer.name}: ${side === "before" ? t("Before") : t("After")}`} />
          </div>
        </div>
      </figure>)}
    </div> : <p role={error ? "alert" : "status"} className="text-sm text-muted-foreground">{error ? `${t("Preview unavailable")}: ${error}` : t("Loading preview…")}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" size="sm" onClick={onCancel}>{t("Back to issues")}</Button>
      <Button size="sm" disabled={!pages} onClick={onApply}>{t("Apply correction to this label")}</Button>
    </div>
  </section>;
}
