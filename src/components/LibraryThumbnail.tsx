import { FileQuestion } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { inspectLibraryMaster } from "@/masters";
import type { MasterAssets } from "@/model/files";
import type { Master } from "@/model/layers";

// A master can contain several print-size images. Read at most one visible
// row at a time, retaining only the small canvas, never a list of archives.
let nextRow = Promise.resolve();

export function LibraryThumbnail({ id, master, assets }: { id: string; master?: Master; assets?: MasterAssets }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const target = canvas.current!;
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    const render = async () => {
      if (signal.aborted) return;
      const snapshot = master ? { master, assets } : (await inspectLibraryMaster(id)).resolved;
      if (signal.aborted) return;
      if (!snapshot) { setFailed(true); return; }
      const { requestMasterPreview } = await import("./masterPreviewRender");
      const request = requestMasterPreview(snapshot, 160, signal);
      try {
        const image = await request.promise;
        if (signal.aborted) return;
        target.width = image.width;
        target.height = image.height;
        target.getContext("2d")?.drawImage(image, 0, 0);
      } finally {
        request.release();
      }
    };
    const enqueue = () => {
      nextRow = nextRow.then(render).catch(() => { if (!signal.aborted) setFailed(true); });
    };
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer?.disconnect();
      enqueue();
    });
    if (observer) observer.observe(target); else enqueue();
    return () => {
      observer?.disconnect();
      controller.abort();
      target.width = target.height = 0;
    };
  }, [id, master, assets]);
  return (
    <span aria-hidden className="flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted">
      <canvas ref={canvas} hidden={failed} className="size-full object-contain" />
      {failed && <FileQuestion className="size-4 text-muted-foreground" />}
    </span>
  );
}
