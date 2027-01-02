import type { ApprovedProof } from "@/artworkApproval";
import type { BatchExportJob } from "@/batchExport";
import { t } from "@/i18n";

export type ProofRaster = { width: number; height: number; data: Uint8ClampedArray };
type PixelBounds = { left: number; top: number; right: number; bottom: number };
export type ProofDifference = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  changed: number;
  bounds: PixelBounds | null;
};
export type ProofPage = { raster: ProofRaster; widthPt: number; heightPt: number };
export type ProofViews = { before?: ProofPage; after?: ProofPage; difference: ProofDifference; frame?: { width: number; height: number } };
export const PROCESS_INKS = ["Cyan", "Magenta", "Yellow", "Black"] as const;
export type ProcessInk = typeof PROCESS_INKS[number];
export type ProofInspection = "art" | "white" | ProcessInk;
export type ProofRegion = { left: number; top: number; width: number; height: number };
export type ProofPlate = ProofViews & {
  kind: "art" | "mask";
  whiteInk?: ProofViews;
  process?: Partial<Record<ProcessInk, ProofViews>>;
  unavailable?: { before?: "rgb" | "unsupported"; after?: "rgb" | "unsupported" };
  inspect?: (inspection: ProofInspection, region: ProofRegion, signal: AbortSignal) => Promise<ProofViews>;
};

/** Visible region in the shared, top-left-aligned physical page frame. */
export function proofInspectionRegion(
  { zoom, x, y }: { zoom: number; x: number; y: number },
  fit = { width: 1, height: 1 },
): ProofRegion | undefined {
  const left = Math.max(0, (0.5 - (0.5 + x) / zoom - (1 - fit.width) / 2) / fit.width);
  const top = Math.max(0, (0.5 - (0.5 + y) / zoom - (1 - fit.height) / 2) / fit.height);
  const right = Math.min(1, (0.5 + (0.5 - x) / zoom - (1 - fit.width) / 2) / fit.width);
  const bottom = Math.min(1, (0.5 + (0.5 - y) / zoom - (1 - fit.height) / 2) / fit.height);
  if (right <= left || bottom <= top) return;
  // Pad an almost-offscreen sliver instead of requesting an extreme PDF scale.
  const width = Math.max(1 / 64, right - left), height = Math.max(1 / 64, bottom - top);
  return { left: Math.min(left, 1 - width), top: Math.min(top, 1 - height), width, height };
}

/** Retire a read-only comparison promptly even when a file read or PDF RPC
 * cannot itself be interrupted. Late completions remain handled and ignored. */
export async function waitForProofStep<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Compare a common physical scale, top-left aligned, never stretched to fit.
 * Missing pages and pixels outside a resized page differ even if both are white.
 * Hatching and the numeric/bounding-box summary supplement the highlight color. */
export function compareProofPixels(
  before: ProofRaster | undefined, after: ProofRaster | undefined,
  withInk?: { before?: Uint8ClampedArray; after?: Uint8ClampedArray },
): ProofDifference {
  const width = Math.max(before?.width ?? 0, after?.width ?? 0);
  const height = Math.max(before?.height ?? 0, after?.height ?? 0);
  if (!width || !height || width > 1400 || height > 1400) throw new Error(t("The proof page cannot be compared safely."));
  const data = new Uint8ClampedArray(width * height * 4);
  let changed = 0;
  let bounds: PixelBounds | null = null;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const b = before && x < before.width && y < before.height ? (y * before.width + x) * 4 : -1;
      const a = after && x < after.width && y < after.height ? (y * after.width + x) * 4 : -1;
      const dest = (y * width + x) * 4;
      const source = a >= 0 ? after : before;
      const index = a >= 0 ? a : b;
      let different = (b < 0) !== (a < 0);
      for (let channel = 0; channel < 4; channel++) {
        if (b >= 0 && a >= 0 && (before!.data[b + channel] !== after!.data[a + channel]
          || (withInk && (withInk.before?.[b + channel] ?? 255) !== (withInk.after?.[a + channel] ?? 255)))) different = true;
        data[dest + channel] = channel === 3 ? 255 : source && index >= 0 ? Math.round(source.data[index + channel] * 0.45 + 140) : 255;
      }
      if (!different) continue;
      changed++;
      if (!bounds) bounds = { left: x, top: y, right: x + 1, bottom: y + 1 };
      else {
        bounds.left = Math.min(bounds.left, x);
        bounds.top = Math.min(bounds.top, y);
        bounds.right = Math.max(bounds.right, x + 1);
        bounds.bottom = Math.max(bounds.bottom, y + 1);
      }
      const hatch = (x + y) % 8 < 2;
      data[dest] = hatch ? 255 : 160;
      data[dest + 1] = hatch ? 255 : 0;
      data[dest + 2] = hatch ? 255 : 100;
    }
  }
  return { width, height, data, changed, bounds };
}

/** Builds the frozen current output without approving or saving anything.
 * The caller owns the lease and must release it even when inspection fails. */
export async function buildProofOutput(job: BatchExportJob, pair: boolean, signal: AbortSignal): Promise<ApprovedProof> {
  const files: Partial<ApprovedProof> = {};
  let total = 0;
  for await (const { suffix, bytes } of job.build(signal)) {
    signal.throwIfAborted();
    total += bytes.length;
    const key = suffix === ".pdf" ? "art" : "mask";
    if (bytes.length > 128 * 1024 * 1024 || total > 256 * 1024 * 1024)
      throw new Error(t("Choose an approved proof ZIP up to 256 MiB, with PDFs up to 128 MiB each."));
    if (files[key]) throw new Error(t("The print proof is incomplete."));
    files[key] = bytes;
  }
  signal.throwIfAborted();
  if (!files.art || pair !== !!files.mask) throw new Error(t("The print proof is incomplete."));
  return { art: files.art, ...(files.mask && { mask: files.mask }) };
}
