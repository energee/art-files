import { isTauri } from "@tauri-apps/api/core";
import { masterFilter, masterTypes } from "@/filePickers";
import { openThrough, readNativeFile, readTarget, type FileTarget } from "@/files";
import { t } from "@/i18n";
import { errMsg } from "@/lib/utils";
import { cachedMaster } from "@/masterCache";
import { inspectMasterHealthBytes, type MasterHealthReport } from "@/masterHealth";
import { rememberHealthRepairSource } from "@/masterRepairSources";
import { readArchiveFile } from "@/labelfile";

async function inspectRead(location: string, read: () => Promise<Uint8Array>): Promise<MasterHealthReport> {
  try {
    const bytes = await read();
    const report = await inspectMasterHealthBytes(bytes, location);
    await rememberHealthRepairSource(report, bytes, read);
    return report;
  }
  catch (error) { return { location, checked: [], findings: [{ category: "data", detail: errMsg(error) }] }; }
}

/** An exact, already-known location only. No resolver repair, cache writes,
 * directory discovery, permission request, or fallback hiding a disk error. */
export async function inspectKnownMasterHealth(id: string, path?: string): Promise<MasterHealthReport> {
  let report: MasterHealthReport;
  if (isTauri() && path && /^(?:\/|[A-Za-z]:[/\\]|\\\\)/.test(path)) {
    report = await inspectRead(path, () => readNativeFile(path));
  } else {
    const location = t("Remembered copy: {{file}}", { file: path || id });
    report = await inspectRead(location, async () => {
      const bytes = await cachedMaster(id);
      if (!bytes) throw new Error(t("No readable remembered copy. Choose the original with Check files."));
      return bytes;
    });
    report.findings.push({ category: "data", detail: t("Original file not checked. Choose it with Check files.") });
  }
  if (report.id && report.id !== id) report.findings.push({ category: "data", detail: t("Expected master ID {{expected}}, but this file contains {{actual}}. The library location has not changed.", { expected: id, actual: report.id }) });
  return report;
}

/** Every selection replaces the previous comparison scope. Native paths and
 * FS-Access handles are deduplicated by identity, never by ID or filename. */
export async function chooseMasterHealthFiles(): Promise<MasterHealthReport[] | null | undefined> {
  const targets = await openThrough({ filter: masterFilter(), types: masterTypes(), multiple: true });
  if (!targets) return targets;
  const distinct: FileTarget[] = [];
  for (const target of targets) {
    let repeated = false;
    for (const known of distinct) {
      if ("path" in target && "path" in known && target.path === known.path) repeated = true;
      else if ("handle" in target && "handle" in known && await target.handle.isSameEntry(known.handle)) repeated = true;
      if (repeated) break;
    }
    if (!repeated) distinct.push(target);
  }
  const reports: MasterHealthReport[] = [];
  for (const [index, target] of distinct.entries()) {
    const location = "path" in target ? target.path : t("Selected file {{number}}: {{file}}", { number: index + 1, file: target.handle.name });
    reports.push(await inspectRead(location, async () => "path" in target
      ? (await readTarget(target)).bytes : readArchiveFile(await target.handle.getFile())));
  }
  return reports;
}

export async function inspectMasterHealthFiles(files: readonly File[]): Promise<MasterHealthReport[]> {
  const reports: MasterHealthReport[] = [];
  for (const [index, file] of [...new Set(files)].entries()) {
    const location = t("Selected file {{number}}: {{file}}", { number: index + 1, file: file.name });
    reports.push(await inspectRead(location, () => readArchiveFile(file)));
  }
  return reports;
}
