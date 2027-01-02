import { isTauri } from "@tauri-apps/api/core";
import type { BatchDocument, BatchExportJob } from "@/batchExport";
import { prepareBatchFile } from "@/batchFileJob";
import { bytesPart } from "@/filePickers";
import { nativeLinkInfo, openNativeDirectory, readNativeFile } from "@/files";
import { t } from "@/i18n";
import { readArchiveFile } from "@/labelfile";
import { baseName } from "@/lib/utils";
import { liveGeometry } from "@/layout";
import { scanUsageFolder } from "@/masterUsageFiles";
import { safeUsagePath, usageHintPath, type UsageFile } from "@/model/masterUsage";
import { unpackLabel, unpackMaster } from "@/model/files";
import { activePrinterProfile, cmykPdf } from "@/settings";

export type BatchFolder = { name: string; documents: BatchDocument[]; issues: string[] };

/** Undefined requests the browser's directory-input fallback. */
export async function chooseBatchFolder(): Promise<string | null | undefined> {
  return isTauri() ? openNativeDirectory(t("Choose label folder…")) : undefined;
}

async function fingerprint(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytesPart(bytes));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Metadata inventory only, bounded by usage review's file, depth and byte
 * limits. No saved hint is ever passed to a filesystem API. Jobs retain only
 * fingerprints between review and build, not decoded pictures or archives. */
export async function readBatchFolder(
  folder: string | readonly File[], signal: AbortSignal, onProgress: (count: number) => void,
): Promise<BatchFolder> {
  const scan = await scanUsageFolder(folder, signal, onProgress);
  signal.throwIfAborted();
  const root = scan.root;
  const includedPaths = new Set(scan.files.map(file => file.path));
  const browserFiles = new Map<string, File>();
  const duplicates = new Set<string>();
  if (typeof folder !== "string") for (let index = 0; index < Math.min(folder.length, 10_000); index++) {
    const file = folder[index];
    const full = file.webkitRelativePath;
    if (!safeUsagePath(full) || !full.startsWith(`${root}/`)) continue;
    const path = full.slice(root.length + 1);
    if (!includedPaths.has(path)) continue;
    if (browserFiles.has(path)) duplicates.add(path);
    else browserFiles.set(path, file);
  }
  const nativeRoot = typeof folder === "string" ? folder : undefined;
  async function read(path: string, operation: AbortSignal): Promise<Uint8Array> {
    operation.throwIfAborted();
    if (!safeUsagePath(path) || duplicates.has(path))
      throw new Error(t("Batch folder contains duplicate or unsafe file paths."));
    if (nativeRoot !== undefined) {
      const separator = nativeRoot.includes("\\") ? "\\" : "/";
      let absolute = nativeRoot.replace(/[/\\]+$/, "");
      const parts = path.split("/");
      // Recheck every ancestor, including the chosen root, on every read.
      // A directory replaced with a symlink after inventory grants no access.
      for (let index = 0; index <= parts.length; index++) {
        const info = await nativeLinkInfo(absolute);
        operation.throwIfAborted();
        if (info.isSymlink || (index < parts.length ? !info.isDirectory : !info.isFile))
          throw new Error(t("Usage skips symbolic links and non-regular files."));
        if (index === parts.length) {
          if (info.size > 256 * 1024 * 1024) throw new Error(t("Usage file exceeds the 256 MiB archive limit."));
          const bytes = await readNativeFile(absolute);
          operation.throwIfAborted();
          if (bytes.byteLength > 256 * 1024 * 1024) throw new Error(t("Usage file exceeds the 256 MiB archive limit."));
          return bytes;
        }
        absolute += separator + parts[index];
      }
    }
    const file = browserFiles.get(path);
    if (!file) throw new Error(t("Batch source is missing: {{path}}", { path }));
    const bytes = await readArchiveFile(file);
    operation.throwIfAborted();
    return bytes;
  }
  const masters = scan.files.filter(file => file.kind === "master");
  function masterFor(label: UsageFile) {
    const candidates = masters.filter(master => master.id === label.id);
    if (candidates.length > 1) throw new Error(t("Batch master is ambiguous: {{id}}", { id: label.id }));
    if (!candidates.length) throw new Error(t("Batch master is missing from the selected folder: {{id}}", { id: label.id }));
    const master = candidates[0];
    // A relative hint is a lookup key in this inventory, never read authority.
    const hint = usageHintPath(label.path, label.hint, { root, native: false });
    const hinted = hint && masters.find(file => file.path === hint);
    if (hinted && hinted.id !== label.id)
      throw new Error(t("Batch master link points to a different master: {{path}}", { path: hint }));
    if (master.error) throw new Error(master.error);
    return master;
  }
  const documents = scan.files.filter(file => file.kind === "label").map((file, index): BatchDocument => ({
    id: -(index + 1), title: file.path, unsaved: false,
    createJob({ pair = false }) {
      if (file.error) throw new Error(file.error);
      if (duplicates.has(file.path)) throw new Error(t("Batch folder contains duplicate or unsafe file paths."));
      const master = masterFor(file);
      const settings = { ...liveGeometry(), cmykPdf, printerProfile: activePrinterProfile };
      let baseline: { label: string; master: string } | undefined;
      let released = false;
      const operation = new AbortController();
      async function prepare(buildSignal = operation.signal) {
        buildSignal.throwIfAborted();
        operation.signal.throwIfAborted();
        const labelBytes = await read(file.path, buildSignal);
        const masterBytes = await read(master.path, buildSignal);
        const hashes = { label: await fingerprint(labelBytes), master: await fingerprint(masterBytes) };
        buildSignal.throwIfAborted();
        operation.signal.throwIfAborted();
        if (baseline && (baseline.label !== hashes.label || baseline.master !== hashes.master))
          throw new Error(t("Batch source changed after review. Choose the folder and check again."));
        const label = unpackLabel(labelBytes);
        const template = unpackMaster(masterBytes);
        if (template.master.id !== file.id || (label.label ?? label.v2)?.masterId !== file.id)
          throw new Error(t("Batch source changed after review. Choose the folder and check again."));
        const prepared = await prepareBatchFile(label, template, settings, pair, buildSignal);
        operation.signal.throwIfAborted();
        baseline = hashes;
        job.name = prepared.name;
        return prepared;
      }
      const job: BatchExportJob = {
        name: baseName(file.path).replace(/\.label$/i, ""),
        async inspect() { return (await prepare()).warnings; },
        async approved() {
          const current = liveGeometry();
          if (released || current.dpi !== settings.dpi || current.bleedIn !== settings.bleedIn
            || cmykPdf !== settings.cmykPdf || activePrinterProfile !== settings.printerProfile) return false;
          return (await prepare()).approved;
        },
        async *build(buildSignal, completed) {
          if (released) throw new Error(t("Batch source changed after review. Choose the folder and check again."));
          const prepared = await prepare(buildSignal);
          yield* prepared.build(buildSignal, completed);
        },
        release() { released = true; operation.abort(); baseline = undefined; },
      };
      return job;
    },
  }));
  return { name: root, documents, issues: scan.issues.map(issue => `${issue.path}: ${issue.detail}`) };
}
