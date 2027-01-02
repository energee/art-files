// @vitest-environment happy-dom
// export-blocked-toast-dom.test.tsx — a blocked label explains itself where you
// try to export. Every export command stays enabled while the label is invalid
// (it greys out only while an export runs); choosing one builds nothing and
// shows the "Can't export yet" error toast with the reason and a Show layer
// action, which opens a collapsed Layers sidebar and selects the first layer
// that is invalid when it is clicked.
// The toast stays until it is dismissed or the label stops being blocked, a
// repeat attempt replaces it, and the invisible status region still announces
// when a label becomes blocked. The real editor runs on real timers with the
// real <Toaster /> beside it (tests/real-timer-toaster.ts).
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import { exportsRunning } from "../src/exportsRunning";
import { packLabel } from "../src/model/files";
import { buildPdfOffThread } from "../src/pdf/offThread";
import type { PdfJob } from "../src/pdf/offThread";
import { assets } from "./fixtures";
import { headerMessages, mountToaster, settle, shown, toastTitles, unmountToaster } from "./real-timer-toaster";

const build = vi.hoisted(() => ({ loadFonts: vi.fn<() => Promise<typeof assets.fonts>>() }));
// Written against the Lolev layers and its "lolev" id (barcode, QR, Collab),
// so the shipped master is swapped for the Lolev fixture here.
vi.mock("../src/model/starterLayers", async () => ({ starterMaster: (await import("./fixtures/lolevMaster")).lolevMaster }));
vi.mock("../src/masterCache", () => ({ cacheMaster: async () => {}, cachedMaster: async () => null, dropCachedMaster: async () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../src/components/PreviewCompare", () => ({ SNAP_PT: 6, PreviewCompare: () => null }));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: () => new Promise<never>(() => {}),
  labelFontCss: () => "sans-serif",
  loadFonts: build.loadFonts,
}));
// AI jobs still use the real fonts, validation and planner. Only the worker's
// CPU-heavy outline expansion is replaced, so a job can pause during an edit.
vi.mock("../src/pdf/offThread", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/pdf/offThread")>(),
  buildPdfOffThread: vi.fn(async (_job: PdfJob) => new Uint8Array([65, 73])),
}));
// Loaded once up front so an export that does start finds the module ready.
await import("../src/pdf/build");
const { DocumentEditor } = await import("../src/App");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => undefined;

const pick = vi.fn();
let cleanup: (() => Promise<void>) | null = null;
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("showSaveFilePicker", pick);
  build.loadFonts.mockResolvedValue(assets.fonts);
});
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
  await unmountToaster();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  pick.mockReset();
  build.loadFonts.mockReset();
  localStorage.clear();
});

type EditorProps = ComponentProps<typeof DocumentEditor>;
/** One editor in its own container, beside whatever else is mounted (the
 *  toaster is mount()'s to add). `draw` renders it again without act(), for a
 *  test that must change several editors inside one act. */
async function mountEditor(over: Partial<EditorProps> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const props: EditorProps = {
    active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta: vi.fn(),
    saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
    onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
    onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(), ...over,
  };
  await act(async () => { root.render(createElement(DocumentEditor, props)); });
  const before = cleanup;
  cleanup = async () => { await before?.(); await act(async () => root.unmount()); container.remove(); };
  const draw = (p: Partial<EditorProps>) => root.render(createElement(DocumentEditor, { ...props, ...p }));
  return { container, draw, rerender: (p: Partial<EditorProps>) => act(async () => { draw(p); }) };
}
async function mount(over: Partial<EditorProps> = {}) {
  await mountToaster();
  return mountEditor(over);
}

const press = async (init: KeyboardEventInit) => {
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });
};
const rowSelected = (c: HTMLElement, id: string) =>
  c.querySelector(`[data-layer-id="${id}"] [data-slot="sidebar-menu-button"]`)?.getAttribute("aria-pressed") === "true";
const sidebarState = (c: HTMLElement) => c.querySelector("[data-slot=sidebar]")!.getAttribute("data-state");
const description = () => document.querySelector("[data-sonner-toast] [data-description]")?.textContent;
const showLayer = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Show layer")!;
/** The invisible status region's reason: what a screen reader hears. */
const reasonOf = (c: HTMLElement) =>
  c.querySelector("[data-export-blocked-status]")!.textContent!.replace(/^Export blocked: /, "");

const badLabel = () => {
  const bytes = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { barcode: "123" } }, {});
  return { seq: 1, file: new File([bytes as unknown as BlobPart], "bad.label") };
};
/** A mounted editor on a label with an invalid barcode. */
async function mountBlocked() {
  const editor = await mount();
  await editor.rerender({ fileToOpen: badLabel() });
  await vi.waitFor(() => expect(reasonOf(editor.container)).toContain("Barcode"));
  return editor;
}

/** Type into a React-controlled input the way the browser does. */
const typeInto = (input: HTMLInputElement, text: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

/** File → Export, the submenu the export rows live in. */
async function openExportMenu(container: HTMLElement) {
  const file = [...container.querySelectorAll("[data-slot=menubar-trigger]")].find((el) => el.textContent === "File") as HTMLElement;
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) file.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    file.click();
    await Promise.resolve();
  });
  const exportRow = [...document.querySelectorAll("[data-slot=menubar-sub-trigger]")].find((el) => el.textContent?.startsWith("Export")) as HTMLElement;
  await act(async () => {
    exportRow.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await Promise.resolve();
  });
}
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")]
  .find((el) => el.textContent?.replace(/(⇧?⌘|Ctrl).*$/, "") === label)!;

for (const [name, init] of [["⌘E", { key: "e", metaKey: true }], ["⇧⌘E", { key: "E", metaKey: true, shiftKey: true }]] as const) {
  it(`${name} while blocked shows Can't export yet with the reason and builds nothing`, async () => {
    const { container } = await mountBlocked();
    await press(init);
    await shown("Can't export yet");
    expect(toastTitles()).toEqual(["Can't export yet"]);
    expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-type")).toBe("error");
    expect(reasonOf(container)).toContain("Barcode");
    expect(description()).toBe(reasonOf(container));
    await settle();
    expect(build.loadFonts).not.toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Building");
  }, 30_000);
}

it("Print Preflight lists blocking errors once and Show layer moves keyboard focus to the invalid field", async () => {
  const { container } = await mountBlocked();
  await press({ key: "b", metaKey: true });
  expect(sidebarState(container)).toBe("collapsed");
  await openExportMenu(container);
  await act(async () => menuItem("Print Preflight…").click());
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][data-slot="dialog-content"]');
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  const blocking = dialog()!.querySelector('section[aria-label="Blocking errors"]')!;
  expect(blocking.textContent).toContain("Barcode");
  expect([...blocking.querySelectorAll("li")].map(row => row.textContent)).toEqual([
    expect.stringContaining("Barcode"),
  ]);
  expect(dialog()!.textContent).toContain("Fix blocking errors before exporting.");
  expect(dialog()!.textContent).not.toContain("Export anyway");
  expect(dialog()!.textContent).not.toContain("Artwork approval…");
  expect(toastTitles()).toEqual([]);
  expect(build.loadFonts).not.toHaveBeenCalled();
  expect(pick).not.toHaveBeenCalled();

  const action = blocking.querySelector<HTMLButtonElement>("button")!;
  expect(action.getAttribute("aria-label")).toBe("Show layer: Barcode");
  await act(async () => { action.focus(); action.click(); });
  await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector("#barcode-content")));
  expect(dialog()).toBeNull();
  expect(sidebarState(container)).toBe("expanded");
  expect(rowSelected(container, "barcode")).toBe(true);
}, 30_000);

it("preflight Show layer reaches missing artwork and leaves keyboard focus in its inspector", async () => {
  const { container, rerender } = await mount();
  const bytes = packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {},
    overrides: {
      "front-art": {
        id: "front-art", name: "Front artwork", kind: "image", asset: "missing", w: 72,
        enabled: true, anchor: "left", x: 40, y: 40, style: { fill: "#000000", layer: "white" },
      },
    },
  }, {});
  await rerender({ fileToOpen: { seq: 1, file: new File([bytes as unknown as BlobPart], "missing-art.label") } });
  await vi.waitFor(() => expect(container.querySelector('[data-layer-id="front-art"]')).not.toBeNull());
  await openExportMenu(container);
  await act(async () => menuItem("Print Preflight…").click());
  const action = () => document.querySelector<HTMLButtonElement>('button[aria-label="Show layer: Front artwork"]');
  await vi.waitFor(() => expect(action()).not.toBeNull());
  expect(document.querySelector('section[aria-label="Blocking errors"]')!.textContent)
    .toContain("Missing artwork. Attach the image or turn this layer off.");
  await act(async () => { action()!.focus(); action()!.click(); });
  await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Browse Image"));
  expect(document.activeElement?.closest("[hidden], [inert]")).toBeNull();
  expect(rowSelected(container, "front-art")).toBe(true);
  expect(pick).not.toHaveBeenCalled();
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
  });
  expect(container.querySelector('[data-layer-id="front-art"]')).not.toBeNull();
}, 30_000);

it("Export PDF in the menu is enabled while blocked and shows the same toast", async () => {
  const { container } = await mountBlocked();
  await openExportMenu(container);
  const row = menuItem("Export PDF");
  expect(row.hasAttribute("data-disabled")).toBe(false);
  expect(row.getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => { row.click(); });
  await shown("Can't export yet");
  expect(toastTitles()).toEqual(["Can't export yet"]);
  expect(description()).toBe(reasonOf(container));
  expect(build.loadFonts).not.toHaveBeenCalled();
}, 30_000);

for (const command of ["Export Illustrator (.ai)", "Export Illustrator (.ai) As…"]) {
  it(`${command}: invalid codes reuse the blocked toast and Show layer without starting a job`, async () => {
    const { container } = await mountBlocked();
    await press({ key: "b", metaKey: true });
    expect(sidebarState(container)).toBe("collapsed");
    await openExportMenu(container);
    const row = menuItem(command);
    expect(row).toBeDefined();
    expect(row.hasAttribute("data-disabled")).toBe(false);
    expect(row.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => { row.click(); });
    await shown("Can't export yet");
    expect(toastTitles()).toEqual(["Can't export yet"]);
    expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-type")).toBe("error");
    expect(description()).toBe(reasonOf(container));
    expect(build.loadFonts).not.toHaveBeenCalled();
    expect(buildPdfOffThread).not.toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
    await act(async () => { showLayer().click(); });
    expect(sidebarState(container)).toBe("expanded");
    expect(rowSelected(container, "barcode")).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector("#barcode-content")));
  }, 30_000);

  it(`${command}: missing glyphs reuse the blocked toast and Show layer instead of saving a broken file`, async () => {
    const opened = vi.fn();
    const bytes = packLabel({
      formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { name: "Bière 🧪" },
    }, {});
    const { container } = await mount({
      fileToOpen: { seq: 1, file: new File([bytes as unknown as BlobPart], "Bière spéciale.label") },
      onOpenSettled: opened,
    });
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith(1));
    await press({ key: "b", metaKey: true });
    await openExportMenu(container);
    await act(async () => { menuItem(command).click(); });
    await shown("Can't export yet");
    expect(toastTitles()).toEqual(["Can't export yet"]);
    expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-type")).toBe("error");
    expect(description()).toContain("This font cannot print");
    expect(description()).toContain("U+1F9EA");
    expect(description()).toContain("Replace them or choose another font.");
    expect(buildPdfOffThread).not.toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
    await act(async () => { showLayer().click(); });
    expect(sidebarState(container)).toBe("expanded");
    expect(rowSelected(container, "name")).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector("#name-content")));
  }, 30_000);
}

/** A printable label with an explicit recommendation, not the fixture's
 *  missing logo (a blocker which cannot be waived). */
async function mountWithRecommendation() {
  const bytes = packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { name: "Avant" },
    overrides: { logo: { enabled: false }, volume: { size: 5 } },
  }, {});
  const opened = vi.fn();
  const editor = await mount({
    fileToOpen: { seq: 1, file: new File([bytes as unknown as BlobPart], "Avant.label") },
    onOpenSettled: opened,
  });
  await vi.waitFor(() => expect(opened).toHaveBeenCalledWith(1));
  return editor;
}

async function reviewButton(label: string) {
  const button = await vi.waitFor(async () => {
    await act(async () => {});
    const dialog = document.querySelector('[data-slot="dialog-content"]:not([data-closed])');
    expect(dialog?.textContent).toContain("Print preflight");
    const choice = [...dialog!.querySelectorAll("button")].find(b => b.textContent === label);
    expect(choice?.disabled).toBe(false);
    return choice!;
  }, { timeout: 5000 });
  await act(async () => button.click());
}

it("preflight lets the operator locate missing artwork or cancel without creating an export", async () => {
  const { container } = await mount();
  await openExportMenu(container);
  await act(async () => { menuItem("Print Preflight…").click(); });
  await reviewButton("Show layer");
  expect(rowSelected(container, "logo")).toBe(true);
  await press({ key: "e", metaKey: true });
  await reviewButton("Cancel");
  expect(buildPdfOffThread).not.toHaveBeenCalled();
  expect(pick).not.toHaveBeenCalled();
  expect(toastTitles()).toEqual([]);
}, 15_000);

it("leaving a tab waiting for approval releases Quit without exporting or reopening the review", async () => {
  const { rerender } = await mountWithRecommendation();
  const before = exportsRunning();
  await press({ key: "e", metaKey: true });
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(document.body.textContent).toContain("Export anyway");
  });
  expect(exportsRunning()).toBe(before + 1);
  await rerender({ active: false });
  await vi.waitFor(() => expect(exportsRunning()).toBe(before));
  await rerender({ active: true });
  expect(document.body.textContent).not.toContain("Export anyway");
  expect(buildPdfOffThread).not.toHaveBeenCalled();
  expect(pick).not.toHaveBeenCalled();
}, 15_000);

it("ai: an edit during the worker build saves the original snapshot without confirming it as current", async () => {
  // The app's ES2022 target predates Promise.withResolvers.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const worker = vi.mocked(buildPdfOffThread);
  worker.mockImplementationOnce(async (job) => {
    expect(job.plate).toBe("ai");
    await held;
    return new Uint8Array([65, 73]);
  });
  const written: Uint8Array[] = [];
  pick.mockImplementation(async ({ suggestedName }: { suggestedName: string }) => ({
    name: suggestedName,
    createWritable: async () => ({
      write: async (bytes: Uint8Array) => { written.push(bytes); },
      close: async () => {},
    }),
  }));
  const { container } = await mountWithRecommendation();
  await openExportMenu(container);
  await act(async () => { menuItem("Export Illustrator (.ai)").click(); });
  await reviewButton("Export anyway");
  await vi.waitFor(() => expect(worker).toHaveBeenCalledOnce());
  expect(pick).not.toHaveBeenCalled();
  const original = worker.mock.calls[0][0];
  expect(original.plate).toBe("ai");
  const printedText = (job: PdfJob) => job.items.filter((item) => item.kind === "text")
    .map((item) => item.text).join(" ");
  expect(printedText(original)).toContain("AVANT");

  await act(async () => {
    (container.querySelector('[data-layer-id="name"] [data-slot="sidebar-menu-button"]') as HTMLElement).click();
  });
  await act(async () => { document.querySelector<HTMLElement>("#name-content")!.click(); });
  const field = document.querySelector<HTMLDivElement>("#name-content[contenteditable=true]")!;
  expect(field).not.toBeNull();
  await act(async () => { field.focus(); });
  await act(async () => {
    field.firstElementChild!.textContent = "Après";
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "Après" }));
  });
  await act(async () => { field.blur(); });
  await act(async () => { release(); });
  await vi.waitFor(() => expect(written).toEqual([new Uint8Array([65, 73])]));
  await settle();
  expect(toastTitles()).toEqual([]);
  expect(printedText(original)).toContain("AVANT");
  expect(printedText(original)).not.toContain("APRÈS");

  await openExportMenu(container);
  await act(async () => { menuItem("Export Illustrator (.ai)").click(); });
  await reviewButton("Export anyway");
  await vi.waitFor(() => expect(worker).toHaveBeenCalledTimes(2));
  expect(printedText(worker.mock.calls[1][0])).toContain("APRÈS");
  await shown("Saved apr-s.ai");
  expect(pick.mock.calls.map(([options]) => options.suggestedName)).toEqual(["avant.ai", "apr-s.ai"]);
  expect(written).toEqual([new Uint8Array([65, 73]), new Uint8Array([65, 73])]);
}, 30_000);

it("the export rows are still disabled while an export is running", async () => {
  const { container } = await mount();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  build.loadFonts.mockImplementation(async () => { await held; return assets.fonts; });
  try {
    await press({ key: "e", metaKey: true });
    await vi.waitFor(() => expect(build.loadFonts).toHaveBeenCalled());
    await openExportMenu(container);
    expect(menuItem("Export PDF").hasAttribute("data-disabled")).toBe(true);
    expect(toastTitles()).toEqual([]);
  } finally {
    release();
  }
  await reviewButton("Cancel");
  await vi.waitFor(() => expect(exportsRunning()).toBe(0));
}, 30_000);

it("pressing ⌘E twice leaves one toast", async () => {
  await mountBlocked();
  await press({ key: "e", metaKey: true });
  await shown("Can't export yet");
  await press({ key: "e", metaKey: true });
  await settle();
  expect(toastTitles()).toEqual(["Can't export yet"]);
}, 30_000);

it("belongs to its tab: hidden while the tab is behind, back with it", async () => {
  const { container, rerender } = await mountBlocked();
  await press({ key: "e", metaKey: true });
  await shown("Can't export yet");

  await rerender({ active: false });
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
  await rerender({ active: true });
  await shown("Can't export yet");
  expect(toastTitles()).toEqual(["Can't export yet"]);
  expect(description()).toBe(reasonOf(container));
}, 30_000);

it("Show layer opens a collapsed Layers sidebar and selects the invalid layer", async () => {
  const { container } = await mountBlocked();
  await press({ key: "b", metaKey: true });
  expect(sidebarState(container)).toBe("collapsed");
  expect(rowSelected(container, "barcode")).toBe(false);
  await press({ key: "e", metaKey: true });
  await shown("Show layer");
  await act(async () => { showLayer().click(); });
  expect(sidebarState(container)).toBe("expanded");
  expect(rowSelected(container, "barcode")).toBe(true);
}, 30_000);

// Sonner removes the toast after its action runs, which would drop focus onto
// the page, where Backspace is Remove Layer: Show layer focuses the layer's
// value field instead, so the key edits the field and the layer stays.
it("Show layer focuses the invalid layer's field, so Backspace cannot remove the layer", async () => {
  const { container } = await mountBlocked();
  await press({ key: "e", metaKey: true });
  await shown("Can't export yet");
  // A click focuses the button in most browsers; Sonner then remembers what held
  // focus before and hands it back when focus leaves the toasts. (happy-dom lets
  // a focus() win over that hand-back, as browsers do not, so this walks the
  // path rather than proving the blur in focusContentField.)
  const before = container.querySelector<HTMLElement>("[data-add-layer]")!;
  await act(async () => { before.focus(); showLayer().focus(); });
  expect(document.activeElement).toBe(showLayer());
  await act(async () => { showLayer().click(); });
  await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector("#barcode-content")), { timeout: 5_000 });
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
  expect(document.activeElement).toBe(document.querySelector("#barcode-content"));

  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
  });
  expect(container.querySelector('[data-layer-id="barcode"]')).not.toBeNull();
}, 30_000);

// The toast outlives the render that showed it, and so does the list of invalid
// layers it was shown with: Show layer goes to the first layer that is invalid
// when it is clicked. ABV comes before Barcode in the master; fix ABV after the
// toast appeared and the barcode is the one left.
it("Show layer goes to the first layer that is still invalid when it is clicked", async () => {
  const { container, rerender } = await mount();
  const bytes = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { abv: "99", barcode: "123" } }, {});
  await rerender({ fileToOpen: { seq: 1, file: new File([bytes as unknown as BlobPart], "bad.label") } });
  await vi.waitFor(() => expect(reasonOf(container)).toMatch(/ABV.*Barcode/), { timeout: 5_000 });
  await press({ key: "e", metaKey: true });
  await shown("Can't export yet");
  expect(description()).toMatch(/ABV.*Barcode/);

  // Fix ABV through its own field; this selects the ABV row.
  await act(async () => {
    (container.querySelector('[data-layer-id="abv"] [data-slot="sidebar-menu-button"]') as HTMLElement).click();
  });
  await act(async () => { document.getElementById("abv-content")!.click(); });
  const field = () => document.querySelector("#abv-content") as HTMLInputElement;
  await act(async () => { field().focus(); });
  await act(async () => { typeInto(field(), "5"); });
  await act(async () => { field().blur(); });
  await vi.waitFor(() => expect(reasonOf(container)).not.toContain("ABV"), { timeout: 5_000 });
  expect(reasonOf(container)).toContain("Barcode");
  expect(rowSelected(container, "abv")).toBe(true);

  await act(async () => { showLayer().click(); });
  expect(rowSelected(container, "barcode")).toBe(true);
  expect(rowSelected(container, "abv")).toBe(false);
}, 30_000);

// Show layer polls a few frames for the inspector's field to mount, and finds
// it by layer id. If the operator switches tabs in that time, another tab's
// field with the same id (every tab of a master has a Barcode) must not take
// focus. Tab B is inspecting its Barcode; tab A is blocked on its own.
it("Show layer does not focus another tab's field after the operator switched tabs", async () => {
  await mountToaster();
  const a = await mountEditor({ active: false, fileToOpen: badLabel() });
  const b = await mountEditor({ active: true, fileToOpen: badLabel() });
  await vi.waitFor(() => expect(reasonOf(a.container)).toContain("Barcode"));
  await vi.waitFor(() => expect(reasonOf(b.container)).toContain("Barcode"));
  await act(async () => {
    (b.container.querySelector('[data-layer-id="barcode"] [data-slot="sidebar-menu-button"]') as HTMLElement).click();
  });
  expect(document.querySelectorAll("#barcode-content")).toHaveLength(1);

  // Tab A comes to the front and is told it cannot export; B's inspector goes.
  await a.rerender({ active: true }); await b.rerender({ active: false });
  expect(document.querySelectorAll("#barcode-content")).toHaveLength(0);
  await press({ key: "e", metaKey: true });
  await shown("Show layer");

  // Show layer, and back to B before the poll's first frame: B's field is now
  // the only #barcode-content in the document.
  await act(async () => { showLayer().click(); a.draw({ active: false }); b.draw({ active: true }); });
  await vi.waitFor(() => expect(document.querySelectorAll("#barcode-content")).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 500)); // longer than the poll's 30 frames
  expect(document.activeElement).not.toBe(document.querySelector("#barcode-content"));
}, 30_000);

// The toast region's own keys never reach Remove Layer: focus can sit on the
// toast list itself, which is no button.
it("Backspace from inside the toast region does not remove the selected layer", async () => {
  const { container } = await mountBlocked();
  await act(async () => {
    (container.querySelector('[data-layer-id="barcode"] [data-slot="sidebar-menu-button"]') as HTMLElement).click();
  });
  await press({ key: "e", metaKey: true });
  await shown("Can't export yet");
  await act(async () => {
    document.querySelector("[data-sonner-toaster]")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
  });
  expect(container.querySelector('[data-layer-id="barcode"]')).not.toBeNull();
}, 30_000);

it("fixing the value dismisses the toast, and the export then runs", async () => {
  const { container } = await mountWithRecommendation();
  await act(async () => {
    (container.querySelector('[data-layer-id="barcode"] [data-slot="sidebar-menu-button"]') as HTMLElement).click();
  });
  const field = () => document.querySelector("#barcode-content") as HTMLInputElement;
  const good = field().value;
  await act(async () => { field().focus(); });
  await act(async () => { typeInto(field(), "ABC123"); });
  await act(async () => { field().blur(); });
  await vi.waitFor(() => expect(reasonOf(container)).toContain("Barcode"));

  await press({ key: "e", metaKey: true });
  await shown("Can't export yet");

  await act(async () => { field().focus(); });
  await act(async () => { typeInto(field(), good); });
  await act(async () => { field().blur(); });
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
  expect(reasonOf(container)).toBe("");

  pick.mockRejectedValueOnce(new DOMException("Cancelled", "AbortError"));
  await press({ key: "e", metaKey: true });
  await reviewButton("Export anyway");
  await vi.waitFor(() => expect(pick).toHaveBeenCalledOnce());
  expect(buildPdfOffThread).toHaveBeenCalledOnce();
  expect(toastTitles()).toEqual([]);
}, 30_000);

it("screen readers still hear Export blocked: {reason}", async () => {
  const { container, rerender } = await mount();
  // The status region exists, empty, before the label is blocked: a live
  // region mounted already holding its text is not read at all.
  const region = container.querySelector("[data-export-blocked-status]")!;
  expect(region.getAttribute("role")).toBe("status");
  expect(region.textContent).toBe("");
  await rerender({ fileToOpen: badLabel() });
  await vi.waitFor(() => expect(region.textContent).toMatch(/^Export blocked: .*Barcode/));
  expect(container.querySelector("[data-export-blocked-status]")).toBe(region);
  // The header carries no blocked note any more: the cause is the row in Layers.
  expect(container.querySelector("[data-blocked-export]")).toBeNull();
  expect(toastTitles()).toEqual([]);
}, 30_000);

it("the header shows no message while export is blocked", async () => {
  await mountBlocked();
  await press({ key: "e", metaKey: true });
  await shown("Can't export yet");
  expect(headerMessages()).toHaveLength(0);
}, 30_000);
