// recent.ts — File → Open Recent: the desktop's last ten .label paths, most
// recent first, kept in localStorage like the render settings (settings.ts).
// TabsShell records a path whenever a tab binds to one (a successful open or
// a Save As) and registers the opener; AppMenu lists the paths in the native
// menu and asks for an open here, because its props come from the editor.
import { readJson } from "@/settings";

const KEY = "labellab.recent";
const MAX = 10;

let listeners: (() => void)[] = [];
let opener: ((path: string) => void) | null = null;

/** The remembered paths, most recent first; [] when none or unreadable. */
export function recentLabels(): string[] {
  const raw = readJson(KEY);
  return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string") : [];
}

function write(list: string[]) {
  // A failed write (no localStorage, quota) only loses the menu entry.
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* see above */ }
  for (const listener of listeners) listener();
}

/** Move `path` to the top, dropping the oldest past ten. */
export function rememberRecent(path: string) {
  write([path, ...recentLabels().filter((p) => p !== path)].slice(0, MAX));
}

export function forgetRecent(path: string) {
  write(recentLabels().filter((p) => p !== path));
}

export function clearRecent() {
  write([]);
}

/** Calls `listener` after every change; returns the unsubscribe. */
export function subscribeRecent(listener: () => void): () => void {
  listeners = [...listeners, listener];
  return () => { listeners = listeners.filter((l) => l !== listener); };
}

/** TabsShell's open routing; returns the unregister. */
export function setRecentOpener(open: (path: string) => void): () => void {
  opener = open;
  return () => { if (opener === open) opener = null; };
}

/** Open a remembered path the way a Finder open does. */
export function openRecent(path: string) {
  opener?.(path);
}

/** Menu titles: the file name, plus the shortest distinguishing folder suffix
 *  when names match. Keep drive and root information when needed. */
export function recentTitles(paths: string[]): string[] {
  const entries = paths.map((path) => {
    // Backslashes are valid filename characters on macOS and Linux.
    const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
    const folders = path.split(windows ? /[\\/]/ : /\//);
    const name = folders.pop()!;
    const separator = windows && path.includes("\\") ? "\\" : "/";
    return { name, folders, separator };
  });

  return entries.map((entry) => {
    if (!entries.some((other) => other !== entry && other.name === entry.name)) return entry.name;

    let depth = 1;
    let folder = recentFolder(entry.folders, entry.separator, depth);
    while (depth < entry.folders.length && entries.some((other) =>
      other !== entry && other.name === entry.name &&
      recentFolder(other.folders, other.separator, depth) === folder)) {
      folder = recentFolder(entry.folders, entry.separator, ++depth);
    }
    return `${entry.name}: ${folder}`;
  });
}

function recentFolder(folders: string[], separator: string, depth: number): string {
  if (!folders.length) return ".";
  const suffix = folders.slice(-depth).join(separator);
  if (!suffix) return separator;
  return folders.length === 1 && /^[a-z]:$/i.test(suffix) ? suffix + separator : suffix;
}
