// tabs.ts — pure workspace-tab logic for the shell (TabsShell.tsx): the
// tab-strip state machine plus the shell/editor contract helpers, all
// plain functions importing no React (like history.ts), so every rule is
// testable without a DOM renderer. The shell owns a TabsState in useState
// and applies the transitions on user events. Editors report TabMeta
// upward through onMeta; the shell never reaches into editor internals.
export type TabMeta = {
  title: string;            // the beer name as typed; "Untitled" while blank
  dirty: boolean;           // the editor's dirty flag (Save enabled); false = matches an opened/saved file
  edited: boolean;          // any user mutation since mount/open — gates close prompts
  masterUnsaved: boolean;   // the master differs from its last open/save — ⌘S doesn't write it
  filePath: string | null;  // Tauri path identity, for OS-open dedupe
  exporting: boolean;       // an export is running — holds a quit until it ends
  exportFailures: number;   // failed exports so far, so a held quit can tell its export failed
};
export type Tab = TabMeta & { id: number };
/** `recent`: the hidden tabs shown most recently, newest first, which alone
 *  keep their decoded preview source (useRenderSource's keepSource). */
export type TabsState = { tabs: Tab[]; active: number; recent: number[]; nextId: number };

// ponytail: a count bound, not a byte bound. Each kept tab holds its preview
// art plus custom rasters at natural size (4876x3076 is ~60 MB decoded, #738),
// so 2 hidden + the front tab is the ceiling; measure memory before raising it.
const KEPT_SOURCES = 2;

/** `recent` once `next` comes forward: the outgoing front tab first, then the
 *  rest, minus the newcomer, capped at KEPT_SOURCES. */
const shown = (s: TabsState, next: number): number[] =>
  [s.active, ...s.recent].filter((id) => id !== next).slice(0, KEPT_SOURCES);

// dirty starts true, edited false: a fresh default document has Save enabled
// and counts as pristine (isPristine), but closing it must not prompt.
// `untitled` is its title until the editor reports one: the shell passes the
// UI language's word, so the window isn't titled in English first.
const fresh = (id: number, untitled: string): Tab => ({
  id, title: untitled, dirty: true, edited: false, masterUnsaved: false, filePath: null, exporting: false, exportFailures: 0,
});

export function initialTabs(untitled = "Untitled"): TabsState {
  return { tabs: [fresh(1, untitled)], active: 1, recent: [], nextId: 2 };
}

export function addTab(s: TabsState, untitled = "Untitled"): TabsState {
  return { tabs: [...s.tabs, fresh(s.nextId, untitled)], active: s.nextId, recent: shown(s, s.nextId), nextId: s.nextId + 1 };
}

export function activateTab(s: TabsState, id: number): TabsState {
  return id !== s.active && s.tabs.some((t) => t.id === id) ? { ...s, active: id, recent: shown(s, id) } : s;
}

export function updateTabMeta(s: TabsState, id: number, meta: Partial<TabMeta>): TabsState {
  const tab = s.tabs.find((t) => t.id === id);
  // Same-value patches return the same state, so a repeated report from an
  // editor costs no re-render.
  if (!tab || (Object.keys(meta) as (keyof TabMeta)[]).every((k) => Object.is(tab[k], meta[k])))
    return s;
  return { ...s, tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...meta } : t)) };
}

/** Remove a tab. If it was active, the right neighbor takes over (left when
 *  it was last) — browser convention. Closing the only tab replaces it with
 *  a fresh Untitled one: the app always shows a document. */
export function closeTab(s: TabsState, id: number, untitled = "Untitled"): TabsState {
  const i = s.tabs.findIndex((t) => t.id === id);
  if (i < 0) return s;
  const tabs = s.tabs.filter((t) => t.id !== id);
  if (tabs.length === 0)
    return { tabs: [fresh(s.nextId, untitled)], active: s.nextId, recent: [], nextId: s.nextId + 1 };
  const active = s.active === id ? tabs[Math.min(i, tabs.length - 1)].id : s.active;
  return { ...s, tabs, active, recent: s.recent.filter((r) => r !== id && r !== active) };
}

/** Unsaved work worth prompting about (close dialog, window title dot,
 *  beforeunload, the updater's restart warning): touched by the user AND
 *  either the label is dirty or the master holds edits only Save Master
 *  writes — a label Save leaves those in memory (issue #77). A fresh
 *  Untitled tab boots dirty (Save enabled) but closes silently. */
export const unsaved = (t: Pick<TabMeta, "dirty" | "edited" | "masterUnsaved">) =>
  t.edited && (t.dirty || t.masterUnsaved);

/** Untouched and not from a file — safe to reuse for an open. `dirty` stays
 *  true until an open or save succeeds, so it covers the picker and
 *  file-input opens that leave filePath null (issue #83). */
export const isPristine = (t: Tab) => !t.edited && t.dirty;

/** Where an opened .label lands: the tab already holding that path (OS
 *  opens carry one; picker opens without a path skip this), else a pristine
 *  active tab, else a new tab. The ONE spelling of the routing rule — both
 *  of the shell's open entry points go through it.
 *  `busy` marks tabs already spoken for (the shell passes "has a queued
 *  open"): a busy tab is never reused, so two rapid opens can't share one
 *  editor — and a browser handle-open, whose tab stays pristine until the
 *  open completes and clears `dirty`, still claims its tab.
 *  `queuedPath` exposes the path of a tab's queued-but-uncompleted open:
 *  tab.filePath stays null until the async open finishes, so without it a
 *  re-delivered OS open (the Rust side queues rapid double-clicks) would
 *  mint a second tab editing the same file. */
export type OpenRoute = { focus: number } | { reuse: number } | { open: "new" };
export function routeFileOpen(
  s: TabsState, path?: string, busy?: (id: number) => boolean,
  queuedPath?: (id: number) => string | undefined,
): OpenRoute {
  if (path) {
    const existing = s.tabs.find((t) => t.filePath === path || queuedPath?.(t.id) === path);
    if (existing) return { focus: existing.id };
  }
  const active = s.tabs.find((t) => t.id === s.active);
  if (active && isPristine(active) && !busy?.(active.id)) return { reuse: active.id };
  return { open: "new" };
}

/** Builds DocumentEditor's memo comparator (the editor passes the result
 *  to React.memo): shallow compare, except `ignoredWhenHidden` between two
 *  HIDDEN renders — DPI/bleed scrubs replace the render-settings object per
 *  frame and a hidden editor has no use for it (its build effect bails on
 *  !active; it repaints on activation). A factory taking `keyof P`, not a
 *  hardcoded string: the caller names the ignored prop against its real
 *  props type, so renaming that prop fails to compile instead of silently
 *  degrading the bail. */
export function makeHiddenPropsEqual<P extends { active: boolean }>(
  ignoredWhenHidden: keyof P & string,
) {
  return (prev: P, next: P): boolean => {
    for (const key of Object.keys(next) as (keyof P)[]) {
      if (key === ignoredWhenHidden && !prev.active && !next.active) continue;
      if (!Object.is(prev[key], next[key])) return false;
    }
    return true;
  };
}
