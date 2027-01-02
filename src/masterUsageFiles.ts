import { isTauri } from "@tauri-apps/api/core";
import { t } from "@/i18n";
import { nativeLinkInfo, openNativeDirectory, readNativeDirectory, readNativeFile, saveNativeLabelCopy } from "@/files";
import { bytesPart } from "@/filePickers";
import { repairUsageLabel } from "@/model/masterUsageRepair";
import { readArchiveFile } from "@/labelfile";
import { errMsg } from "@/lib/utils";
import { analyzeMasterUsage, inspectUsageBytes, safeUsagePath, usageKind, type UsageKind, type UsageScan } from "@/model/masterUsage";

// Directory access is separate from ordinary Open: only the explicit folder
// chooser grants its read-dir/lstat scope, with no permanent directory glob.
const MAX_ENTRIES = 10_000;
const MAX_FILES = 1_000;
const MAX_DEPTH = 32;
const MAX_BYTES = 512 * 1024 * 1024;
const ARCHIVE_BYTES = 256 * 1024 * 1024;

interface UsageSource {
  folder: string | readonly File[];
  hashes: Map<string, string>;
}
const sources = new WeakMap<UsageScan, UsageSource>();
async function fingerprint(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytesPart(bytes));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function nativeUsagePath(root: string, path: string): string {
  if (!path) return root;
  const separator = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[/\\]+$/, "")}${separator}${path.replace(/\//g, separator)}`;
}

/** Null is cancellation; undefined requests the browser directory input. */
export async function chooseUsageFolder(): Promise<string | null | undefined> {
  if (!isTauri()) return undefined;
  return openNativeDirectory(t("Choose usage folder"));
}

/** Scan a user-selected snapshot, sequentially. Nothing consults the library,
 * recent files or master hints, and no raw bytes survive a metadata read. */
export async function scanUsageFolder(
  folder: string | readonly File[],
  signal: AbortSignal,
  onProgress: (count: number) => void,
): Promise<UsageScan> {
  const scan: UsageScan = { root: typeof folder === "string" ? folder : "", native: typeof folder === "string", files: [], complete: true, issues: [] };
  const source: UsageSource = { folder, hashes: new Map() };
  sources.set(scan, source);
  let entries = 0;
  let bytes = 0;
  let stopped = false;
  const selectedPaths = new Set<string>();
  const check = () => { signal.throwIfAborted(); };
  const issue = (path: string, detail: string) => { scan.complete = false; scan.issues.push({ path, detail }); };
  const limit = (path: string) => {
    stopped = true;
    issue(path, t("Usage scan limit reached. Choose a smaller folder (1000 project files, 10000 entries, 32 folder levels or 512 MiB read)."));
  };
  async function inspect(path: string, kind: UsageKind, size: number, read: () => Promise<Uint8Array>) {
    check();
    if (scan.files.length >= MAX_FILES) { limit(path); return; }
    if (size > ARCHIVE_BYTES) {
      scan.files.push({ path, kind, error: t("Usage file exceeds the 256 MiB archive limit.") });
      return;
    }
    if (bytes + size > MAX_BYTES) { limit(path); return; }
    bytes += size;
    try {
      const data = await read();
      check();
      if (data.length > ARCHIVE_BYTES) throw new Error(t("Usage file exceeds the 256 MiB archive limit."));
      bytes += Math.max(0, data.length - size);
      if (bytes > MAX_BYTES) { limit(path); return; }
      const metadata = inspectUsageBytes(data, path, kind);
      source.hashes.set(path, await fingerprint(data));
      check();
      scan.files.push(metadata);
    } catch (error) {
      check();
      scan.files.push({ path, kind, error: errMsg(error) });
    }
    onProgress(scan.files.length);
    // Give Cancel and dialog-close events a turn even on fast local disks.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    check();
  }

  if (typeof folder !== "string") {
    for (const file of folder) {
      check();
      if (++entries > MAX_ENTRIES) { limit(scan.root); break; }
      const full = file.webkitRelativePath || file.name;
      const slash = full.indexOf("/");
      if (!safeUsagePath(full) || slash < 1) {
        issue(file.name, t("Usage requires a folder selection with safe relative file paths."));
        continue;
      }
      const root = full.slice(0, slash);
      if (!scan.root) scan.root = root;
      if (root !== scan.root) {
        issue(full, t("Usage requires files from one selected folder."));
        continue;
      }
      const path = full.slice(slash + 1);
      if (path.split("/").length > MAX_DEPTH + 1) { limit(path); break; }
      const kind = usageKind(path);
      if (!kind) continue;
      if (selectedPaths.has(path)) {
        issue(path, t("Usage selection contains duplicate file paths."));
        continue;
      }
      selectedPaths.add(path);
      await inspect(path, kind, file.size, () => readArchiveFile(file));
      if (stopped) break;
    }
    return scan;
  }

  const absolute = (relative: string) => nativeUsagePath(folder, relative);
  async function walk(relative: string, depth: number): Promise<void> {
    check();
    if (depth > MAX_DEPTH) { limit(relative); return; }
    try {
      // readDir flags prevent ordinary link traversal; lstat also catches a
      // directory/file replaced by a link since enumeration. Never use stat.
      const info = await nativeLinkInfo(absolute(relative));
      check();
      if (info.isSymlink || !info.isDirectory) {
        issue(relative || scan.root, t("Usage skips symbolic links and non-regular files."));
        return;
      }
      const children = await readNativeDirectory(absolute(relative));
      check();
      for (const child of children) {
        check();
        if (++entries > MAX_ENTRIES) { limit(relative); return; }
        const path = relative ? `${relative}/${child.name}` : child.name;
        if (!safeUsagePath(path)) { issue(path, t("Usage requires a folder selection with safe relative file paths.")); continue; }
        if (child.isSymlink) { issue(path, t("Usage skips symbolic links and non-regular files.")); continue; }
        if (child.isDirectory) await walk(path, depth + 1);
        else if (child.isFile) {
          const kind = usageKind(path);
          if (!kind) continue;
          if (scan.files.length >= MAX_FILES) { limit(path); return; }
          try {
            const info = await nativeLinkInfo(absolute(path));
            check();
            if (info.isSymlink || !info.isFile) {
              issue(path, t("Usage skips symbolic links and non-regular files."));
              continue;
            }
            await inspect(path, kind, info.size, () => readNativeFile(absolute(path)));
          } catch (error) {
            check();
            scan.files.push({ path, kind, error: errMsg(error) });
          }
        } else if (usageKind(path)) {
          issue(path, t("Usage skips symbolic links and non-regular files."));
        }
        if (stopped) return;
      }
    } catch (error) {
      check();
      issue(relative || scan.root, errMsg(error));
    }
  }
  await walk("", 0);
  return scan;
}

/** Read only an inventoried snapshot. Never follow a saved master hint.
 * Rechecking every ancestor prevents a replaced directory becoming a link. */
export async function readUsageFile(
  scan: UsageScan, path: string, signal: AbortSignal,
  budget = { remaining: ARCHIVE_BYTES },
): Promise<Uint8Array> {
  signal.throwIfAborted();
  const source = sources.get(scan);
  if (!source || !safeUsagePath(path) || !source.hashes.has(path)) {
    throw new Error(t("Choose the usage folder again before relinking."));
  }
  let bytes: Uint8Array;
  let reserved = 0;
  const reserve = (size: number) => {
    if (size > ARCHIVE_BYTES) throw new Error(t("Usage file exceeds the 256 MiB archive limit."));
    if (size > budget.remaining)
      throw new Error(t("Usage scan limit reached. Choose a smaller folder (1000 project files, 10000 entries, 32 folder levels or 512 MiB read)."));
    budget.remaining -= size;
    reserved = size;
  };
  if (typeof source.folder === "string") {
    const parts = path.split("/");
    for (let depth = 0; depth <= parts.length; depth++) {
      const info = await nativeLinkInfo(nativeUsagePath(scan.root, parts.slice(0, depth).join("/")));
      signal.throwIfAborted();
      if (info.isSymlink || (depth === parts.length ? !info.isFile : !info.isDirectory))
        throw new Error(t("Usage skips symbolic links and non-regular files."));
      if (depth === parts.length) reserve(info.size);
    }
    bytes = await readNativeFile(nativeUsagePath(scan.root, path));
  } else {
    const file = source.folder.find(item => item.webkitRelativePath === `${scan.root}/${path}`);
    if (!file) throw new Error(t("Choose the usage folder again before relinking."));
    reserve(file.size);
    bytes = await readArchiveFile(file);
  }
  signal.throwIfAborted();
  if (bytes.length > ARCHIVE_BYTES) {
    budget.remaining = 0;
    throw new Error(t("Usage file exceeds the 256 MiB archive limit."));
  }
  const extra = Math.max(0, bytes.length - reserved);
  if (extra > budget.remaining) {
    budget.remaining = 0;
    throw new Error(t("Usage scan limit reached. Choose a smaller folder (1000 project files, 10000 entries, 32 folder levels or 512 MiB read)."));
  }
  budget.remaining -= extra;
  if (await fingerprint(bytes) !== source.hashes.get(path))
    throw new Error(t("The label or matching master changed. Choose the folder again and review the new files."));
  signal.throwIfAborted();
  return bytes;
}

export interface UsageRepairReview {
  labelPath: string;
  masterPath: string;
  masterId: string;
  oldHint: string;
  newHint: string;
}
const reviews = new WeakMap<UsageRepairReview, UsageScan>();

function repairCandidate(scan: UsageScan, labelPath: string) {
  const entry = analyzeMasterUsage(scan).groups.flatMap((group) => group.labels).find((item) => item.label.path === labelPath);
  if (!scan.complete || scan.files.some((file) => file.kind === "master" && file.error && !file.id)
    || !entry || !["stale", "redirected"].includes(entry.status)
    || entry.masters.length !== 1 || entry.masters[0].error || !entry.label.hint) {
    throw new Error(t("Relinking requires a complete scan and one readable master with the saved ID."));
  }
  return { label: entry.label, master: entry.masters[0] };
}
function relativeMasterPath(label: string, master: string): string {
  const from = label.split("/").slice(0, -1);
  const to = master.split("/");
  while (from.length && to.length && from[0] === to[0]) { from.shift(); to.shift(); }
  return [...from.map(() => ".."), ...to].join("/");
}
async function recheckRepair(scan: UsageScan, labelPath: string, signal: AbortSignal): Promise<void> {
  const source = sources.get(scan);
  if (!source) throw new Error(t("Choose the usage folder again before relinking."));
  const before = repairCandidate(scan, labelPath);
  const fresh = await scanUsageFolder(source.folder, signal, () => {});
  const after = repairCandidate(fresh, labelPath);
  const hashes = sources.get(fresh)!.hashes;
  if (before.master.path !== after.master.path || before.master.id !== after.master.id
    || source.hashes.get(before.label.path) !== hashes.get(after.label.path)
    || source.hashes.get(before.master.path) !== hashes.get(after.master.path)) {
    throw new Error(t("The label or matching master changed. Choose the folder again and review the new files."));
  }
  signal.throwIfAborted();
}

/** Explicit review only. The saved ID is never changed or inferred from a path. */
export async function reviewUsageRepair(scan: UsageScan, labelPath: string, signal: AbortSignal): Promise<UsageRepairReview> {
  await recheckRepair(scan, labelPath, signal);
  const { label, master } = repairCandidate(scan, labelPath);
  const review: UsageRepairReview = Object.freeze({
    labelPath, masterPath: master.path, masterId: label.id!, oldHint: label.hint!,
    newHint: relativeMasterPath(labelPath, master.path),
  });
  reviews.set(review, scan);
  return review;
}

async function repairedBytes(scan: UsageScan, review: UsageRepairReview, signal: AbortSignal): Promise<Uint8Array> {
  await recheckRepair(scan, review.labelPath, signal);
  const bytes = await readUsageFile(scan, review.labelPath, signal);
  return repairUsageLabel(bytes, review.masterId, review.oldHint, review.newHint);
}

/** Confirmation creates a new sibling label only. Neither originals, masters,
 * nor library records are written. Revalidate after the native save picker. */
export async function saveUsageRepair(review: UsageRepairReview, signal: AbortSignal): Promise<string | null> {
  signal.throwIfAborted();
  const scan = reviews.get(review);
  if (!scan) throw new Error(t("Choose the usage folder again before relinking."));
  const name = review.labelPath.split("/").pop()!.replace(/\.label$/i, "-relinked.label");
  if (scan.native) {
    return saveNativeLabelCopy(nativeUsagePath(scan.root, review.labelPath).replace(/[^/\\]+$/, name), async () => repairedBytes(scan, review, signal));
  }
  const bytes = await repairedBytes(scan, review, signal);
  signal.throwIfAborted();
  const url = URL.createObjectURL(new Blob([bytesPart(bytes)], { type: "application/zip" }));
  const link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return name;
}
