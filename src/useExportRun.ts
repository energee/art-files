import { useEffect, useId, useRef, useState } from "react";
import { exportBegan, exportEnded } from "@/exportsRunning";
import { liveGeometry } from "@/layout";
import { notify } from "@/notify";
import { activePrinterProfile, cmykPdf, type RenderSettings } from "@/settings";

export type PdfColors = { cmyk: boolean; profile?: RenderSettings["printerProfile"] };
type Output = "pdf" | "pdfs" | "psd" | "psds" | "ai" | "package";
type Activity = Output | "check";
export const declined = Symbol("preflight declined");

/** One owner per document. A batch reserves its labels individually but the
 * batch coordinator counts the whole write once. A standalone check does not
 * write anything. Only individual exports hold quit here, even after close. */
export function useExportRun() {
  const [activity, setActivity] = useState<Activity | null>(null);
  const busy = useRef(false);
  const closed = useRef(false);
  const fresh = useRef(false);
  const sequence = useRef(0);
  const base = `${useId()}:export`;
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      notify.dismiss(`${base}:${sequence.current}`);
    };
  }, [base]);

  function reserve(kind: Activity) {
    if (busy.current) return false;
    busy.current = true;
    setActivity(kind);
    return true;
  }
  function release() {
    busy.current = false;
    if (!closed.current) setActivity(null);
  }

  function snapshot(kind: Output, maskOnly: boolean) {
    // Separate IDs let a failure replace an earlier success even while
    // Sonner is still animating that success out.
    notify.dismiss(`${base}:${sequence.current}`);
    const run = sequence.current + 1;
    sequence.current = run;
    fresh.current = true;
    // Export again can run in a hidden tab whose render props are frozen.
    const geometry = liveGeometry();
    const psd = kind === "psd" || kind === "psds";
    const colors: PdfColors = {
      cmyk: !psd && cmykPdf,
      profile: !psd && !maskOnly ? activePrinterProfile : undefined,
    };
    const isLatest = () => run === sequence.current;
    const isCurrent = () => {
      if (closed.current || !fresh.current || !isLatest()) return false;
      if (kind === "package") return true;
      const live = liveGeometry();
      return live.bleedIn === geometry.bleedIn && live.dpi === geometry.dpi
        && (psd || (colors.cmyk === cmykPdf && (maskOnly || colors.profile?.id === activePrinterProfile?.id)));
    };
    return { toastId: `${base}:${run}`, geometry, colors, isCurrent, isLatest };
  }
  type Run = ReturnType<typeof snapshot>;
  async function runExport(kind: Output, write: (run: Run) => Promise<void>,
    onError: (error: unknown, run: Run) => void, maskOnly = false) {
    if (!reserve(kind)) return;
    const run = snapshot(kind, maskOnly);
    exportBegan();
    let failed = false;
    try {
      await write(run);
    } catch (error) {
      if (error === declined) return;
      failed = true;
      onError(error, run);
    } finally {
      release();
      exportEnded(failed);
    }
  }
  return {
    exporting: activity === "check" ? null : activity, checking: activity === "check",
    exportStale: () => { fresh.current = false; }, closed, busy, reserve, release, runExport,
  };
}
