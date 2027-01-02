import { Zip, ZipPassThrough, unzipSync } from "fflate";
import { t } from "@/i18n";
import { errMsg } from "@/lib/utils";

export type BatchJobOptions = { pair?: boolean; approving?: boolean };
type BatchPdf = { suffix: ".pdf" | "-mask.pdf"; bytes: Uint8Array };

/** A lease on one editor's current state, not on its file on disk. Capture all
 * selected jobs before awaiting any inspections. Always release the lease. */
export interface BatchExportJob {
  name: string;
  inspect: () => Promise<string[]>;
  approved?: () => Promise<boolean>;
  build: (signal: AbortSignal, completed?: ReadonlySet<BatchPdf["suffix"]>) => AsyncGenerator<BatchPdf>;
  release: () => void;
}
export interface BatchDocumentHandle {
  createBatchJob: (options?: BatchJobOptions) => BatchExportJob;
}
export type BatchDocument = {
  id: number;
  title: string;
  unsaved: boolean;
  createJob: (options: BatchJobOptions) => BatchExportJob;
};
export type BatchLabel = {
  id: number;
  title: string;
  job?: BatchExportJob;
  warnings: string[];
  skipped?: string;
  error?: string;
};
type BatchLabelResult = {
  id: number; title: string; stem: string; files: string[];
  status: "completed" | "failed" | "skipped" | "cancelled";
  attempts: number; error?: string; skipped?: string;
};
export type BatchResult = { bytes: Uint8Array | null; labels: BatchLabelResult[]; cancelled: boolean };
export type BatchProgress = { completed: number; total: number; title: string };

const MAX_BATCH_BYTES = 128 * 1024 * 1024;

function uniqueStem(name: string, used: Set<string>): string {
  let base = name.normalize("NFKC").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .trim().slice(0, 100).replace(/[. ]+$/, "") || "label";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base)) base = `_${base}`;
  let stem = base;
  for (let index = 2; used.has(stem.toLowerCase()); index++) stem = `${base} (${index})`;
  used.add(stem.toLowerCase());
  return stem;
}

/** Retrying reuses every completed PDF, including the art half of a failed
 * pair. Names are reserved for the entire selection, not just successful jobs.
 * Both retained and new entries count against the same final ZIP bound. */
export async function buildBatchArchive(
  labels: readonly BatchLabel[], signal: AbortSignal, onProgress: (progress: BatchProgress) => void,
  maxBytes = MAX_BATCH_BYTES, options: { previous?: BatchResult; approvedOnly?: boolean } = {},
): Promise<BatchResult> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let zipError: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) { zipError = error; return; }
    chunks.push(chunk);
    size += chunk.byteLength;
  });
  const used = new Set<string>();
  const previous = new Map(options.previous?.labels.map(label => [label.id, label]));
  const results: BatchLabelResult[] = labels.map(label => {
    const old = previous.get(label.id);
    const stem = old?.stem ?? uniqueStem(label.job?.name ?? label.title, used);
    used.add(stem.toLowerCase());
    return { id: label.id, title: label.title, stem, files: [], status: "cancelled", attempts: old?.attempts ?? 0 };
  });
  const retained = options.previous?.bytes ? unzipSync(options.previous.bytes) : {};
  const encoder = new TextEncoder();
  let entries = 0;
  let directoryBytes = 22;
  function append(path: string, bytes: Uint8Array) {
    const nameBytes = encoder.encode(path).byteLength;
    const headerBytes = 30 + nameBytes + 16;
    const centralBytes = 46 + nameBytes;
    if (size + bytes.byteLength + headerBytes + directoryBytes + centralBytes > maxBytes)
      throw new Error(t("Batch ZIP reached its 128 MiB limit. Export fewer labels at a time."));
    const entry = new ZipPassThrough(path);
    zip.add(entry);
    entry.push(bytes, true);
    if (zipError) throw zipError;
    directoryBytes += centralBytes;
    entries++;
  }
  try {
    // Copy retained entries before any cancellable work. Cancelling a retry
    // must not discard successful labels later in the selection.
    for (let index = 0; index < results.length; index++) {
      const result = results[index];
      const old = previous.get(result.id);
      if (!old) continue;
      if (options.approvedOnly && old.files.length) {
        try {
          if (!await labels[index].job?.approved?.()) {
            result.status = "skipped";
            result.skipped = t("Skipped: current artwork and output settings are not approved.");
            continue;
          }
        } catch (error) {
          result.status = "failed";
          result.error = errMsg(error);
          continue;
        }
      }
      for (const path of old.files) { append(path, retained[path]); result.files.push(path); }
      Object.assign(result, { status: old.status, error: old.error, skipped: old.skipped });
    }
    for (let index = 0; index < labels.length; index++) {
      const label = labels[index];
      const result = results[index];
      const old = previous.get(label.id);
      if (old && old.status !== "failed") continue;
      if (signal.aborted) break;
      onProgress({ completed: index, total: labels.length, title: label.title });
      result.attempts++;
      result.error = label.error;
      result.skipped = label.skipped;
      if (label.skipped) result.status = "skipped";
      else if (!label.job || label.error) result.status = "failed";
      else {
        result.status = "cancelled";
        try {
          if (options.approvedOnly && !await label.job.approved?.()) {
            result.status = "skipped";
            result.skipped = t("Skipped: current artwork and output settings are not approved.");
          } else {
            signal.throwIfAborted();
            const completed = new Set<BatchPdf["suffix"]>();
            for (const path of result.files)
              completed.add(path === `${result.stem}/${result.stem}-mask.pdf` ? "-mask.pdf" : ".pdf");
            for await (const file of label.job.build(signal, completed)) {
              if (signal.aborted) break;
              if (completed.has(file.suffix)) continue;
              const path = `${result.stem}/${result.stem}${file.suffix}`;
              append(path, file.bytes);
              result.files.push(path);
              completed.add(file.suffix);
            }
            if (!signal.aborted) result.status = "completed";
          }
        } catch (error) {
          if (!signal.aborted) { result.error = errMsg(error); result.status = "failed"; }
        }
      }
      onProgress({ completed: index + 1, total: labels.length, title: label.title });
    }
    zip.end();
    if (zipError) throw zipError;
    if (!entries) return { bytes: null, labels: results, cancelled: signal.aborted };
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { bytes, labels: results, cancelled: signal.aborted };
  } finally {
    zip.terminate();
  }
}
