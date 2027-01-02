import { useEffect, useRef } from "react";
import type { ProofRaster, ProofRegion } from "@/artworkComparison";

/** A region-sized bitmap in page coordinates. SVG's meet transform is the
 * same as the overview canvas's object-contain, including letterboxing. */
export function ProofDetail({ raster, region, frame, tileFrame, label }: {
  raster: ProofRaster;
  region: ProofRegion;
  frame: { width: number; height: number };
  tileFrame: { width: number; height: number };
  label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    canvas.width = tileFrame.width;
    canvas.height = tileFrame.height;
    canvas.getContext("2d")?.putImageData(new ImageData(raster.data as Uint8ClampedArray<ArrayBuffer>, raster.width, raster.height), 0, 0);
    return () => { canvas.width = canvas.height = 0; };
  }, [raster, tileFrame]);
  return <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${frame.width} ${frame.height}`} aria-label={label} role="img">
    <foreignObject x={region.left * frame.width} y={region.top * frame.height}
      width={region.width * frame.width} height={region.height * frame.height}>
      <canvas ref={ref} className="size-full" />
    </foreignObject>
  </svg>;
}
