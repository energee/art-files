// tabs.test.ts — pins the pure tab-strip transitions (src/tabs.ts): id
// assignment, neighbor activation on close, the always-one-tab rule, and
// routeFileOpen's focus/reuse/new routing for OS file-opens.
import { describe, expect, test } from "vitest";
import {
  activateTab, addTab, closeTab, initialTabs, isPristine,
  makeHiddenPropsEqual, routeFileOpen, unsaved, updateTabMeta,
} from "@/tabs";

const opened = (path: string) =>
  ({ title: path, dirty: false, edited: false, masterUnsaved: false, filePath: path });

// Issue #77: ⌘S writes only the .label; a master edit (an added layer) lives
// on in memory until Save Master, so it must keep the close prompt armed.
describe("unsaved", () => {
  const tab = { dirty: false, edited: true, masterUnsaved: false };
  test("a saved label with no pending master edits closes silently", () => {
    expect(unsaved(tab)).toBe(false);
  });
  test("a saved label with an unsaved master edit still prompts", () => {
    expect(unsaved({ ...tab, masterUnsaved: true })).toBe(true);
  });
  test("an untouched tab never prompts, whatever its flags", () => {
    expect(unsaved({ dirty: true, edited: false, masterUnsaved: true })).toBe(false);
  });
});

describe("tab transitions", () => {
  test("boots with one active Untitled tab", () => {
    const s = initialTabs();
    expect(s.tabs).toHaveLength(1);
    expect(s.active).toBe(s.tabs[0].id);
    expect(s.tabs[0].title).toBe("Untitled");
  });

  test("recent holds the last two hidden tabs shown, newest first", () => {
    const one = initialTabs();
    expect(one.recent).toEqual([]);
    const two = addTab(one);
    expect(two.recent).toEqual([1]);
    const three = addTab(two);
    expect(three.recent).toEqual([2, 1]);
    const four = addTab(three);
    expect(four.recent).toEqual([3, 2]); // tab 1 falls off the bound
    // Coming forward leaves the list; the tab it replaces goes to the front.
    expect(activateTab(four, 2).recent).toEqual([4, 3]);
    // Re-activating the front tab is no switch, so it can't evict a kept one.
    expect(activateTab(four, four.active)).toBe(four);
  });

  test("closing a tab frees its recent slot, and the tab taking over leaves it", () => {
    const s = addTab(addTab(initialTabs())); // active 3, recent [2, 1]
    expect(closeTab(s, 1).recent).toEqual([2]);
    // Closing the active 3 brings 2 forward (left neighbor, 3 was last).
    expect(closeTab(s, 3)).toMatchObject({ active: 2, recent: [1] });
  });

  test("addTab appends and activates, ids never repeat", () => {
    let s = initialTabs();
    const first = s.active;
    s = addTab(s);
    expect(s.tabs).toHaveLength(2);
    expect(s.active).not.toBe(first);
    const closedId = s.active;
    s = closeTab(s, closedId);
    s = addTab(s);
    expect(s.active).toBeGreaterThan(closedId);
    expect(s.tabs.map((t) => t.id)).not.toContain(closedId);
  });

  test("activateTab ignores unknown ids", () => {
    const s = initialTabs();
    expect(activateTab(s, 999)).toBe(s);
  });

  test("closing the active tab activates the right neighbor, left at the end", () => {
    const s = addTab(addTab(initialTabs())); // ids 1,2,3 — active 3
    const mid = activateTab(s, 2);
    expect(closeTab(mid, 2).active).toBe(3); // right neighbor
    expect(closeTab(s, 3).active).toBe(2);   // was last — left neighbor
  });

  test("closing an inactive tab keeps the active one", () => {
    const s = addTab(initialTabs());
    expect(closeTab(s, s.tabs[0].id).active).toBe(s.active);
  });

  test("closing the only tab replaces it with a fresh Untitled tab", () => {
    const s = initialTabs();
    const next = closeTab(s, s.active);
    expect(next.tabs).toHaveLength(1);
    expect(next.tabs[0].id).not.toBe(s.active);
    expect(isPristine(next.tabs[0])).toBe(true);
  });

  test("updateTabMeta patches one tab", () => {
    const s0 = addTab(initialTabs());
    const s = updateTabMeta(s0, s0.tabs[0].id, { title: "Saved beer", dirty: false });
    expect(s.tabs[0]).toMatchObject({ title: "Saved beer", dirty: false });
    expect(s.tabs[1]).toEqual(s0.tabs[1]);
    expect(s0.tabs[0]).toMatchObject({ title: "Untitled", dirty: true });
    expect(s.active).toBe(s0.active);
  });

  test("updateTabMeta bails on a no-op patch", () => {
    const s0 = initialTabs();
    expect(updateTabMeta(s0, s0.tabs[0].id, { title: "Untitled" })).toBe(s0);
    expect(updateTabMeta(s0, 999, { dirty: false })).toBe(s0);
  });
});

describe("routeFileOpen", () => {
  test("focuses the tab already holding the path", () => {
    let s = addTab(initialTabs());
    s = updateTabMeta(s, s.tabs[0].id, opened("/a.label"));
    expect(routeFileOpen(s, "/a.label")).toEqual({ focus: s.tabs[0].id });
  });

  test("reuses a pristine active tab", () => {
    const s = initialTabs();
    expect(routeFileOpen(s, "/a.label")).toEqual({ reuse: s.active });
  });

  test("without a path (picker opens) it still reuses pristine or opens new", () => {
    const s0 = initialTabs();
    expect(routeFileOpen(s0)).toEqual({ reuse: s0.active });
    const edited = updateTabMeta(s0, s0.active, { edited: true });
    expect(routeFileOpen(edited)).toEqual({ open: "new" });
  });

  test("edited or file-backed active tab means a new tab", () => {
    const s0 = initialTabs();
    const edited = updateTabMeta(s0, s0.active, { edited: true });
    expect(routeFileOpen(edited, "/a.label")).toEqual({ open: "new" });
    const backed = updateTabMeta(s0, s0.active, opened("/b.label"));
    expect(routeFileOpen(backed, "/a.label")).toEqual({ open: "new" });
  });

  test("a picker/input-opened tab (clean, no path) is not reused (#83)", () => {
    const s0 = initialTabs();
    const openedNoPath = updateTabMeta(s0, s0.active, { title: "IPA", dirty: false });
    expect(isPristine(openedNoPath.tabs[0])).toBe(false);
    expect(routeFileOpen(openedNoPath)).toEqual({ open: "new" });
    expect(routeFileOpen(openedNoPath, "/a.label")).toEqual({ open: "new" });
  });

  test("a busy tab is never reused — two rapid opens can't share an editor", () => {
    const s = initialTabs();
    expect(routeFileOpen(s, "/a.label", () => true)).toEqual({ open: "new" });
    expect(routeFileOpen(s, undefined, (id) => id === s.active)).toEqual({ open: "new" });
    // busy doesn't affect focus: the path's tab is the right target anyway.
    const backed = updateTabMeta(s, s.active, opened("/a.label"));
    expect(routeFileOpen(backed, "/a.label", () => true)).toEqual({ focus: s.active });
  });

  test("focuses a tab whose queued open holds the path (filePath still null)", () => {
    // OS re-delivery race: the first open is queued but hasn't completed, so
    // the tab's filePath is still null — the second delivery must focus that
    // tab, not mint a duplicate editor on the same file.
    const s = initialTabs();
    expect(routeFileOpen(
      s, "/a.label", (id) => id === s.active, (id) => (id === s.active ? "/a.label" : undefined),
    )).toEqual({ focus: s.active });
  });
});

describe("makeHiddenPropsEqual", () => {
  const props = (over: object) => ({
    active: false, render: { dpi: 600 }, fileToOpen: null as unknown, other: "x", ...over,
  });
  const hiddenEditorPropsEqual = makeHiddenPropsEqual<ReturnType<typeof props>>("render");
  test("ignores render churn between two hidden renders", () => {
    expect(hiddenEditorPropsEqual(props({}), props({ render: { dpi: 300 } }))).toBe(true);
  });
  test("render changes still re-render an active editor", () => {
    expect(hiddenEditorPropsEqual(
      props({ active: true }), props({ active: true, render: { dpi: 300 } }),
    )).toBe(false);
  });
  test("activation and any other prop change re-render", () => {
    expect(hiddenEditorPropsEqual(props({}), props({ active: true }))).toBe(false);
    expect(hiddenEditorPropsEqual(props({}), props({ fileToOpen: { seq: 1 } }))).toBe(false);
    expect(hiddenEditorPropsEqual(props({}), props({}))).toBe(true);
  });
});
