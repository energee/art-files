// app-ux-commands-dom.test.tsx — the editor's command table and header, end
// to end: ⌘= (or ⌘+) / ⌘- / ⌘0 zoom the preview; the palette offers Add …
// Layer and Remove Layer, and Delete/Backspace removes the selection outside
// a text field or a focused button; the Layers list marks an invalid layer
// with an error dot (what an export on a blocked label says is in
// export-blocked-toast-dom.test.tsx); the PDF exports don't wait for the
// preview; and the picker reflects changes in Master Library.
// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import { packLabel } from "../src/model/files";
import { setLanguage } from "../src/i18n";
import { mountToaster, settle, shown, toastTitles, unmountToaster } from "./real-timer-toaster";

// The preview's font load never settles here (unless a test makes it fail),
// so the preview stays "rendering" throughout.
const fonts = vi.hoisted(() => ({
  pending: new Promise<never>(() => {}), fail: false, loads: 0,
  exportLoad: null as Promise<never> | null,
}));
// Written against the Lolev layers and its "lolev" id (barcode, QR, Collab),
// so the shipped master is swapped for the Lolev fixture here.
vi.mock("../src/model/starterLayers", async () => ({ starterMaster: (await import("./fixtures/lolevMaster")).lolevMaster }));
vi.mock("../src/masterCache", () => ({ cacheMaster: async () => {}, cachedMaster: async () => null, dropCachedMaster: async () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
// The stub keeps its props so a test can open an in-place session.
const preview = vi.hoisted(() => ({ props: null as null | { onEditSession: (id: string | null) => void } }));
vi.mock("../src/components/PreviewCompare", () => ({
  SNAP_PT: 6, PreviewCompare: (p: typeof preview.props) => { preview.props = p; return null; },
}));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: () => {
    fonts.loads++;
    return fonts.fail ? Promise.reject(new Error("font file is gone")) : fonts.pending;
  },
  loadFonts: () => fonts.exportLoad,
  labelFontCss: () => "sans-serif",
}));
const { DocumentEditor } = await import("../src/App");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => undefined;

const editorProps = (): ComponentProps<typeof DocumentEditor> => ({
  active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta: vi.fn(),
  saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
  onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
  onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
});

let cleanup: (() => Promise<void>) | null = null;
beforeEach(() => { localStorage.clear(); fonts.fail = false; fonts.loads = 0; });
afterEach(async () => {
  await cleanup?.(); cleanup = null; await unmountToaster(); document.body.replaceChildren(); localStorage.clear();
  fonts.exportLoad = null;
  await setLanguage("en");
});

async function mount(over: Partial<ComponentProps<typeof DocumentEditor>> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const props = { ...editorProps(), ...over };
  await act(async () => { root.render(createElement(DocumentEditor, props)); });
  cleanup = async () => { await act(async () => root.unmount()); container.remove(); };
  return { container, rerender: (p: Partial<ComponentProps<typeof DocumentEditor>>) =>
    act(async () => { root.render(createElement(DocumentEditor, { ...props, ...p })); }) };
}

const press = async (init: KeyboardEventInit, target: EventTarget = document.body) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
};
const zoomPct = (c: HTMLElement) => Number((c.querySelector('[aria-label="Zoom percentage"]') as HTMLInputElement).value);
const rowSelected = (c: HTMLElement, id: string) =>
  c.querySelector(`[data-layer-id="${id}"] [data-slot="sidebar-menu-button"]`)?.getAttribute("aria-pressed") === "true";

/** Open the ⌘K palette and return its rows' text. */
async function paletteRows(): Promise<string[]> {
  await press({ key: "k", metaKey: true });
  await vi.waitFor(() => expect(document.querySelector("[data-slot=command-item]")).not.toBeNull(), { timeout: 30000 });
  return [...document.querySelectorAll("[data-slot=command-item]")].map((el) => el.textContent ?? "");
}

it("zooms the preview in, out and back to fit with ⌘=, ⌘- and ⌘0", async () => {
  const { container } = await mount();
  expect(zoomPct(container)).toBe(100);
  expect(await press({ key: "=", metaKey: true })).toBe(true);
  expect(zoomPct(container)).toBeGreaterThan(100);
  const zoomed = zoomPct(container);
  await press({ key: "=", metaKey: true });
  expect(zoomPct(container)).toBeGreaterThan(zoomed);
  await press({ key: "-", metaKey: true });
  expect(zoomPct(container)).toBe(zoomed);
  await press({ key: "0", metaKey: true });
  expect(zoomPct(container)).toBe(100);
  // Fitted is the floor: zooming out from it stays fitted.
  await press({ key: "-", metaKey: true });
  expect(zoomPct(container)).toBe(100);
});

// ⌘+ is Zoom In too: "+" is Shift+= on a US keyboard and its own key on
// many others, and it is the zoom-in key every other app answers to.
it("zooms in with ⌘+ as well as ⌘=", async () => {
  const { container } = await mount();
  expect(await press({ key: "+", metaKey: true, shiftKey: true })).toBe(true);
  expect(zoomPct(container)).toBeGreaterThan(100);
  const zoomed = zoomPct(container);
  await press({ key: "+", metaKey: true });
  expect(zoomPct(container)).toBeGreaterThan(zoomed);
});

it("does not zoom the tab behind an open dialog", async () => {
  const { container } = await mount();
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("data-slot", "dialog-content");
  document.body.appendChild(dialog);
  await press({ key: "=", metaKey: true });
  expect(zoomPct(container)).toBe(100);
});

it("respects claimed keys and composition, and a held duplicate or undo acts only once", async () => {
  const { container } = await mount();
  const names = () => [...container.querySelectorAll<HTMLElement>("[data-layer-id]")].map(el => el.dataset.layerId);
  const before = names();
  const row = container.querySelector<HTMLElement>('[data-layer-id="name"] [data-slot="sidebar-menu-button"]')!;
  await act(async () => row.click());
  const menu = container.querySelector<HTMLElement>('[data-slot="menubar-trigger"]')!;
  await act(async () => menu.focus());
  menu.addEventListener("keydown", event => event.preventDefault(), { once: true });
  await press({ key: "d", ctrlKey: true }, menu);
  await press({ key: "d", ctrlKey: true, isComposing: true });
  await press({ key: "Backspace", isComposing: true });
  expect(names()).toEqual(before);
  await press({ key: "=", ctrlKey: true }, menu);
  expect(zoomPct(container)).toBeGreaterThan(100);
  await press({ key: "d", ctrlKey: true }, menu);
  const duplicated = names();
  expect(duplicated.filter(id => !before.includes(id))).toHaveLength(1);
  await press({ key: "d", ctrlKey: true, repeat: true });
  await press({ key: "z", ctrlKey: true, isComposing: true });
  await press({ key: "z", ctrlKey: true, repeat: true });
  expect(names()).toEqual(duplicated);
  await press({ key: "z", ctrlKey: true });
  expect(names()).toEqual(before);
});

it.each([{ metaKey: true }, { ctrlKey: true }])("duplicates one selected layer with D and %o", async (mods) => {
  const { container } = await mount();
  const row = (id: string) => container.querySelector<HTMLElement>(`[data-layer-id="${id}"] [data-slot="sidebar-menu-button"]`)!;
  const ids = () => [...container.querySelectorAll<HTMLElement>("[data-layer-id]")].map((el) => el.dataset.layerId!);
  const original = ids();
  const duplicate = () => press({ key: "d", ...mods });
  await duplicate();
  await act(async () => row("background").click());
  await duplicate();
  expect(ids()).toEqual(original);
  await act(async () => row("name").click());
  expect(await duplicate()).toBe(true);
  const copy = ids().find((id) => !original.includes(id))!;
  expect(ids().filter((id) => id !== copy)).toEqual(original);
  expect(row(copy).textContent).toContain("Name copy");
  expect(rowSelected(container, copy)).toBe(true);
  await press({ key: "z", ...mods });
  expect(ids()).toEqual(original);
});

it.each([{ metaKey: true }, { ctrlKey: true }])("renames, hides and locks the selected layer with %o", async (mods) => {
  const { container } = await mount();
  const row = container.querySelector<HTMLElement>('[data-layer-id="name"]')!;
  await act(async () => row.querySelector<HTMLElement>('[data-slot="sidebar-menu-button"]')!.click());
  await press({ key: "r", ...mods });
  await vi.waitFor(() => expect(row.querySelector("input")).toBe(document.activeElement));
  const input = row.querySelector("input")!;
  input.value = "Brand";
  await press({ key: "Enter" }, input);
  expect(row.textContent).toContain("Brand");
  for (const [key, label] of [["H", "Brand: enabled"], ["L", "Lock Brand"]]) {
    const state = () => row.querySelector(`[aria-label="${label}"]`)!.getAttribute("aria-pressed");
    const before = state();
    expect(await press({ key, shiftKey: true, ...mods })).toBe(true);
    expect(state()).toBe(before === "true" ? "false" : "true");
    await press({ key, shiftKey: true, ...mods });
    expect(state()).toBe(before);
  }
});

it("removes the selected layer with Delete or Backspace, but not while typing", async () => {
  const { container } = await mount();
  const select = (id: string) => act(async () => {
    (container.querySelector(`[data-layer-id="${id}"] [data-slot="sidebar-menu-button"]`) as HTMLElement).click();
  });
  await select("barcode");
  expect(rowSelected(container, "barcode")).toBe(true);
  const input = document.createElement("input");
  container.appendChild(input);
  input.focus();
  expect(await press({ key: "Backspace" }, input)).toBe(false);
  expect(container.querySelector('[data-layer-id="barcode"]')).not.toBeNull();
  input.remove();
  // A focused button (a toolbar control, a toast's action) owns the key too.
  const button = document.createElement("button");
  container.appendChild(button);
  button.focus();
  expect(await press({ key: "Backspace" }, button)).toBe(false);
  expect(container.querySelector('[data-layer-id="barcode"]')).not.toBeNull();
  button.remove();
  expect(await press({ key: "Delete" })).toBe(true);
  expect(container.querySelector('[data-layer-id="barcode"]')).toBeNull();
  await select("qr");
  await press({ key: "Backspace" });
  expect(container.querySelector('[data-layer-id="qr"]')).toBeNull();
  // Nothing selected: the key is left alone.
  expect(await press({ key: "Delete" })).toBe(false);
});

// An in-place session can lose focus to <body> (a press beside its box), but
// the layer's keys still belong to the session: Backspace is not Remove Layer
// and the arrows don't nudge the layer being typed into.
it("leaves Delete and the arrows alone while an in-place session is open", async () => {
  const { container } = await mount();
  await act(async () => {
    (container.querySelector('[data-layer-id="barcode"] [data-slot="sidebar-menu-button"]') as HTMLElement).click();
  });
  (document.activeElement as HTMLElement | null)?.blur();
  expect(await press({ key: "ArrowLeft" })).toBe(true);
  await act(async () => { preview.props!.onEditSession("barcode"); });
  expect(await press({ key: "Backspace" })).toBe(false);
  expect(await press({ key: "ArrowLeft" })).toBe(false);
  expect(container.querySelector('[data-layer-id="barcode"]')).not.toBeNull();
  await act(async () => { preview.props!.onEditSession(null); });
  expect(await press({ key: "Backspace" })).toBe(true);
  expect(container.querySelector('[data-layer-id="barcode"]')).toBeNull();
});

it("offers Add … Layer and Remove Layer in the palette", async () => {
  await mount();
  const rows = await paletteRows();
  for (const label of ["Add Text Layer", "Add Image Layer", "Add Mask Layer", "Add Barcode Layer", "Add QR Layer", "Remove Layer"])
    expect(rows.some((r) => r.startsWith(label)), label).toBe(true);
});

// The PDF builds load their own fonts and full-size art; the preview's
// render source is not an input, so the exports don't wait for it.
it("offers the combined PDF and its As… row while the preview is still rendering", async () => {
  await mount();
  await paletteRows();
  const items = [...document.querySelectorAll<HTMLElement>("[data-slot=command-item]")];
  for (const label of ["Export PDF", "Export PDF As…", "Export PSD", "Export PSD As…", "Export Illustrator (.ai)", "Export Illustrator (.ai) As…"]) {
    const shortcut = (el: HTMLElement) => el.querySelector("[data-slot=command-shortcut]")?.textContent ?? "";
    const row = items.find((el) => el.textContent?.replace(shortcut(el), "") === label);
    expect(row, label).toBeDefined();
    expect(row!.getAttribute("data-disabled"), label).not.toBe("true");
    if (label.includes("Illustrator")) expect(row!.querySelector("[data-slot=command-shortcut]")).toBeNull();
  }
  expect(items.some((el) => el.textContent?.startsWith("Export PDFs"))).toBe(false);
  expect(items.some((el) => el.textContent?.startsWith("Export PSDs"))).toBe(false);
});

// Settings → Export as (Art + mask): ⌘E / ⇧⌘E move to the pairs, the single PDF
// plates show, and the one-file exports go.
it("with two-file export on, ⌘E and ⇧⌘E export the pairs", async () => {
  await mount({ render: { ...DEFAULT_RENDER, twoFilePdfExport: true } });
  await paletteRows();
  const rows = paletteGroups().Export;
  expect(rows).toEqual(expect.arrayContaining([
    expect.stringMatching(/^Export PDFs(?:⌘|Ctrl\+)E$/),
    expect.stringMatching(/^Export PSDs(?:⇧⌘|Ctrl\+Shift\+)E$/),
    "Export Label PDF", "Export Mask PDF",
  ]));
  expect(rows.some(row => /^Export (PDF|PSD)(?!s)/.test(row))).toBe(false);
});

it.each([
  [false, "Export Illustrator (.ai)"],
  [false, "Export Illustrator (.ai) As…"],
  [true, "Export Illustrator (.ai)"],
  [true, "Export Illustrator (.ai) As…"],
] as const)("disables every export during an Illustrator build (pairs: %s, %s)", async (twoFilePdfExport, label) => {
  let rejectBuild!: (error: Error) => void;
  fonts.exportLoad = new Promise<never>((_, reject) => { rejectBuild = reject; });
  const { container } = await mount({ render: { ...DEFAULT_RENDER, twoFilePdfExport } });
  try {
    await paletteRows();
    expect(paletteRow(label).querySelector("[data-slot=command-shortcut]")).toBeNull();
    await act(async () => { paletteRow(label).click(); });
    expect(container.querySelector("[data-export-status]")?.textContent).toBe("Building Illustrator (.ai)…");
    expect(container.querySelector("[data-export-status] .animate-spin")).not.toBeNull();
    await paletteRows();
    const rows = [...document.querySelectorAll<HTMLElement>("[data-slot=command-item]")]
      .filter((row) => row.textContent?.startsWith("Export "));
    for (const row of rows) expect(row.getAttribute("data-disabled"), row.textContent ?? "").toBe("true");
  } finally {
    await act(async () => { rejectBuild(new Error("Export stopped")); });
    await vi.waitFor(() => expect(container.querySelector("[data-export-status]")?.textContent).toBe(""));
  }
});

it("localizes the Illustrator building status", async () => {
  let rejectBuild!: (error: Error) => void;
  fonts.exportLoad = new Promise<never>((_, reject) => { rejectBuild = reject; });
  await setLanguage("de");
  const { container } = await mount();
  try {
    await paletteRows();
    await act(async () => { paletteRow("Illustrator (.ai) exportieren").click(); });
    expect(container.querySelector("[data-export-status]")?.textContent).toBe("Illustrator-Datei (.ai) wird erstellt…");
  } finally {
    await act(async () => { rejectBuild(new Error("Export stopped")); });
    await vi.waitFor(() => expect(container.querySelector("[data-export-status]")?.textContent).toBe(""));
  }
});

it.each(["Export Illustrator (.ai)", "Export Illustrator (.ai) As…"])("explains a blocked label instead of starting %s", async (label) => {
  await mountToaster();
  const { container, rerender } = await mount();
  await rerender({ fileToOpen: badLabel() });
  await vi.waitFor(() => expect(container.querySelector('[data-layer-id="barcode"] [aria-label="Invalid value"]')).not.toBeNull());
  await paletteRows();
  expect(paletteRow(label).getAttribute("data-disabled")).not.toBe("true");
  await act(async () => { paletteRow(label).click(); });
  await shown("Can't export yet");
  expect(container.querySelector("[data-export-status]")?.textContent).toBe("");
});

it("shows a failed preview build's bare reason in one toast", async () => {
  fonts.fail = true;
  await mountToaster();
  await mount();
  await shown("font file is gone");
  // Asset assembly is debounced (150 ms) and loads the fonts again, failing the
  // same way: wait for that attempt, then let a duplicate toast land too.
  await vi.waitFor(() => expect(fonts.loads).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
  await settle();
  expect(toastTitles()).toEqual(["font file is gone"]);
}, 30_000);

it("adds a layer from the palette", async () => {
  const { container } = await mount();
  const ids = () => [...container.querySelectorAll<HTMLElement>("[data-layer-id]")].map((row) => row.dataset.layerId!);
  const before = ids();
  await paletteRows();
  const add = [...document.querySelectorAll<HTMLElement>("[data-slot=command-item]")]
    .find((el) => el.textContent?.startsWith("Add QR Layer"))!;
  await act(async () => { add.click(); });
  const added = ids().filter((id) => !before.includes(id));
  expect(added).toHaveLength(1);
  expect(ids().filter((id) => id !== added[0])).toEqual(before);
  expect(container.querySelector(`[data-layer-id="${added[0]}"]`)?.textContent).toContain("QR");
  expect(rowSelected(container, added[0])).toBe(true);
});

const badLabel = () => {
  const bytes = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { barcode: "123" } }, {});
  return { seq: 1, file: new File([bytes as unknown as BlobPart], "bad.label") };
};

it("marks the invalid layer's row in the Layers list", async () => {
  const { container, rerender } = await mount();
  await rerender({ fileToOpen: badLabel() });
  await vi.waitFor(() => expect(container.querySelector('[data-layer-id="barcode"] [aria-label="Invalid value"]')).not.toBeNull());
  expect(container.querySelector('[data-layer-id="name"] [aria-label="Invalid value"]')).toBeNull();
  // The marking is passive: nothing selects the layer until the user (or the
  // blocked export's Show layer action) does.
  expect(rowSelected(container, "barcode")).toBe(false);
});

// A per-beer override is this label's, saved by ⌘S: the picker's pink
// Save Master… button stays hidden, while File → Save Master… stays enabled
// so the override can still be promoted.
it("hides the picker's Save Master button for an override-only label", async () => {
  const onOpenSettled = vi.fn();
  const { container, rerender } = await mount({ onOpenSettled });
  const bytes = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {}, overrides: { name: { x: 10 } } }, {});
  await rerender({ fileToOpen: { seq: 1, file: new File([bytes as unknown as BlobPart], "moved.label") } });
  await vi.waitFor(() => expect(onOpenSettled).toHaveBeenCalled());
  expect(container.querySelector("#variant-save")).toBeNull();
  await paletteRows();
  expect(paletteRow("Save Master…").getAttribute("data-disabled")).not.toBe("true");
});

async function masterAction(container: HTMLElement, text: string) {
  const trigger = container.querySelector<HTMLElement>('[aria-label="Master actions"]')!;
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
      trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    trigger.click();
  });
  const command = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === text)!;
  await act(async () => command.click());
}

it("keeps the deleted variant's undo hint through the switch to base, then restores that variant in one step", async () => {
  const { container } = await mount();
  const picker = container.querySelector<HTMLButtonElement>("#master-picker")!;
  await act(async () => picker.click());
  const collab = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) => row.textContent?.includes("Collab"))!;
  await act(async () => collab.click());
  expect(picker.title).toContain("Collab");
  await masterAction(container, "Delete Variant");
  expect(picker.title).not.toContain("Collab");
  expect(container.querySelector("#master-picker-deleted")?.textContent).toContain("Deleted “Collab”");
  await press({ key: "z", metaKey: true });
  expect(picker.title).toContain("Collab");
  expect(container.querySelector("#master-picker-deleted")).toBeNull();
});

it("offers a fill-only label for explicit promotion without marking the master unsaved", async () => {
  const onOpenSettled = vi.fn();
  const { container, rerender } = await mount({ onOpenSettled });
  const bytes = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { name: "Juniper" } }, {});
  await rerender({ fileToOpen: { seq: 1, file: new File([bytes as unknown as BlobPart], "juniper.label") } });
  await vi.waitFor(() => expect(onOpenSettled).toHaveBeenCalled());
  expect(container.querySelector("#variant-save")).toBeNull();
  await masterAction(container, "Save Master…");
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Juniper"));
  expect(document.querySelector('[data-row="promote-name-lines-value"]')?.getAttribute("aria-checked")).toBe("false");
});

it("shows masters added elsewhere when its tab comes back to the front", async () => {
  const { container, rerender } = await mount();
  await rerender({ active: false });
  const { rememberMaster } = await import("../src/masters");
  const { lolevMaster } = await import("./fixtures/lolevMaster");
  await rememberMaster({ ...lolevMaster(), id: "master-other", name: "Another Brewery" }, "other.master");
  await rerender({ active: true });
  await act(async () => { (container.querySelector("#master-picker") as HTMLElement).click(); });
  expect([...document.querySelectorAll("[role=option]")].some((o) => o.textContent?.includes("Another Brewery"))).toBe(true);
});

it("restores an entry removed in Master Library without switching the current label", async () => {
  const { rememberMaster } = await import("../src/masters");
  const { lolevMaster } = await import("./fixtures/lolevMaster");
  await rememberMaster({ ...lolevMaster(), id: "master-other", name: "Another Brewery" }, "other.master", undefined, { applied: false });
  const { container } = await mount();
  const picker = container.querySelector<HTMLElement>("#master-picker")!;
  const original = picker.textContent;
  await paletteRows();
  await act(async () => { paletteRow("Master Library…").click(); });
  const entry = () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Masters"] button')]
    .find(button => button.textContent?.includes("Another Brewery"));
  const click = async (text: string) => {
    const button = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
        .find(button => !button.disabled && button.textContent?.trim() === text);
      if (!found) throw new Error(`Missing library action: ${text}`);
      return found;
    });
    await act(async () => { button.click(); });
  };
  await vi.waitFor(() => expect(entry()).toBeDefined());
  await act(async () => { entry()!.click(); });
  await click("Remove from library");
  await vi.waitFor(() => expect(entry()).toBeUndefined());
  await click("Undo");
  await vi.waitFor(() => expect(entry()).toBeDefined());
  await click("Close");
  expect(picker.textContent).toBe(original);
  await act(async () => { picker.click(); });
  expect([...document.querySelectorAll("[role=option]")].some(o => o.textContent?.includes("Another Brewery"))).toBe(true);
});

/** The palette's rows grouped under their headings, in order. */
function paletteGroups(): Record<string, string[]> {
  return Object.fromEntries([...document.querySelectorAll("[data-slot=command-group]")].map((group) => [
    group.querySelector("[cmdk-group-heading]")?.textContent ?? "",
    [...group.querySelectorAll("[data-slot=command-item]")].map((el) => el.textContent ?? ""),
  ]));
}
const paletteRow = (text: string) => [...document.querySelectorAll<HTMLElement>("[data-slot=command-item]")]
  .find((el) => el.textContent?.startsWith(text))!;

it("keeps shared design and label save commands together under File", async () => {
  await mount();
  await paletteRows();
  expect(paletteGroups().File).toEqual(expect.arrayContaining([
    "Open Master…", "Edit Master…", "Save Master…", expect.stringMatching(/^Save Label/),
  ]));
});

it("moves the accessible unit check when the operator changes units", async () => {
  await mount();
  await paletteRows();
  const checked = (name: string) => !!paletteRow(name).querySelector('[role="img"][aria-label="On"]');
  const choice = checked("Inches") ? "Millimetres" : "Inches";
  await act(async () => paletteRow(choice).click());
  await paletteRows();
  expect(paletteGroups().Units.filter(checked)).toEqual([choice]);
});

it("finds a view or theme row by its old palette wording and its menu", async () => {
  await mount();
  await paletteRows();
  const input = document.querySelector("[data-slot=command-input]") as HTMLInputElement;
  const search = async (text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return [...document.querySelectorAll("[data-slot=command-item]")].map((el) => el.textContent ?? "");
  };
  expect((await search("preview: mask")).some((r) => r.startsWith("Mask"))).toBe(true);
  expect((await search("hide rulers")).some((r) => r.startsWith("Rulers"))).toBe(true);
  expect((await search("view can")).some((r) => r.startsWith("Can"))).toBe(true);
  expect((await search("appearance dark"))).toEqual(["Dark"]);
  expect((await search("theme")).length).toBe(3);
});

it("toggles the Layers sidebar from the palette and names ⌘B on its trigger", async () => {
  const { container } = await mount();
  const sidebar = () => container.querySelector("[data-slot=sidebar]")!.getAttribute("data-state");
  expect(sidebar()).toBe("expanded");
  expect(container.querySelector("[data-slot=sidebar-trigger]")?.getAttribute("title")).toBe("Layers (Ctrl+B)");
  // Its accessible name matches the tooltip, not shadcn's "Toggle Sidebar".
  expect(container.querySelector("[data-slot=sidebar-trigger]")?.getAttribute("aria-label")).toBe("Layers");
  await paletteRows();
  await act(async () => { paletteRow("Layers").click(); });
  expect(sidebar()).toBe("collapsed");
  // ⌘B still goes through the provider's guarded listener.
  await press({ key: "b", metaKey: true });
  expect(sidebar()).toBe("expanded");
});

it("opens readable history after a real name draft, selects states and preserves keyboard undo", async () => {
  const onMeta = vi.fn();
  const saveSlot: { current: (() => Promise<boolean>) | null } = { current: null };
  const { container } = await mount({ onMeta, saveSlot });
  const row = () => container.querySelector<HTMLElement>('[data-layer-id="name"] [data-slot="sidebar-menu-button"]')!;
  await act(async () => row().click());
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label$=": Layer properties"]')!.click());
  const input = document.querySelector<HTMLInputElement>('[aria-label="Layer name"]')!;
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Juniper headline");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.hasAttribute("data-draft")).toBe(true);
  expect(row().textContent).not.toContain("Juniper headline");
  await paletteRows();
  await act(async () => paletteRow("Edit history…").click());
  await vi.waitFor(() => expect(document.querySelector('ol[aria-label="Editing states"]')).not.toBeNull());
  const history = document.querySelector('ol[aria-label="Editing states"]')!.closest('[role="dialog"]')!;
  const states = () => [...history.querySelectorAll<HTMLButtonElement>("ol button")];
  expect(states().at(-1)?.textContent).toContain("Juniper headline: Layer name");
  expect(states().at(-1)?.getAttribute("aria-current")).toBe("step");
  await vi.waitFor(() => expect(document.activeElement).toBe(states().at(-1)));
  await act(async () => states()[0].click());
  expect(row().textContent).not.toContain("Juniper headline");
  expect(states()[0].getAttribute("aria-current")).toBe("step");
  await press({ key: "z", metaKey: true, shiftKey: true });
  expect(states()[0].getAttribute("aria-current")).toBe("step"); // modal owns keyboard
  const redo = [...history.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Redo")!;
  await act(async () => redo.click());
  expect(row().textContent).toContain("Juniper headline");
  expect(states().at(-1)?.getAttribute("aria-current")).toBe("step");
  const close = [...history.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Close")!;
  await act(async () => close.click());
  await vi.waitFor(() => expect(document.querySelector('ol[aria-label="Editing states"]')).toBeNull());
  await act(async () => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  await press({ key: "z", metaKey: true });
  expect(row().textContent).not.toContain("Juniper headline");
  await press({ key: "z", metaKey: true, shiftKey: true });
  expect(row().textContent).toContain("Juniper headline");
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  expect(onMeta.mock.lastCall?.[0].dirty).toBe(false);
  await paletteRows();
  await act(async () => paletteRow("Edit history…").click());
  const current = document.querySelector<HTMLButtonElement>('ol [aria-current="step"]')!;
  await act(async () => current.click());
  expect(onMeta.mock.lastCall?.[0].dirty).toBe(false);
  await act(async () => document.querySelector<HTMLButtonElement>('ol[aria-label="Editing states"] button')!.click());
  expect(onMeta.mock.lastCall?.[0].dirty).toBe(true);
});

it("switches the appearance from the palette", async () => {
  await mount();
  await paletteRows();
  await act(async () => { paletteRow("Dark").click(); });
  expect(document.documentElement.dataset.theme).toBe("dark");
  await paletteRows();
  await act(async () => { paletteRow("System").click(); });
  expect(document.documentElement.dataset.theme).toBeUndefined();
});
