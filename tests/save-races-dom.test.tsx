// save-races-dom.test.tsx — App-level Save / Save Master write paths: pending
// writes, cancelled browser save targets, and what a Save Master bundles; and
// Open Master over hidden values, and the Switched toast that follows it. Export,
// save and open results are toasts, so the real <Toaster /> is mounted beside
// the editor (mount) and read from the document. The native menu's errors are
// toasts too: AppMenu is mocked, and the test calls the callback the editor gives it.
// The last section covers which toasts go with the tab, which survive a Save or
// a master switch, and the error paths of opening and saving (a promotion and a
// boot restore that fail are simulated by mocks: no user action reaches them).
// @vitest-environment happy-dom
import * as nativePath from "@tauri-apps/api/path";
import { strToU8, zipSync } from "fflate";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/defaults";
import * as files from "../src/files";
import { DEFAULT_RENDER } from "../src/settings";
import { fileDrag } from "./dom-drag";
import { headerMessages, mountToaster, removedFlags, settle, shown, toastTitles, unmountToaster } from "./real-timer-toaster";
import type { Command } from "../src/components/CommandMenu";

const menu = vi.hoisted(() => ({
  actions: [] as Command[], renderError: null as null | ((m: string) => void),
  /** AppMenu's onNativeError: `source` is "quit" for a failed Quit. */
  nativeError: (_message: string, _source?: "quit") => {},
  /** When set, loading the label's font faces fails with this message. */
  fontError: "",
  /** When set, Save Master's promotion step (applyPromotions) throws this. */
  promoteError: "",
  /** When set, a new tab's boot restore (resolveDefaultMaster) fails with this. */
  restoreError: "",
  /** When set, the next rememberMaster waits for this, and `remembering` says it got there. */
  holdRemember: null as Promise<void> | null,
  remembering: false,
  /** When set, a new tab's boot restore resolves with this instead. */
  restored: null as null | Promise<unknown>,
}));
// Written against the Lolev layers and its "lolev" id (barcode, QR, Collab),
// so the shipped master is swapped for the Lolev fixture here. Its laurel's
// bytes are not loaded in these tests, so the logo layer starts unset; a set
// asset with no bytes would make every Save Master warn it is missing.
vi.mock("../src/model/starterLayers", async () => {
  const { lolevMaster } = await import("./fixtures/lolevMaster");
  return {
    starterMaster: () => {
      const m = lolevMaster();
      return { ...m, layers: m.layers.map((l) => l.id === "logo" ? { ...l, asset: "" } : l) };
    },
  };
});
vi.mock("../src/components/PreviewCompare", () => ({
  PreviewCompare: (p: { onRenderError: (m: string) => void }) => { menu.renderError = p.onRenderError; return null; },
}));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/components/AppMenu", () => ({
  AppMenu: (p: { actions: Command[]; onNativeError: typeof menu.nativeError }) => {
    menu.actions = p.actions; menu.nativeError = p.onNativeError; return null;
  },
}));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => {
    if (menu.fontError) throw new Error(menu.fontError);
    return (t: string, s: number) => t.length * s * 0.55;
  },
  labelFontCss: () => "sans-serif",
  loadFonts: async () => (await import("./fixtures")).assets.fonts,
}));
// Exercise the save error path independently of the model's validation cases
// (and the boot restore path independently of library availability).
vi.mock("../src/model/editSave", async (importOriginal) => {
  const editSave = await importOriginal<typeof import("../src/model/editSave")>();
  return {
    ...editSave,
    applyPromotions: (...args: Parameters<typeof editSave.applyPromotions>) => {
      if (menu.promoteError) throw new Error(menu.promoteError);
      return editSave.applyPromotions(...args);
    },
  };
});
vi.mock("../src/masters", async (importOriginal) => {
  const masters = await importOriginal<typeof import("../src/masters")>();
  return {
    ...masters,
    rememberMaster: async (...args: Parameters<typeof masters.rememberMaster>) => {
      const held = menu.holdRemember;
      menu.holdRemember = null;
      if (held) { menu.remembering = true; await held; }
      return masters.rememberMaster(...args);
    },
    resolveDefaultMaster: async () => {
      if (menu.restoreError) throw new Error(menu.restoreError);
      if (menu.restored) return menu.restored as ReturnType<typeof masters.resolveDefaultMaster>;
      return masters.resolveDefaultMaster();
    },
  };
});
vi.mock("../src/psd/build", () => ({ buildPsd: vi.fn(async () => new Uint8Array([3])) }));
// Destination races need the real editor's plan, but not Illustrator's outline
// expansion. Hold a finished AI job at the same worker boundary as desktop.
vi.mock("../src/pdf/offThread", async (importOriginal) => {
  const pdf = await importOriginal<typeof import("../src/pdf/offThread")>();
  return {
    ...pdf,
    buildPdfOffThread: vi.fn((...args: Parameters<typeof pdf.buildPdfOffThread>) =>
      args[0].plate === "ai" ? Promise.resolve(new Uint8Array([65, 73])) : pdf.buildPdfOffThread(...args)),
  };
});
// The PSD plates flatten through drawPlate; here they only need a canvas.
vi.mock("../src/canvas/draw", () => ({ drawPlate: () => undefined }));
// A desktop save names the file by the path the dialog returned; browsers return a
// bare name. With `path` set, saveThrough answers as the desktop does.
const desktopSave = vi.hoisted(() => ({
  path: null as string | null,
  /** Each save's target, in order: null means it went through the dialog. */
  targets: [] as unknown[],
  writes: [] as { suggested: string; name: string; bytes: Uint8Array; target: unknown }[],
  /** The bound file's mtime on disk, and the overwrite alert's answer (#682). */
  mtime: 1,
  answer: "Cancel",
}));
vi.mock("@tauri-apps/api/path", { spy: true });
vi.mock("@tauri-apps/plugin-fs", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/plugin-fs")>(),
  exists: async () => true,
  stat: async () => ({ mtime: new Date(desktopSave.mtime) }),
}));
vi.mock("@tauri-apps/plugin-dialog", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/plugin-dialog")>(),
  message: async () => desktopSave.answer,
}));
vi.mock("../src/files", async (importOriginal) => {
  const files = await importOriginal<typeof import("../src/files")>();
  return {
    ...files,
    saveThrough: async (...args: Parameters<typeof files.saveThrough>) => {
      if (!desktopSave.path) return files.saveThrough(...args);
      const [content, options] = args;
      desktopSave.targets.push(options.target ?? null);
      const name = options.target && "path" in options.target ? options.target.path : desktopSave.path;
      const bytes = typeof content === "function" ? content(name) : content;
      desktopSave.writes.push({ suggested: options.name, name, bytes, target: options.target ?? null });
      return { name, bytes, target: { path: name } };
    },
  };
});
import { DocumentEditor, type FileToOpen } from "../src/App";
import { buildPsd } from "../src/psd/build";
import { buildPdfOffThread } from "../src/pdf/offThread";
import { lolevMaster } from "./fixtures/lolevMaster";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import type { ImageLayer, Master } from "../src/model/layers";

let root: Root;
let container: HTMLDivElement;
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  await unmountToaster();
  container?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  desktopSave.path = null;
  desktopSave.targets = [];
  desktopSave.writes = [];
  desktopSave.mtime = 1;
  desktopSave.answer = "Cancel";
  menu.fontError = "";
  menu.promoteError = "";
  menu.restoreError = "";
  menu.holdRemember = null;
  menu.remembering = false;
  menu.restored = null;
});
async function mount(fileToOpen: FileToOpen | null = null, twoFilePdfExport = false) {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await mountToaster();
  const saveSlot: { current: (() => Promise<boolean>) | null } = { current: null };
  const onMeta = vi.fn();
  const props = {
    active: true, fileToOpen, onOpenSettled: vi.fn(), onMeta, saveSlot,
    render: { ...DEFAULT_RENDER, twoFilePdfExport }, onRenderChange: vi.fn(), onOpenProject: vi.fn(),
    onNewTab: vi.fn(), onCloseTab: vi.fn(), onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
  };
  await act(async () => root.render(createElement(DocumentEditor, props)));
  return { saveSlot, onMeta, props };
}
async function toggle(id: string) {
  const b = document.querySelector(`[data-layer-id="${id}"] button[aria-label$=": enabled"]`) as HTMLButtonElement;
  expect(b).not.toBeNull();
  await act(async () => b.click());
}
function picker(write: (bytes: Uint8Array) => Promise<void> = async () => {}, name = "Beer.label") {
  /** The last step of a write: once it has run, the save is about to report. */
  const close = vi.fn(async () => {});
  const handle = { name, createWritable: vi.fn(async () => ({ write, close })) };
  const pick = vi.fn(async () => handle);
  vi.stubGlobal("showSaveFilePicker", pick);
  return { handle, pick, close };
}
it("keeps edits made during a write dirty and refuses close-after-save (#263)", async () => {
  let finish!: () => void;
  picker(() => new Promise<void>((resolve) => { finish = resolve; }));
  const { saveSlot, onMeta } = await mount();
  let saving!: Promise<boolean>;
  await act(async () => { saving = saveSlot.current!(); });
  await toggle("warning");
  let saved: boolean | undefined;
  await act(async () => { finish(); saved = await saving; });
  expect(saved).toBe(false);
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: true, edited: true });
});
it("reports a refused write without downloading or clearing dirty (#265)", async () => {
  picker(async () => { throw new DOMException("Permission refused", "NotAllowedError"); });
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const { saveSlot, onMeta } = await mount();
  await toggle("warning");
  await act(async () => { expect(await saveSlot.current!()).toBe(false); });
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: true });
  await shown("Could not save label: Permission refused");
  expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-type")).toBe("error");
  expect(download).not.toHaveBeenCalled();
}, 30_000);
// A repeat of the same kind of failure replaces its toast instead of stacking another.
it("the same save failure twice shows one toast with the latest text", async () => {
  let attempts = 0;
  picker(async () => { throw new Error(attempts++ ? "Disk full" : "Permission refused"); });
  const { saveSlot } = await mount();
  await act(async () => { expect(await saveSlot.current!()).toBe(false); });
  await shown("Could not save label: Permission refused");
  await act(async () => { expect(await saveSlot.current!()).toBe(false); });
  await shown("Could not save label: Disk full");
  await settle();
  expect(toastTitles()).toEqual(["Could not save label: Disk full"]);
}, 30_000);
// A failed Save is a problem with that Save: the next one that works ends it.
it("a save failure's toast goes when the next save succeeds", async () => {
  let attempts = 0;
  picker(async () => { if (!attempts++) throw new Error("Disk full"); });
  const { saveSlot } = await mount();
  await act(async () => { expect(await saveSlot.current!()).toBe(false); });
  await shown("Could not save label: Disk full");
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 3000 });
}, 30_000);
// Only a Save's own failure: an open failure is still true after a Save works.
it("a successful save leaves an open failure's toast up", async () => {
  picker();
  const { saveSlot } = await mount({ seq: 1, file: new File(["not a label"], "bad.label") });
  await shown("Could not open bad.label");
  const failure = toastTitles();
  expect(failure).toHaveLength(1);
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  // Long enough for a dismissal to reach the toast: Sonner marks it removed
  // (data-removed) before its exit finishes.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
  expect(toastTitles()).toEqual(failure);
  expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-removed")).toBe("false");
}, 30_000);
it("a cancelled Save As preserves the original target (#265)", async () => {
  const { handle, pick } = picker();
  const { saveSlot, onMeta } = await mount();
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  pick.mockRejectedValueOnce(new DOMException("Cancelled", "AbortError"));
  await act(async () => menu.actions.find((c) => c.id === "project-save-as")!.run());
  expect(onMeta.mock.lastCall?.[0].title).toBe("Beer");
  await toggle("warning");
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  expect(pick).toHaveBeenCalledTimes(2);
  expect(handle.createWritable).toHaveBeenCalledTimes(2);
});

it("an unnamed label follows its desktop filename through Open and Save As", async () => {
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} }, {});
  vi.mocked(nativePath.basename).mockResolvedValueOnce("Original.label");
  vi.spyOn(files, "readNativeFile").mockResolvedValue(label);
  const { onMeta, props } = await mount({ seq: 1, path: "/labels/Original.label" });
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false));
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ title: "Original", dirty: false });

  desktopSave.path = "/labels/Second batch.v2.LABEL";
  await run("project-save-as");
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({
    title: "Second batch.v2", filePath: desktopSave.path, dirty: false,
  });
});

it("uses the filename over a filled Name layer on Open and Save As", async () => {
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { name: "Hazy IPA" } }, {});
  const { onMeta, props } = await mount({ seq: 1, file: new File([label as unknown as BlobPart], "draft.label") });
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false));
  expect(onMeta.mock.lastCall?.[0].title).toBe("draft");
  desktopSave.path = "/labels/final.label";
  await run("project-save-as");
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ title: "final", filePath: desktopSave.path });
});

// #694: the shell's queued open guards the tab until tab meta says it holds a
// file. If the guard dropped first, a second open could replace the document.
it("an open reports the tab's new meta before it settles", async () => {
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} }, {});
  const { onMeta, props } = await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false), { timeout: 5000 });
  const opened = onMeta.mock.calls.findIndex(([meta]) => !meta.dirty);
  expect(opened).toBeGreaterThanOrEqual(0);
  expect(onMeta.mock.calls[opened][0]).toMatchObject({ title: "beer", filePath: null });
  expect(onMeta.mock.invocationCallOrder[opened]).toBeLessThan(props.onOpenSettled.mock.invocationCallOrder[0]);
}, 30_000);

/** The Save Master review loads on first open (#410): wait for its row. */
const reviewRow = (id: string) => vi.waitFor(() => {
  const row = document.querySelector(`[data-row="${id}"]`);
  if (!row) throw new Error(`no review row ${id}`);
  return row;
}, { timeout: 5000 });

it("Save Master preserves a newer edit to a promoted field (#263)", async () => {
  let finish!: () => void;
  picker(() => new Promise<void>((resolve) => { finish = resolve; }));
  const { onMeta } = await mount();
  await toggle("warning");
  await act(async () => menu.actions.find((c) => c.id === "master-save")!.run());
  const row = await reviewRow("promote-warning-enabled");
  await act(async () => (row.closest("label")!.querySelector("input") as HTMLInputElement).click());
  const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save Master")!;
  await act(async () => save.click());
  await toggle("warning");
  await act(async () => { finish(); await new Promise((r) => setTimeout(r, 10)); });
  expect(document.querySelector('[data-layer-id="warning"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: true, edited: true });
});

/** Opens the Save Master review, ticks the warning-enabled promotion, and
 *  starts the save; returns the review's warning rows afterwards. */
async function promoteWarning() {
  await act(async () => menu.actions.find((c) => c.id === "master-save")!.run());
  const row = await reviewRow("promote-warning-enabled");
  await act(async () => (row.closest("label")!.querySelector("input") as HTMLInputElement).click());
  const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save Master")!;
  await act(async () => save.click());
}
const warningPressed = () =>
  document.querySelector('[data-layer-id="warning"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed");
async function reorderName() {
  const button = document.querySelector('[data-layer-id="name"] [data-slot="sidebar-menu-button"]') as HTMLElement;
  await act(async () => button.click());
  await act(async () => {
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
  });
}

// With no override or value to promote the review has nothing to decide:
// Save Master writes the reordered layers without opening the review.
it("Save Master with nothing to promote writes the changed master at once", async () => {
  let written: Uint8Array | undefined;
  const { pick } = picker(async (bytes) => { written = bytes; });
  await mount();
  await reorderName();
  await act(async () => { await menu.actions.find((c) => c.id === "master-save")!.run(); await new Promise((r) => setTimeout(r, 10)); });
  expect(document.querySelectorAll("[data-row]")).toHaveLength(0);
  expect(pick).toHaveBeenCalledOnce();
  expect(written).toBeDefined();
  const { master } = unpackMaster(written!);
  expect(master.layers.filter((layer) => layer.id === "name" || layer.id === "logo").map((layer) => layer.id))
    .toEqual(["name", "logo"]);
});

// #690: Save Master has Save's shape, so an older write could land last.
it("a second Save Master waits for the write in flight", async () => {
  const finish: (() => void)[] = [];
  const { handle, pick } = picker(() => new Promise<void>((resolve) => { finish.push(resolve); }), "Lolev.master");
  await mount();
  await reorderName();
  await act(async () => { menu.actions.find((c) => c.id === "master-save-as")!.run(); await new Promise((r) => setTimeout(r, 10)); });
  await vi.waitFor(() => expect(finish).toHaveLength(1));
  await act(async () => { menu.actions.find((c) => c.id === "master-save-as")!.run(); await new Promise((r) => setTimeout(r, 10)); });
  expect(pick).toHaveBeenCalledOnce(); // the second is still waiting its turn
  await act(async () => { finish[0](); await new Promise((r) => setTimeout(r, 10)); });
  await vi.waitFor(() => expect(handle.createWritable).toHaveBeenCalledTimes(2));
  await act(async () => { finish[1](); await new Promise((r) => setTimeout(r, 10)); });
}, 30_000);

it("Save Master As with nothing to promote goes straight to the save dialog", async () => {
  const { pick } = picker();
  await mount();
  await act(async () => { await menu.actions.find((c) => c.id === "master-save-as")!.run(); await new Promise((r) => setTimeout(r, 10)); });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(pick).toHaveBeenCalledOnce();

});

/** Opens the Save Master review, ticks the `ids` promotion rows, and saves. */
async function saveMasterPromoting(...ids: string[]) {
  await act(async () => menu.actions.find((c) => c.id === "master-save")!.run());
  for (const id of ids) {
    const row = await reviewRow(id);
    await act(async () => (row.closest("label")!.querySelector("input") as HTMLInputElement).click());
  }
  const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save Master")!;
  await act(async () => save.click());
}

// Real timers: the success toast fades after its own 4 s (src/notify.ts).
it("Save Master toasts Saved Lolev.master · 3 changes and it fades", async () => {
  picker(async () => {}, "Lolev.master");
  await mount();
  await toggle("warning");
  await toggle("storeCold");
  await reorderName();
  await saveMasterPromoting("promote-warning-enabled", "promote-storeCold-enabled");
  await shown("Saved Lolev.master");
  const saved = document.querySelector("[data-sonner-toast]")!;
  expect(saved.getAttribute("data-type")).toBe("success");
  expect(saved.querySelector("[data-title]")!.textContent).toBe("Saved Lolev.master");
  expect(saved.querySelector("[data-description]")!.textContent).toBe("3 changes");
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(toastTitles()).toEqual([]);
  }, { timeout: 15000 });
}, 30_000); // the fade alone takes 4 s of real time; vitest's default is 5 s

it("Save Master with no changes toasts Saved with no count", async () => {
  picker(async () => {}, "Lolev.master");
  await mount();
  await act(async () => { await menu.actions.find((c) => c.id === "master-save-as")!.run(); await new Promise((r) => setTimeout(r, 10)); });
  await shown("Saved Lolev.master");
  expect(toastTitles()).toEqual(["Saved Lolev.master"]);
  expect(document.querySelector("[data-sonner-toast] [data-description]")).toBeNull();
}, 30_000);

it("Save Master names the file by its base name when the desktop returns a path", async () => {
  desktopSave.path = "/Users/ted/masters/Lolev.master";
  await mount();
  await act(async () => { await menu.actions.find((c) => c.id === "master-save-as")!.run(); await new Promise((r) => setTimeout(r, 10)); });
  await shown("Saved Lolev.master");
  expect(toastTitles()).toEqual(["Saved Lolev.master"]);
}, 30_000);

it("rebases dependent promotions together when a master edit lands during the write", async () => {
  await mount();
  const master = lolevMaster();
  master.layers = master.layers.map((l) => {
    if (l.id === "styleLine") return { ...l, y: { below: "name", gap: 4 } };
    if (l.id === "logo") return { ...l, asset: "" };
    return l;
  });
  const handle = openMasterFile(master);
  await run("master-open");
  const name = document.querySelector('[data-layer-id="name"] [data-slot="sidebar-menu-button"]') as HTMLElement;
  const style = document.querySelector('[data-layer-id="styleLine"] [data-slot="sidebar-menu-button"]') as HTMLElement;
  await act(async () => name.click());
  await act(async () => style.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true })));
  await toggle("name");
  expect(document.querySelector('[data-layer-id="styleLine"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed")).toBe("false");

  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const write = vi.fn(() => gate);
  handle.createWritable.mockResolvedValue({ write, close: async () => {} });
  await saveMasterPromoting("promote-name-enabled", "promote-styleLine-enabled");
  expect(write).toHaveBeenCalledOnce();
  await reorderName();
  await act(async () => { finish(); });
  await shown("Saved other.master");
  expect(document.querySelector('[data-layer-id="name"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(document.querySelector('[data-layer-id="styleLine"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed")).toBe("false");
});

it("Save Master keeps a promotion when the master is edited during the write", async () => {
  let finish!: () => void;
  picker(() => new Promise<void>((resolve) => { finish = resolve; }));
  await mount();
  await toggle("warning");
  await promoteWarning();
  const order = () => [...document.querySelectorAll("[data-layer-id]")].map((e) => e.getAttribute("data-layer-id")).join();
  const before = order();
  await reorderName();
  expect(order()).not.toBe(before); // the master edit landed during the write
  await act(async () => { finish(); await new Promise((r) => setTimeout(r, 10)); });
  // The promoted "off" is still what the document draws…
  expect(warningPressed()).toBe("false");
  // …and the next review has no warning row to revert it with.
  await act(async () => menu.actions.find((c) => c.id === "master-save")!.run());
  expect(document.querySelector('[data-row*="warning"]')).toBeNull();
});

/** Drops `file` on the preview: the left half takes it as the texture, the
 *  right half as the mask. */
async function dropArt(file: File, clientX = 10) {
  const e = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], items: [{ kind: "file", type: file.type }], files: [file] } });
  Object.defineProperty(e, "clientX", { value: clientX });
  await act(async () => { document.body.dispatchEvent(e); await new Promise((r) => setTimeout(r, 10)); });
}
const textureFile = (name: string) => new File([name], name, { type: "image/png" });
/** Opens the Background well and waits until it shows `name`: the texture
 *  decoded and was adopted, which is when its slot's error would be cleared. */
async function textureShown(name: string) {
  await act(async () => (document.querySelector('[data-layer-id="background"] [data-slot="sidebar-menu-button"]') as HTMLElement).click());
  await vi.waitFor(() => expect(document.body.textContent).toContain(name), { timeout: 5_000 });
}
/** Decodes succeed, except for the files `broken` names; the canvas is stubbed
 *  for the preview pass. */
function stubDecoding(broken: string[]) {
  class FakeBitmap { width = 10; height = 10; close() {} }
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  vi.stubGlobal("createImageBitmap", async (f: Blob) => {
    if (broken.includes((f as File).name)) throw new Error("Invalid image");
    return new FakeBitmap();
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(new Blob(["png"])));
}
const TEXTURE_FAILED = 'Could not load texture "broken.png": Invalid image';
const toastTypes = () => [...document.querySelectorAll("[data-sonner-toast]")].map((el) => el.getAttribute("data-type"));

it("reports a failed texture decode without an unhandled rejection (#266)", async () => {
  vi.stubGlobal("createImageBitmap", async () => { throw new Error("Invalid image"); });
  await mount();
  await act(async () => { fileDrag("drop", new File(["bad"], "broken.png", { type: "image/png" })); });
  await shown(TEXTURE_FAILED);
  expect(toastTitles()).toEqual([TEXTURE_FAILED]);
}, 30_000);

// The error belongs to the texture slot: it stays on screen (no fade) until a
// texture that decodes replaces the broken one.
it("a texture that fails to decode keeps an error toast until a good texture replaces it", async () => {
  stubDecoding(["broken.png"]);
  await mount();
  await dropArt(textureFile("broken.png"));
  await shown(TEXTURE_FAILED);
  expect(toastTypes()).toEqual(["error"]);
  await settle();
  expect(toastTitles()).toEqual([TEXTURE_FAILED]);
  expect(removedFlags()).toEqual(["false"]);
  await dropArt(textureFile("art.png"));
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
}, 30_000);

// #685: a tab stays pristine while its first drop decodes, so an open can reuse
// it. The late decode belongs to the document that was replaced.
/** The decode of `slow` waits for release(). A layer image decodes from a bare
 *  Blob, which has no name: pass null for that. */
function gateDecoding(slow: string | null, fail = false) {
  stubDecoding([]);
  class FakeBitmap { width = 10; height = 10; close() {} }
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  vi.stubGlobal("createImageBitmap", async (f: Blob) => {
    if (((f as File).name ?? null) === slow) { await gate; if (fail) throw new Error("Invalid image"); }
    return new FakeBitmap();
  });
  return () => act(async () => { release(); await new Promise((r) => setTimeout(r, 50)); });
}
const ownAsset = (name: string) => ({ name, bytes: new Uint8Array([1, 2, 3, 4]) });
async function openLabel(props: Awaited<ReturnType<typeof mount>>["props"], assets: Parameters<typeof packLabel>[1]) {
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} }, assets);
  await act(async () => root.render(createElement(DocumentEditor, {
    ...props, fileToOpen: { seq: 1, file: new File([label as unknown as BlobPart], "beer.label") },
  })));
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false), { timeout: 15000 });
}
async function savedAssets(saveSlot: { current: (() => Promise<boolean>) | null }) {
  let written: Uint8Array | undefined;
  picker(async (bytes) => { written = bytes as unknown as Uint8Array; });
  await act(async () => { await saveSlot.current!(); });
  return unpackLabel(written!);
}

it("a texture still decoding does not replace the label opened into its tab (#685)", async () => {
  const release = gateDecoding("dropped.png");
  const { props, onMeta, saveSlot } = await mount();
  await dropArt(textureFile("dropped.png"));
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ edited: false });
  await openLabel(props, { texture: ownAsset("label-own.png") });
  await release();
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: false, edited: false });
  expect((await savedAssets(saveSlot)).assets.texture?.name).toBe("label-own.png");
});

it("a mask still decoding does not replace the label opened into its tab (#685)", async () => {
  const release = gateDecoding("dropped.png");
  const { props, saveSlot } = await mount();
  await dropArt(textureFile("dropped.png"), 10_000); // past the split: the mask side
  await openLabel(props, { mask: ownAsset("label-mask.png") });
  await release();
  expect((await savedAssets(saveSlot)).assets.mask?.name).toBe("label-mask.png");
});

it("an image still decoding does not write into the label opened into its tab (#685)", async () => {
  const release = gateDecoding(null);
  const { props, saveSlot, onMeta } = await mount();
  await act(async () => (document.querySelector('[data-layer-id="logo"] [data-slot="sidebar-menu-button"]') as HTMLElement).click());
  const well = await vi.waitFor(() => {
    const el = document.querySelector('input[type="file"][accept*="image"]:not(header input)') as HTMLInputElement | null;
    expect(el).not.toBeNull();
    return el!;
  });
  Object.defineProperty(well, "files", { value: [textureFile("dropped.png")], configurable: true });
  await act(async () => { well.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ edited: false }); // still decoding
  await openLabel(props, {});
  await release();
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: false, edited: false });
  const { assets } = await savedAssets(saveSlot);
  expect(Object.keys(assets.customImages ?? {})).toEqual([]);
});

// Boot restore swaps in the last master on the same untitled document, so art
// dropped while it runs is still this document's and must land.
it("art dropped during the boot restore survives it", async () => {
  const release = gateDecoding("dropped.png");
  let restore!: (r: unknown) => void;
  menu.restored = new Promise((r) => { restore = r; });
  const { saveSlot } = await mount();
  await dropArt(textureFile("dropped.png"));
  const last = lolevMaster();
  await act(async () => {
    restore({ master: { ...last, layers: last.layers.map((l) => l.id === "name" ? { ...l, name: "Beer name" } : l) }, assets: {} });
    await new Promise((r) => setTimeout(r, 50));
  });
  expect(document.querySelector('[data-layer-id="name"]')?.textContent).toContain("Beer name");
  await release();
  expect((await savedAssets(saveSlot)).assets.texture?.name).toBe("dropped.png");
});

it("a decode that fails after the open reports nothing over the opened label (#685)", async () => {
  const release = gateDecoding("dropped.png", true);
  const { props } = await mount();
  await dropArt(textureFile("dropped.png"));
  await openLabel(props, {});
  await release();
  expect(toastTitles()).toEqual([]);
});

// #686: two drops on one slot. The last file dropped stays, whichever decode
// finishes last, and the well's X stops a decode still running.
it("a slower, older texture does not replace the newer drop (#686)", async () => {
  const release = gateDecoding("big.png");
  const { saveSlot } = await mount();
  await dropArt(textureFile("big.png"));
  await dropArt(textureFile("small.png"));
  await release();
  expect((await savedAssets(saveSlot)).assets.texture?.name).toBe("small.png");
});

it("a slower, older mask does not replace the newer drop (#686)", async () => {
  const release = gateDecoding("big.png");
  const { saveSlot } = await mount();
  await dropArt(textureFile("big.png"), 10_000); // past the split: the mask side
  await dropArt(textureFile("small.png"), 10_000);
  await release();
  expect((await savedAssets(saveSlot)).assets.mask?.name).toBe("small.png");
});

it("an older decode that fails reports nothing over the newer drop (#686)", async () => {
  const release = gateDecoding("big.png", true);
  await mount();
  await dropArt(textureFile("big.png"));
  await dropArt(textureFile("small.png"));
  await release();
  expect(toastTitles()).toEqual([]);
});

it("the well's X stops a decode still running (#686)", async () => {
  const release = gateDecoding("big.png");
  const { saveSlot } = await mount();
  await dropArt(textureFile("art.png"));
  await textureShown("art.png");
  await dropArt(textureFile("big.png"));
  await act(async () => (document.querySelector('button[aria-label="Remove Texture"]') as HTMLElement).click());
  await release();
  expect((await savedAssets(saveSlot)).assets.texture).toBeUndefined();
});

// #687: a master's template art fills a slot only if the slot is still empty
// when the decode lands, and only for the master that asked.
const templateArt = (name: string) => ({ texture: ownAsset(name) });
const otherMaster = (id: string): Master => ({ ...lolevMaster(), id, name: id });

it("art dropped while the master's texture decodes keeps the slot (#687)", async () => {
  const release = gateDecoding("template.png");
  const { saveSlot } = await mount();
  openMasterFile(otherMaster("master-a"), templateArt("template.png"));
  await run("master-open");
  await dropArt(textureFile("mine.png"));
  await release();
  expect((await savedAssets(saveSlot)).assets.texture?.name).toBe("mine.png");
});

// The adopt must not take the turn of a drop that started before it.
it("a drop still decoding when the master arrives lands over its art (#687)", async () => {
  const release = gateDecoding("mine.png");
  const { saveSlot } = await mount();
  await dropArt(textureFile("mine.png"));
  openMasterFile(otherMaster("master-a"), templateArt("template.png"));
  await run("master-open");
  await release();
  expect((await savedAssets(saveSlot)).assets.texture?.name).toBe("mine.png");
});

it("master A's texture does not land on master B when B has none (#687)", async () => {
  const release = gateDecoding("template-a.png");
  const { saveSlot } = await mount();
  openMasterFile(otherMaster("master-a"), templateArt("template-a.png"));
  await run("master-open");
  openMasterFile(otherMaster("master-b"));
  await run("master-open");
  await release();
  const { label, assets } = await savedAssets(saveSlot);
  expect(label?.masterId).toBe("master-b");
  expect(assets.texture).toBeUndefined();
});

it("master A's slower texture does not replace master B's (#687)", async () => {
  const release = gateDecoding("template-a.png");
  const { saveSlot } = await mount();
  openMasterFile(otherMaster("master-a"), templateArt("template-a.png"));
  await run("master-open");
  openMasterFile(otherMaster("master-b"), templateArt("template-b.png"));
  await run("master-open");
  await release();
  expect((await savedAssets(saveSlot)).assets.texture?.name).toBe("template-b.png");
});

// #706: the open's effect ran in a render from before the restore's images
// landed, and it runs after them on the chain. Its read is held until they
// have rendered, as a real file read outlasts React's commit.
it("a v1 label opened during the boot restore keeps the master's images (#706)", async () => {
  const release = gateDecoding(null);
  let restore!: (r: unknown) => void;
  menu.restored = new Promise((r) => { restore = r; });
  const { props, saveSlot } = await mount();
  const master = lolevMaster();
  const logo = master.layers.find((l) => l.id === "logo") as ImageLayer;
  await act(async () => {
    restore({ master, assets: { customImages: { [logo.asset]: ownAsset("logo.png") } } });
    await new Promise((r) => setTimeout(r, 50));
  });
  const v1 = zipSync({ "config.json": strToU8(JSON.stringify({ version: 1, ...defaultConfig() })) });
  const file = new File([v1 as unknown as BlobPart], "old.label");
  let read!: () => void;
  const held = new Promise<void>((r) => { read = r; });
  file.arrayBuffer = async () => { await held; return v1.buffer as ArrayBuffer; };
  await act(async () => root.render(createElement(DocumentEditor, { ...props, fileToOpen: { seq: 1, file } })));
  await release();
  await act(async () => read());
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false), { timeout: 15000 });
  expect(Object.keys((await savedAssets(saveSlot)).assets.customImages ?? {})).toEqual([logo.asset]);
});

// Opening a label swaps the texture and mask out with the old label, so a load
// error for the one it replaced must not stay over the new label.
it("a texture load error does not outlive opening another label", async () => {
  vi.stubGlobal("createImageBitmap", async () => { throw new Error("Invalid image"); });
  const { props } = await mount();
  await act(async () => { fileDrag("drop", new File(["bad"], "broken.png", { type: "image/png" })); });
  await shown(TEXTURE_FAILED);
  expect(toastTitles()).toEqual([TEXTURE_FAILED]);
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} }, {});
  await act(async () => root.render(createElement(DocumentEditor, {
    ...props, fileToOpen: { seq: 1, file: new File([label as unknown as BlobPart], "beer.label") },
  })));
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false), { timeout: 15000 });
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
}, 30_000);

it("a texture that loads keeps another slot's error on screen", async () => {
  stubDecoding(["broken-mask.png"]);
  await mount();
  const maskFailed = 'Could not load mask "broken-mask.png": Invalid image';
  await dropArt(textureFile("broken-mask.png"), window.innerWidth - 10);
  await shown(maskFailed);
  await dropArt(textureFile("art.png"));
  await textureShown("art.png");
  await settle();
  expect(toastTitles()).toEqual([maskFailed]);
  expect(removedFlags()).toEqual(["false"]);
}, 30_000);

// Export PSD saves one file (White Ink is a spot channel inside it), so it
// opens a single dialog and confirms that one file.
/** A 2D context just able to flatten a plate: getImageData hands back a
 *  plate of the size asked for, red channel `red`. */
function flatCanvas(red: number) {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    resetTransform() {}, clearRect() {},
    getImageData: (_x: number, _y: number, width: number, height: number) =>
      ({ data: new Uint8ClampedArray([red, 0, 0, 255]), width, height }),
  } as never);
}

it("psd: Export PSD saves one PSD with the mask plate as White Ink, and names it", async () => {
  const pick = vi.fn(async ({ suggestedName }: { suggestedName: string }) => (
    { name: suggestedName, createWritable: async () => ({ write: async () => {}, close: async () => {} }) }));
  vi.stubGlobal("showSaveFilePicker", pick);
  flatCanvas(0);
  vi.mocked(buildPsd).mockClear();
  await mount();
  await act(async () => {
    menu.actions.find((c) => c.id === "export-psd")!.run();
    await vi.waitFor(() => expect(pick).toHaveBeenCalledOnce(), { timeout: 15000 });
  });
  const [name] = pick.mock.calls[0].map((options) => options.suggestedName);
  expect(name).toMatch(/\.psd$/);
  expect(name).not.toMatch(/-mask\.psd$/);
  await shown(`Saved ${name}`);
  expect(pick).toHaveBeenCalledOnce();
  // One build, the art plate, carrying both flattened plates.
  expect(vi.mocked(buildPsd).mock.calls.map(([, , mode, opts]) => [mode, !!opts?.composite, opts?.whiteInk?.data[0]]))
    .toEqual([["art", true, 0]]);
}, 30_000);

// No canvas means no White Ink plate: the print PSD fails instead of saving
// a print file without it.
it("psd: Export PSD without a canvas reports it and saves nothing", async () => {
  const pick = vi.fn();
  vi.stubGlobal("showSaveFilePicker", pick);
  await mount();
  await act(async () => { menu.actions.find((c) => c.id === "export-psd")!.run(); });
  // DOM updates land when an act() settles, so each poll flushes one.
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(document.body.textContent).toContain("No canvas to draw the White Ink plate.");
  }, { timeout: 15000 });
  expect(toastTitles()).toEqual([expect.stringMatching(/^Couldn't save .+\.psd$/)]);
  expect(pick).not.toHaveBeenCalled();
}, 30_000);

for (const [command, extension] of [["export-both", "pdf"], ["export-psds", "psd"]]) {
  it(`${extension}: cancelling artwork stops the pair (#254)`, async () => {
    const { pick } = picker();
    pick.mockRejectedValueOnce(new DOMException("Cancelled", "AbortError"));
    await mount(null, true);
    await act(async () => {
      menu.actions.find((c) => c.id === command)!.run();
      await vi.waitFor(() => expect(pick).toHaveBeenCalled(), { timeout: 4000 });
    });
    expect(pick, document.body.textContent ?? "").toHaveBeenCalledOnce();
    // A cancel is the user's own choice: nothing was saved, so nothing is said.
    // The export has ended (its row is enabled again) before anything is checked.
    await vi.waitFor(() => expect(menu.actions.find((c) => c.id === command)!.disabled).toBe(false), { timeout: 5_000 });
    await settle();
    expect(toastTitles()).toEqual([]);
  }, 30_000);
  it(`${extension}: Export again after a pair cancelled at the mask re-runs the ${extension} pair, asking`, async () => {
    const pick = vi.fn(async ({ suggestedName }: { suggestedName: string }) => {
      if (pick.mock.calls.length === 2) throw new DOMException("Cancelled", "AbortError");
      return { name: suggestedName, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
    });
    vi.stubGlobal("showSaveFilePicker", pick);
    await mount(null, true);
    await act(async () => {
      menu.actions.find((c) => c.id === command)!.run();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2), { timeout: 4000 });
    });
    await shown("wasn't saved");
    expect(toastTitles()).toEqual([expect.stringMatching(new RegExp(`-mask\\.${extension} wasn't saved$`))]);

    const again = [...document.querySelectorAll("button")].find((b) => b.textContent === "Export again")!;
    await act(async () => {
      again.click();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(4), { timeout: 4000 });
    });
    // The same pair again: the art file's dialog first, then the mask's.
    const [art, mask, artAgain, maskAgain] = pick.mock.calls.map(([options]) => options.suggestedName);
    expect([artAgain, maskAgain]).toEqual([art, mask]);
    await shown(`Saved ${art}, ${mask}`);
  }, 30_000);
  // The pair's As… command is gone once two-file export is switched off; the
  // warning's Export again then runs the format's single-file As… command.
  it(`${extension}: Export again after two-file export was switched off asks for the single ${extension}`, async () => {
    const pick = vi.fn(async ({ suggestedName }: { suggestedName: string }) => {
      if (pick.mock.calls.length === 2) throw new DOMException("Cancelled", "AbortError");
      return { name: suggestedName, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
    });
    vi.stubGlobal("showSaveFilePicker", pick);
    const { props } = await mount(null, true);
    await act(async () => {
      menu.actions.find((c) => c.id === command)!.run();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2), { timeout: 4000 });
    });
    await shown("wasn't saved");

    await act(async () => root.render(createElement(DocumentEditor, { ...props, render: { ...DEFAULT_RENDER, twoFilePdfExport: false } })));
    expect(menu.actions.some((c) => c.id === command)).toBe(false);
    const again = [...document.querySelectorAll("button")].find((b) => b.textContent === "Export again")!;
    if (extension === "psd") {
      // The print PSD needs a canvas for its White Ink plate, which happy-dom
      // lacks: it fails before any dialog, which shows the single-file export ran.
      await act(async () => { again.click(); });
      await shown("No canvas to draw the White Ink plate.");
      expect(pick).toHaveBeenCalledTimes(2);
      return;
    }
    await act(async () => {
      again.click();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(3), { timeout: 4000 });
    });
    expect(pick.mock.calls[2][0].suggestedName).toMatch(/^(?!.*-mask).*\.pdf$/);
    await shown("Saved ");
  }, 30_000);
  // Export again runs the menu's own export command, so it obeys the same gate:
  // a label made invalid since the warning exports nothing and says why.
  it(`${extension}: Export again on a blocked label shows Can't export yet and exports nothing`, async () => {
    const pick = vi.fn(async ({ suggestedName }: { suggestedName: string }) => {
      if (pick.mock.calls.length === 2) throw new DOMException("Cancelled", "AbortError");
      return { name: suggestedName, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
    });
    vi.stubGlobal("showSaveFilePicker", pick);
    const { props } = await mount(null, true);
    await act(async () => {
      menu.actions.find((c) => c.id === command)!.run();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2), { timeout: 4000 });
    });
    await shown("wasn't saved");

    // The label is replaced by one with an invalid barcode, which blocks export.
    const invalid = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { barcode: "123" } }, {});
    await act(async () => root.render(createElement(DocumentEditor, {
      ...props, fileToOpen: { seq: 1, file: new File([invalid as unknown as BlobPart], "bad.label") },
    })));
    // The export row stays enabled on a blocked label; the status region says
    // the label is blocked.
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(document.querySelector("[data-export-blocked-status]")!.textContent).toContain("Barcode");
    }, { timeout: 15000 });
    expect(menu.actions.find((c) => c.id === command)!.disabled).toBeFalsy();

    const again = [...document.querySelectorAll("button")].find((b) => b.textContent === "Export again")!;
    await act(async () => { again.click(); });
    await shown("Can't export yet");
    // Export again's own warning is gone; only the blocked toast is left.
    await vi.waitFor(() => expect(toastTitles()).toEqual(["Can't export yet"]), { timeout: 5_000 });
    expect(pick).toHaveBeenCalledTimes(2);
  }, 30_000);
  it(`${extension}: a refused mask write reports the saved artwork (#254)`, async () => {
    let writes = 0;
    const { pick, handle } = picker(async () => { if (++writes === 2) throw new Error("Disk full"); });
    handle.name = `renamed-art.${extension}`;
    await mount(null, true);
    await act(async () => {
      menu.actions.find((c) => c.id === command)!.run();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2), { timeout: 4000 });
    });
    await shown("Disk full");
    expect(toastTitles()).toEqual([expect.stringMatching(new RegExp(`^Couldn't save .+-mask\\.${extension}$`))]);
    expect(document.body.textContent).toContain(`Saved renamed-art.${extension}. Disk full`);
    // Toggling a plate reruns asset assembly; its success must not wipe the
    // export's error, which it did not set (#511).
    await toggle("mask");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(document.body.textContent).toContain("Disk full");
  }, 30_000);
  it(`${extension}: a finished export names both saved files (#400)`, async () => {
    // Each pick saves under the name the app suggested.
    const pick = vi.fn(async ({ suggestedName }: { suggestedName: string }) => (
      { name: suggestedName, createWritable: async () => ({ write: async () => {}, close: async () => {} }) }));
    vi.stubGlobal("showSaveFilePicker", pick);
    await mount(null, true);
    await act(async () => {
      menu.actions.find((c) => c.id === command)!.run();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2), { timeout: 4000 });
    });
    const [art, mask] = pick.mock.calls.map(([options]) => options.suggestedName);
    await shown(`Saved ${art}, ${mask}`);
    expect(toastTitles()).toEqual([`Saved ${art}, ${mask}`]);
    expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-type")).toBe("success");
  }, 30_000);
  it(`${extension}: an edit during the export withholds the confirmation (#400)`, async () => {
    // The first dialog waits until released, so an edit lands mid-export.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const pick = vi.fn(async ({ suggestedName }: { suggestedName: string }) => {
      if (pick.mock.calls.length === 1) await held;
      return { name: suggestedName, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
    });
    vi.stubGlobal("showSaveFilePicker", pick);
    await mount(null, true);
    await act(async () => {
      menu.actions.find((c) => c.id === command)!.run();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(1), { timeout: 4000 });
    });
    await toggle("warning");
    await act(async () => {
      release();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2), { timeout: 4000 });
    });
    // Let the export finish, then check it confirmed nothing.
    await vi.waitFor(() => expect(menu.actions.find((c) => c.id === command)!.disabled).toBe(false));
    await settle();
    expect(toastTitles()).toEqual([]);
  });
  it(`${extension}: the result toasts even when the tab went to the background`, async () => {
    // The dialog stays open while the user switches to another tab.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const pick = vi.fn(async ({ suggestedName }: { suggestedName: string }) => {
      if (pick.mock.calls.length === 1) await held;
      return { name: suggestedName, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
    });
    vi.stubGlobal("showSaveFilePicker", pick);
    const { props } = await mount(null, true);
    await act(async () => {
      menu.actions.find((c) => c.id === command)!.run();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(1), { timeout: 4000 });
    });
    await act(async () => root.render(createElement(DocumentEditor, { ...props, active: false })));
    await act(async () => {
      release();
      await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2), { timeout: 4000 });
    });
    const [art, mask] = pick.mock.calls.map(([options]) => options.suggestedName);
    await shown(`Saved ${art}, ${mask}`);
  }, 30_000);
}

// Export again goes through the live command table, so an edit made since the
// cancelled export is what the re-run builds.
it("psd: Export again after an edit builds the edited label", async () => {
  const pick = vi.fn(async ({ suggestedName }: { suggestedName: string }) => {
    if (pick.mock.calls.length === 2) throw new DOMException("Cancelled", "AbortError");
    return { name: suggestedName, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
  });
  vi.stubGlobal("showSaveFilePicker", pick);
  flatCanvas(0);
  vi.mocked(buildPsd).mockClear();
  await mount(null, true);
  await act(async () => {
    menu.actions.find((c) => c.id === "export-psds")!.run();
    await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2), { timeout: 15000 });
  });
  await shown("wasn't saved");
  const layerIds = () => vi.mocked(buildPsd).mock.calls.at(-1)![3]!.layers!.map((layer) => layer.id);
  expect(layerIds()).toContain("warning");

  await toggle("warning"); // the edit
  const again = [...document.querySelectorAll("button")].find((b) => b.textContent === "Export again")!;
  await act(async () => {
    again.click();
    await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(4), { timeout: 15000 });
  });
  expect(layerIds()).not.toContain("warning");
  await shown("Saved "); // the re-run finished
}, 30_000);

/** Stubs the browser open picker to hand back `m` packed as a .master, with
 *  a handle whose writes succeed (so it can also be Save Master's target). */
function openMasterFile(m: Master, assets: Parameters<typeof packMaster>[1] = {}) {
  const bytes = packMaster(m, assets);
  const handle = {
    name: "other.master",
    getFile: async () => new File([bytes as unknown as BlobPart], "other.master"),
    createWritable: vi.fn(async () => ({ write: async () => {}, close: async () => {} })),
  };
  vi.stubGlobal("showOpenFilePicker", async () => [handle]);
  return handle;
}
const run = (id: string) => act(async () => { await menu.actions.find((c) => c.id === id)!.run(); await new Promise((r) => setTimeout(r, 10)); });
const reviewRows = () => document.querySelectorAll("[data-row]").length;

const aiWrites = () => desktopSave.writes.filter((write) => write.name.endsWith(".ai"));
async function exportAi(command = "export-ai") {
  await run(command);
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(menu.actions.find((action) => action.id === command)!.disabled).toBe(false);
  }, { timeout: 5000 });
}
function aiLabel(name: string, seq = 1): FileToOpen {
  const bytes = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { name } }, {});
  return { seq, file: new File([bytes as unknown as BlobPart], `${name}.label`) };
}
/** Stop after the snapshot reaches the worker, before its file can be saved. */
async function holdAi() {
  // The app's ES2022 target predates Promise.withResolvers.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const worker = vi.mocked(buildPdfOffThread);
  worker.mockImplementationOnce(async (job) => {
    expect(job.plate).toBe("ai");
    await held;
    return new Uint8Array([65, 73]);
  });
  const before = worker.mock.calls.length;
  await run("export-ai");
  await vi.waitFor(() => expect(worker.mock.calls.length).toBe(before + 1), { timeout: 5000 });
  expect(menu.actions.find((action) => action.id === "export-ai")!.disabled).toBe(true);
  return release;
}

it("ai: a first label save drops the unsaved label's destination, preserving spaces and Unicode", async () => {
  const { saveSlot } = await mount();
  desktopSave.path = "/Exports/Avant première.ai";
  await exportAi();
  await exportAi();
  desktopSave.path = "/Labels/Été de Montréal.label";
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  desktopSave.path = "/Exports/Été de Montréal.ai";
  await exportAi();
  await exportAi();
  expect(aiWrites().map(({ suggested, name, target }) => ({ suggested, name, target }))).toEqual([
    { suggested: "label.ai", name: "/Exports/Avant première.ai", target: null },
    { suggested: "/Exports/Avant première.ai", name: "/Exports/Avant première.ai", target: { path: "/Exports/Avant première.ai" } },
    { suggested: "/Labels/Été de Montréal.ai", name: "/Exports/Été de Montréal.ai", target: null },
    { suggested: "/Exports/Été de Montréal.ai", name: "/Exports/Été de Montréal.ai", target: { path: "/Exports/Été de Montréal.ai" } },
  ]);
  expect(aiWrites().map(({ bytes }) => [...bytes])).toEqual([[65, 73], [65, 73], [65, 73], [65, 73]]);
}, 30_000);

it("ai: Save As changes the label scope, and Illustrator As replaces only its new destination", async () => {
  const { saveSlot } = await mount();
  desktopSave.path = "/Labels/Crème Brûlée.label";
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  desktopSave.path = "/Exports/Original crème.ai";
  await exportAi();
  desktopSave.path = "/Labels/Crème Brûlée réserve.label";
  await run("project-save-as");
  desktopSave.path = "/Exports/Réserve spéciale.ai";
  await exportAi();
  desktopSave.path = "/Exports/Réserve finale.ai";
  await exportAi("export-ai-as");
  await exportAi();
  expect(aiWrites().map(({ suggested, name, target }) => ({ suggested, name, target }))).toEqual([
    { suggested: "/Labels/Crème Brûlée.ai", name: "/Exports/Original crème.ai", target: null },
    { suggested: "/Labels/Crème Brûlée réserve.ai", name: "/Exports/Réserve spéciale.ai", target: null },
    { suggested: "/Exports/Réserve spéciale.ai", name: "/Exports/Réserve finale.ai", target: null },
    { suggested: "/Exports/Réserve finale.ai", name: "/Exports/Réserve finale.ai", target: { path: "/Exports/Réserve finale.ai" } },
  ]);
}, 30_000);

it("ai: opening another unsaved label forgets the previous label's destination", async () => {
  const { props } = await mount();
  desktopSave.path = "/Exports/Ancienne bière.ai";
  await exportAi();
  await act(async () => root.render(createElement(DocumentEditor, { ...props, fileToOpen: aiLabel("Nouvelle bière") })));
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false));
  desktopSave.path = "/Exports/Nouvelle bière.ai";
  await exportAi();
  await exportAi();
  expect(aiWrites().map(({ suggested, name, target }) => ({ suggested, name, target }))).toEqual([
    { suggested: "label.ai", name: "/Exports/Ancienne bière.ai", target: null },
    { suggested: "nouvelle-bi-re.ai", name: "/Exports/Nouvelle bière.ai", target: null },
    { suggested: "/Exports/Nouvelle bière.ai", name: "/Exports/Nouvelle bière.ai", target: { path: "/Exports/Nouvelle bière.ai" } },
  ]);
}, 30_000);

for (const saveAs of [false, true]) {
  it(`ai: ${saveAs ? "Save As" : "a first save"} during a build cannot remember the old label's destination`, async () => {
    const { saveSlot } = await mount();
    if (saveAs) {
      desktopSave.path = "/Labels/Ancienne bière.label";
      await act(async () => { expect(await saveSlot.current!()).toBe(true); });
    }
    const release = await holdAi();
    desktopSave.path = "/Labels/Édition suivante.label";
    if (saveAs) await run("project-save-as");
    else await act(async () => { expect(await saveSlot.current!()).toBe(true); });
    desktopSave.path = "/Exports/Ancienne bière.ai";
    await act(async () => { release(); });
    await vi.waitFor(() => expect(aiWrites()).toHaveLength(1));
    await vi.waitFor(() => expect(menu.actions.find((action) => action.id === "export-ai")!.disabled).toBe(false));
    desktopSave.path = "/Exports/Édition suivante.ai";
    await exportAi();
    expect(aiWrites().map(({ suggested, name, target }) => ({ suggested, name, target }))).toEqual([
      { suggested: saveAs ? "/Labels/Ancienne bière.ai" : "label.ai", name: "/Exports/Ancienne bière.ai", target: null },
      { suggested: "/Labels/Édition suivante.ai", name: "/Exports/Édition suivante.ai", target: null },
    ]);
  }, 30_000);
}

it("ai: an old build completing after Open cannot plant its target on the replacement label", async () => {
  const { props } = await mount();
  const release = await holdAi();
  await act(async () => root.render(createElement(DocumentEditor, { ...props, fileToOpen: aiLabel("Bière suivante") })));
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false));
  desktopSave.path = "/Exports/Ancienne bière.ai";
  await act(async () => { release(); });
  await vi.waitFor(() => expect(aiWrites()).toHaveLength(1));
  await vi.waitFor(() => expect(menu.actions.find((action) => action.id === "export-ai")!.disabled).toBe(false));
  await settle();
  expect(toastTitles()).toEqual([]);
  desktopSave.path = "/Exports/Bière suivante.ai";
  await exportAi();
  expect(aiWrites().map(({ suggested, target }) => ({ suggested, target }))).toEqual([
    { suggested: "label.ai", target: null },
    { suggested: "bi-re-suivante.ai", target: null },
  ]);
}, 30_000);

it("ai: closing a tab during its build leaves the new tab's destination and toasts alone", async () => {
  await mount();
  const release = await holdAi();
  await act(async () => root.unmount());
  container.remove();
  await unmountToaster();
  await mount(aiLabel("Bière indépendante"));
  await vi.waitFor(() => expect(menu.actions.find((action) => action.id === "export-ai")!.disabled).toBe(false));
  desktopSave.path = "/Exports/Tab fermé.ai";
  await act(async () => { release(); });
  await vi.waitFor(() => expect(aiWrites()).toHaveLength(1));
  await settle();
  expect(toastTitles()).toEqual([]);
  desktopSave.path = "/Exports/Bière indépendante.ai";
  await exportAi();
  await exportAi();
  expect(aiWrites().map(({ suggested, name, target }) => ({ suggested, name, target }))).toEqual([
    { suggested: "label.ai", name: "/Exports/Tab fermé.ai", target: null },
    { suggested: "bi-re-ind-pendante.ai", name: "/Exports/Bière indépendante.ai", target: null },
    { suggested: "/Exports/Bière indépendante.ai", name: "/Exports/Bière indépendante.ai", target: { path: "/Exports/Bière indépendante.ai" } },
  ]);
}, 30_000);

it("Open Master during a Save Master write keeps the opened master, its baseline and its save target", async () => {
  let finish!: () => void;
  const { pick, close } = picker(() => new Promise<void>((resolve) => { finish = resolve; }));
  await mount();
  await toggle("warning");
  await promoteWarning();
  const other = openMasterFile({ ...lolevMaster(), id: "master-other", name: "Other" });
  await run("master-open");
  await act(async () => finish());
  // The write's last step has run; the commit after it takes a moment more.
  await vi.waitFor(() => expect(close).toHaveBeenCalled(), { timeout: 5_000 });
  await settle();
  // The finished write must not pull the doc back to the saved master…
  expect(document.querySelector("#master-picker")?.textContent).toContain("Other");
  expect(document.body.textContent).not.toContain("Could not");
  // …nor announce a save of the master the document left.
  expect(toastTitles()).toEqual([]);
  // …nor move Other's baseline: its review lists only this label's override.
  await run("master-save");
  expect(reviewRows()).toBe(1);
  // …nor steal Other's save target: saving it writes to the file it came from.
  const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save Master")!;
  await act(async () => { save.click(); await new Promise((r) => setTimeout(r, 10)); });
  expect(pick).toHaveBeenCalledOnce();
  expect(other.createWritable).toHaveBeenCalledOnce();
}, 30_000);

// #696: the save's last await records the master in the library. An Open Master
// landing there owns the baseline; the save resuming must not move it back.
it("Open Master while a Save Master records its file keeps the opened master's baseline", async () => {
  picker();
  const { onMeta } = await mount();
  await toggle("warning");
  let release!: () => void;
  menu.holdRemember = new Promise<void>((resolve) => { release = resolve; });
  await promoteWarning();
  await vi.waitFor(() => expect(menu.remembering).toBe(true), { timeout: 5_000 });
  openMasterFile({ ...lolevMaster(), id: "master-other", name: "Other" });
  await run("master-open");
  await act(async () => { release(); await new Promise((r) => setTimeout(r, 10)); });
  expect(document.querySelector("#master-picker")?.textContent).toContain("Other");
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ masterUnsaved: false });
  // Nothing to save: it is not diffed against the master the save just wrote.
  expect(menu.actions.find((c) => c.id === "master-save")!.disabled).toBe(true);
}, 30_000);

it("the benched-values toast survives the master's texture loading (#11)", async () => {
  class FakeBitmap { width = 10; height = 10; close() {} }
  // The decode is held until the toast is on screen: Sonner takes a dismissal
  // sent in the same tick as the toast it names for the toast's own creation.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  vi.stubGlobal("createImageBitmap", async () => { await held; return new FakeBitmap(); });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(new Blob(["png"])));
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { volume: "16 FL OZ" } }, {});
  await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const base = lolevMaster();
  openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") },
    { texture: { name: "art.png", bytes: new Uint8Array([137, 80, 78, 71]) } });
  await run("master-open");
  // Opening a master that hides a filled value switches at once.
  await shown("volume");
  // Its texture then loads, which the Background well shows once it has; the
  // toast is not the texture's to clear.
  await act(async () => release());
  await textureShown("art.png");
  await settle();
  expect(toastTitles()).toEqual(["Switched to “Other”"]);
  expect(removedFlags()).toEqual(["false"]);
  expect(document.querySelector("[data-sonner-toast] [data-description]")!.textContent).toContain("volume");
}, 30_000);

// A pinned clock puts each landing inside history's 500 ms window however loaded
// the machine is: without its own step, ⌘Z would revert the toggle beside it.
const qrPressed = () =>
  document.querySelector('[data-layer-id="qr"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed");
const pressUndo = () => act(async () => {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
});

it("a master switch just after an edit is its own undo step (#702)", async () => {
  await mount();
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + 10_000);
  await toggle("qr");
  openMasterFile({ ...lolevMaster(), id: "master-other", name: "Other" });
  await run("master-open");
  expect(document.querySelector("#master-picker")?.textContent).toContain("Other");
  await pressUndo();
  expect(document.querySelector("#master-picker")?.textContent).toContain("Lolev");
  expect(qrPressed()).toBe("false");
}, 30_000);

it("a Save Master landing just after an edit is its own undo step (#702)", async () => {
  let finish!: () => void;
  picker(() => new Promise<void>((resolve) => { finish = resolve; }));
  await mount();
  await toggle("warning");
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + 10_000);
  await promoteWarning();
  await toggle("qr");
  await act(async () => { finish(); await new Promise((r) => setTimeout(r, 10)); });
  await pressUndo();
  expect(qrPressed()).toBe("false");
}, 30_000);

/** A label filling `volume`, and a master without that layer to open over it. */
async function openHidingMaster() {
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { volume: "16 FL OZ" } }, {});
  const { onMeta } = await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const base = lolevMaster();
  const handle = openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") });
  await run("master-open");
  return { ...handle, onMeta };
}

// A second switch replaces the first one's toast rather than stacking beside it.
it("two quick master switches leave one Switched toast", async () => {
  const label = packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { volume: "16 FL OZ", abv: "5%" },
  }, {});
  await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const base = lolevMaster();
  openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") });
  await run("master-open");
  await shown("Switched to “Other”");
  openMasterFile({ ...base, id: "master-third", name: "Third", layers: base.layers.filter((l) => l.id !== "abv") });
  await run("master-open");
  await shown("Switched to “Third”");
  await settle();
  expect(toastTitles()).toEqual(["Switched to “Third”"]);
}, 30_000);

// No confirm card: the switch is one undoable step, and the toast offers the undo.
it("Open Master over hidden values offers Undo, which restores them", async () => {
  const { onMeta } = await openHidingMaster();
  expect(document.querySelector("#master-picker-preview")).toBeNull();
  expect(document.querySelector("#master-picker")?.textContent).toContain("Other");
  expect(localStorage.getItem("labellab.lastMaster")).toBe("master-other");
  expect(document.querySelector('[data-layer-id="volume"]')).toBeNull();
  // The toast names the master, what was set aside, and carries the Undo.
  await shown("Switched to “Other”");
  const toast = document.querySelector("[data-sonner-toast]")!;
  expect(toast.getAttribute("data-type")).toBe("info");
  expect(toast.querySelector("[data-description]")!.textContent).toContain("volume");
  expect(toast.textContent).not.toContain("Note:");
  const undo = [...toast.querySelectorAll("button")].find((b) => b.textContent === "Undo")!;
  onMeta.mockClear();
  await act(async () => undo.click());
  expect(document.querySelector("#master-picker")?.textContent).toContain("Lolev");
  expect(document.querySelector('[data-layer-id="volume"]')).not.toBeNull();
  // Like ⌘Z, the undo is an edit: the tab reads as changed.
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: true });
}, 30_000);

// The undo is the switch's own: once the document has moved on, its Undo could
// only do nothing, so the toast goes with the edit rather than offer it.
it("the Switched toast is dismissed once the label is edited", async () => {
  await openHidingMaster();
  await shown("Switched to “Other”");
  await toggle("warning");
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
  // The edit stands; nothing undid the switch.
  expect(document.querySelector("#master-picker")?.textContent).toContain("Other");
  expect(warningPressed()).toBe("false");
}, 30_000);

// The toast leaves with an exit animation, and its Undo button stays clickable
// until it is gone. A click in that window must not undo the switch the edit has
// since moved past (the guard in commitRebind's action). The button is held from
// before the edit, as a click that lands mid-exit would hold it.
it("the Undo of a Switched toast that is leaving does nothing", async () => {
  await openHidingMaster();
  await shown("Switched to “Other”");
  const undo = [...document.querySelectorAll<HTMLButtonElement>("[data-sonner-toast] button")]
    .find((b) => b.textContent === "Undo")!;
  await toggle("warning");
  // Not gone yet: otherwise a click here would reach no handler and prove nothing.
  expect(undo.isConnected).toBe(true);
  await act(async () => undo.click());
  expect(document.querySelector("#master-picker")?.textContent).toContain("Other");
  expect(document.querySelector('[data-layer-id="volume"]')).toBeNull();
  expect(warningPressed()).toBe("false");
}, 30_000);

// Its Undo acts on this editor's document, so it must not outlive the tab.
it("closing the tab dismisses its Switched toast", async () => {
  await openHidingMaster();
  await shown("Switched to “Other”");
  await act(async () => root.unmount());
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
}, 30_000);

// "Could not quit" is its own failure: it must not replace the install or
// update error the menu reported, nor be replaced by one.
it("a failed Quit and a failed menu install are two toasts", async () => {
  await mount();
  await act(async () => { menu.nativeError("Could not install the native menu: no icon"); });
  await shown("Could not install the native menu: no icon");
  await act(async () => { menu.nativeError("Could not quit: window is gone", "quit"); });
  await shown("Could not quit: window is gone");
  expect([...toastTitles()].sort()).toEqual([
    "Could not install the native menu: no icon", "Could not quit: window is gone"]);
  // A repeat of either still replaces its own.
  await act(async () => { menu.nativeError("Could not update the native menu: busy"); });
  await shown("Could not update the native menu: busy");
  await settle();
  expect([...toastTitles()].sort()).toEqual([
    "Could not quit: window is gone", "Could not update the native menu: busy"]);
});

it("⌘Z restores the master the toast's Undo would", async () => {
  await openHidingMaster();
  await run("undo");
  expect(document.querySelector("#master-picker")?.textContent).toContain("Lolev");
  expect(document.querySelector('[data-layer-id="volume"]')).not.toBeNull();
});

/** Stubs the browser open picker to hand back `bytes` as other.master. */
function stubMasterBytes(bytes: Uint8Array) {
  const getFile = vi.fn(async () => new File([bytes as unknown as BlobPart], "other.master"));
  vi.stubGlobal("showOpenFilePicker", async () => [{ name: "other.master", getFile }]);
  return getFile;
}
it("opening a second label with benched values replaces the first one's warning", async () => {
  const benched = (layer: string) => new File([packLabel(
    { formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { [layer]: "stale" } }, {}) as unknown as BlobPart], `${layer}.label`);
  const { props } = await mount({ seq: 1, file: benched("gone-one") });
  await shown("gone-one");
  await act(async () => root.render(createElement(DocumentEditor, { ...props, fileToOpen: { seq: 2, file: benched("gone-two") } })));
  await shown("gone-two");
  await settle();
  expect(toastTitles()).toEqual(["Opened gone-two.label with changes"]);
  expect(document.querySelector("[data-sonner-toast] [data-description]")!.textContent).toContain("gone-two");
}, 30_000);

it("Open Master reports a file that is not a master as an error toast", async () => {
  stubMasterBytes(new TextEncoder().encode("not a master"));
  await mount();
  await run("master-open");
  await shown("Could not open master: ");
  expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-type")).toBe("error");
  expect(document.querySelector("#master-picker")?.textContent).toContain("Lolev");
}, 30_000);

it("Open Master leaves a collapsed sidebar collapsed", async () => {
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { volume: "16 FL OZ" } }, {});
  await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const sidebar = () => document.querySelector('[data-slot="sidebar"]')!.getAttribute("data-state");
  act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true, cancelable: true })); });
  expect(sidebar()).toBe("collapsed");
  const base = lolevMaster();
  openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") });
  await run("master-open");
  expect(sidebar()).toBe("collapsed");
});

it("Open Master over hidden values binds Save Master to the opened file", async () => {
  const other = await openHidingMaster();
  expect(document.querySelector("#master-picker")?.textContent).toContain("Other");
  await toggle("warning");
  await run("master-save");
  const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save Master")!;
  await act(async () => { save.click(); await new Promise((r) => setTimeout(r, 10)); });
  expect(other.createWritable).toHaveBeenCalledOnce();
});

// #682: a bound file changed since this tab last saw it (another tab's Save
// Master, a cloud sync) stops for the alert instead of being overwritten.
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
async function savedLabelThenChangedOnDisk() {
  desktopSave.path = "/Users/ted/labels/Beer.label";
  const { saveSlot } = await mount();
  await act(async () => { await saveSlot.current!(); });
  await settled(); // the bind's stat lands
  expect(desktopSave.targets).toEqual([null]);
  desktopSave.mtime = 2;
  await toggle("warning");
  return saveSlot;
}
async function savedMasterThenChangedOnDisk() {
  desktopSave.path = "/Users/ted/masters/Lolev.master";
  await mount();
  await reorderName();
  await run("master-save");
  await settled();
  expect(desktopSave.targets).toEqual([null]);
  desktopSave.mtime = 2;
  await reorderName();
}

it("a label changed on disk stays unwritten when the alert is cancelled (#682)", async () => {
  const saveSlot = await savedLabelThenChangedOnDisk();
  let saved: boolean | undefined;
  await act(async () => { saved = await saveSlot.current!(); });
  expect(saved).toBe(false);
  expect(desktopSave.targets).toHaveLength(1);
});

it("a label changed on disk is rewritten only on Overwrite, then saves quietly (#682)", async () => {
  const saveSlot = await savedLabelThenChangedOnDisk();
  desktopSave.answer = "Overwrite";
  await act(async () => { await saveSlot.current!(); });
  await settled();
  expect(desktopSave.targets).toEqual([null, { path: "/Users/ted/labels/Beer.label" }]);
  desktopSave.answer = "Cancel"; // the new mtime is the baseline now: no alert
  await toggle("warning");
  await act(async () => { await saveSlot.current!(); });
  expect(desktopSave.targets).toHaveLength(3);
});

it("Save As from the alert takes a label through the dialog (#682)", async () => {
  const saveSlot = await savedLabelThenChangedOnDisk();
  desktopSave.answer = "Save As…";
  await act(async () => { await saveSlot.current!(); });
  expect(desktopSave.targets).toEqual([null, null]);
});

it("an unchanged label saves with no alert (#682)", async () => {
  desktopSave.path = "/Users/ted/labels/Beer.label";
  const { saveSlot } = await mount();
  await act(async () => { await saveSlot.current!(); });
  await settled();
  await toggle("warning");
  await act(async () => { await saveSlot.current!(); }); // answer stays Cancel
  expect(desktopSave.targets).toHaveLength(2);
});

it("a master changed on disk stays unwritten when the alert is cancelled (#682)", async () => {
  await savedMasterThenChangedOnDisk();
  await run("master-save");
  expect(desktopSave.targets).toHaveLength(1);
});

it("a master changed on disk is rewritten on Overwrite (#682)", async () => {
  await savedMasterThenChangedOnDisk();
  desktopSave.answer = "Overwrite";
  await run("master-save");
  expect(desktopSave.targets).toEqual([null, { path: "/Users/ted/masters/Lolev.master" }]);
});

it("Save As from the alert forks the master through the dialog (#682)", async () => {
  await savedMasterThenChangedOnDisk();
  desktopSave.answer = "Save As…";
  await run("master-save");
  expect(desktopSave.targets).toEqual([null, null]);
});

// The master's art only fills slots the label left empty, so art the label
// already has wins over the opened master's texture.
it("Open Master keeps art the label already has", async () => {
  stubDecoding([]);
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { volume: "16 FL OZ" } }, {});
  const { props, saveSlot } = await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false));
  const art = textureFile("mine.png");
  await dropArt(art);
  await textureShown(art.name);

  const base = lolevMaster();
  openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") },
    templateArt("master-art.png"));
  await run("master-open");
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"));

  // Preview decodes also use createImageBitmap. Check the artwork Save actually keeps (#767).
  const saved = await savedAssets(saveSlot);
  expect(saved.label?.masterId).toBe("master-other");
  expect(saved.assets.texture).toMatchObject({ name: art.name, bytes: new Uint8Array(await art.arrayBuffer()) });
});

it("a promotion whose layer is deleted during the write doesn't cost the others", async () => {
  let finish!: () => void;
  picker(() => new Promise<void>((resolve) => { finish = resolve; }));
  await mount();
  await toggle("warning");
  await toggle("storeCold");
  await act(async () => menu.actions.find((c) => c.id === "master-save")!.run());
  for (const id of ["promote-warning-enabled", "promote-storeCold-enabled"]) {
    const row = document.querySelector(`[data-row="${id}"]`)!;
    await act(async () => (row.closest("label")!.querySelector("input") as HTMLInputElement).click());
  }
  const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save Master")!;
  await act(async () => save.click());
  const warning = document.querySelector('[data-layer-id="warning"] [data-slot="sidebar-menu-button"]') as HTMLElement;
  await act(async () => warning.click());
  await act(async () => { warning.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
  expect(document.querySelector('[data-layer-id="warning"]')).toBeNull();
  await act(async () => { finish(); await new Promise((r) => setTimeout(r, 10)); });
  expect(document.body.textContent).not.toContain("Unknown layer");
  // Store cold's promotion still stands in the document, so the next review
  // can't offer to revert it — only the deletion the user really made.
  expect(document.querySelector('[data-layer-id="storeCold"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed")).toBe("false");
  await act(async () => menu.actions.find((c) => c.id === "master-save")!.run());
  expect(document.querySelector('[data-row*="storeCold"]')).toBeNull();
});

/** A .label handle whose `logo` value is `logo`, with `assets` embedded. */
function logoLabel(logo: string, assets: Parameters<typeof packLabel>[1] = {}, enabledVariants: string[] = []) {
  const bytes = packLabel({ formatVersion: 3, masterId: lolevMaster().id, enabledVariants, values: { logo } }, assets);
  return { seq: 1, handle: { name: "a.label", getFile: async () => new File([bytes as unknown as BlobPart], "a.label") } as unknown as FileSystemFileHandle };
}
/** Opens the review via `cmd`, ticks the logo image promotion, saves, and
 *  resolves with the bytes written. */
async function promoteLogo(cmd: string, written: () => Uint8Array | undefined) {
  await vi.waitFor(() => expect(document.querySelector('[data-layer-id="logo"]')).not.toBeNull());
  await run(cmd);
  const row = await vi.waitFor(() => {
    const r = document.querySelector('[data-row="promote-logo-asset-value"]');
    expect(r, [...document.querySelectorAll("[data-row]")].map((e) => e.getAttribute("data-row")).join()).not.toBeNull();
    return r!;
  });
  await act(async () => (row.closest("label")!.querySelector("input") as HTMLInputElement).click());
  const save = [...document.querySelectorAll("button")].find((b) => /^Save Master/.test(b.textContent?.trim() ?? "") && b.closest("[role=dialog]"))!;
  await act(async () => save.click());
  return vi.waitFor(() => { expect(written()).toBeDefined(); return written()!; });
}

// Save Master bundles a promoted image's bytes. A variant stores only the
// fields it changes, so a promotion into Collab writes `{ asset }` with no
// `kind` — the variant-target case is the one that used to ship without bytes.
it.each([
  { name: "base master", variants: [] as string[], cmd: "master-save", target: (m: Master) => m.layers.find((l) => l.id === "logo") },
  { name: "Collab variant", variants: ["collab"], cmd: "master-save", target: (m: Master) => m.variants.find((v) => v.id === "collab")!.layers.logo },
  { name: "Save Master As fork", variants: [] as string[], cmd: "master-save-as", target: (m: Master) => m.layers.find((l) => l.id === "logo") },
])("Save Master writes a promoted image value's bytes into the .master ($name)", async ({ variants, cmd, target }) => {
  vi.stubGlobal("createImageBitmap", async () => ({ width: 10, height: 5, close() {} }));
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 5"><rect width="10" height="5"/></svg>');
  let written: Uint8Array | undefined;
  picker(async (b) => { written = b; });
  await mount(logoLabel("img1", { customImages: { img1: { name: "script.svg", bytes: svg } } }, variants));
  const { master, assets } = unpackMaster(await promoteLogo(cmd, () => written));
  expect(target(master)).toMatchObject({ asset: "img1" });
  expect(assets.customImages?.img1?.name).toBe("script.svg");
  expect(assets.customImages?.img1?.bytes).toEqual(svg);
});

// A label whose value names an image its zip lacks: the promotion still
// writes the id, but no save can carry bytes that don't exist — say so, in a
// toast of its own that stays until closed.
it("an image with no file to save warns in its own toast", async () => {
  let written: Uint8Array | undefined;
  picker(async (b) => { written = b; }, "Lolev.master");
  await mount(logoLabel("ghost"));
  await promoteLogo("master-save", () => written);
  await shown("1 image in Lolev.master has no file to save");
  const toasts = [...document.querySelectorAll("[data-sonner-toast]")];
  const warning = toasts.find((li) => li.getAttribute("data-type") === "warning")!;
  expect(warning.querySelector("[data-title]")!.textContent).toBe("1 image in Lolev.master has no file to save");
  expect(warning.querySelector("[data-description]")!.textContent).toBe("It will be blank when you reopen this master.");
  const saved = toasts.find((li) => li.getAttribute("data-type") === "success")!;
  expect(saved.querySelector("[data-title]")!.textContent).toBe("Saved Lolev.master");
  expect(saved.textContent).not.toContain("no file");
  expect(toasts).toHaveLength(2);
}, 30_000);

// A render error belongs to the tab whose preview failed: it shows while that
// tab is in front, goes when it is not, and comes back with it. A frame that
// draws fine takes it away.
it("a render error toast belongs to its tab", async () => {
  const { props } = await mount();
  const showTab = (active: boolean) => act(async () => root.render(createElement(DocumentEditor, { ...props, active })));
  await act(async () => menu.renderError!("Preview failed: boom"));
  await shown("Preview failed: boom");
  expect(toastTypes()).toEqual(["error"]);
  expect(headerMessages()).toHaveLength(0);

  await showTab(false);
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
  await showTab(true);
  await shown("Preview failed: boom");
  expect(toastTitles()).toEqual(["Preview failed: boom"]);

  await act(async () => menu.renderError!(""));
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
}, 30_000);

// The warning is about the label, not about one edit: it shows when it first
// appears, and an edit that leaves the same warning in place does not bring it
// back after the user closed it.
it("a label overriding an unknown layer warns once", async () => {
  const ghost = packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {}, overrides: { ghost: { x: 10 } },
  }, {});
  await mount({ seq: 1, file: new File([ghost as unknown as BlobPart], "ghost.label") });
  const sentence = 'Label overrides unknown layer "ghost"; skipped.';
  await shown(sentence);
  expect(toastTitles()).toEqual([sentence]);
  expect(toastTypes()).toEqual(["warning"]);
  expect(headerMessages()).toHaveLength(0);

  act(() => { document.querySelector<HTMLButtonElement>("[data-close-button]")!.click(); });
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
  await toggle("warning");
  await settle();
  expect(toastTitles()).toEqual([]);
}, 30_000);

// The header carries no messages: every error, warning and result is a toast.
it("the header shows no message after an export succeeds", async () => {
  picker();
  flatCanvas(0);
  await mount();
  await act(async () => { menu.actions.find((c) => c.id === "export-psd")!.run(); });
  await shown("Saved ");
  expect(toastTypes()).toEqual(["success"]);
  expect(headerMessages()).toHaveLength(0);
  expect(document.querySelector("header")!.textContent).not.toContain("Saved");
}, 30_000);

// The font gate and the asset assembly both hit the failure; they are one
// source, so there is one toast.
it("the header shows no message after an asset error", async () => {
  menu.fontError = "font file is gone";
  await mount();
  await shown("font file is gone");
  await settle();
  expect(toastTitles()).toEqual(["font file is gone"]);
  expect(toastTypes()).toEqual(["error"]);
  expect(headerMessages()).toHaveLength(0);
  expect(document.querySelector("header")!.textContent).not.toContain("font file is gone");
}, 30_000);

// ---- Toast paths: which toasts go with the tab, which stay, and the error paths ----

const MASK_FAILED = 'Could not load mask "broken-mask.png": Invalid image';
/** Drops a texture and a mask that both fail to decode, and waits for their toasts. */
async function dropBrokenArt() {
  stubDecoding(["broken.png", "broken-mask.png"]);
  const editor = await mount();
  await dropArt(textureFile("broken.png"));
  await dropArt(textureFile("broken-mask.png"), window.innerWidth - 10);
  await shown(TEXTURE_FAILED);
  await shown(MASK_FAILED);
  return editor;
}
const bothArtErrors = [MASK_FAILED, TEXTURE_FAILED];

// The open warnings of a label and of a restore are covered where they arise
// (stale-label-ids-dom, recovery-open-dom); this is the image's.
it("closing the tab dismisses its missing-image warning", async () => {
  const warning = "1 image in Lolev.master has no file to save";
  let written: Uint8Array | undefined;
  picker(async (b) => { written = b; }, "Lolev.master");
  await mount(logoLabel("ghost"));
  await promoteLogo("master-save", () => written);
  await shown(warning);
  await act(async () => root.unmount());
  // The Saved toast fades on its own, so only the warning is looked for.
  await vi.waitFor(() => expect(toastTitles()).not.toContain(warning), { timeout: 5_000 });
}, 30_000);

it("a promotion that fails to apply shows the load-error toast and writes nothing", async () => {
  const { pick } = picker();
  menu.promoteError = "layer id is taken";
  await mount();
  await run("master-save-as");
  await shown("Could not save master: layer id is taken");
  expect(toastTitles()).toEqual(["Could not save master: layer id is taken"]);
  expect(toastTypes()).toEqual(["error"]);
  expect(pick).not.toHaveBeenCalled();
}, 30_000);

it("a Save Master write that fails shows the load-error toast", async () => {
  picker(async () => { throw new Error("Disk full"); }, "Lolev.master");
  await mount();
  await run("master-save-as");
  await shown("Could not save master: Disk full");
  expect(toastTitles()).toEqual(["Could not save master: Disk full"]);
  expect(toastTypes()).toEqual(["error"]);
}, 30_000);

it("a boot restore that fails shows the load-error toast", async () => {
  menu.restoreError = "library unreadable";
  await mount();
  await shown("Could not restore master: library unreadable");
  expect(toastTitles()).toEqual(["Could not restore master: library unreadable"]);
  expect(toastTypes()).toEqual(["error"]);
}, 30_000);

// A read that fails is retried quietly twice (the OS may still be materialising
// the file); only the last failure is reported.
it("a label file that cannot be read reports the failure after the quiet retries", async () => {
  const getFile = vi.fn(async () => { throw new Error("disk went away"); });
  await mount({ seq: 1, handle: { name: "gone.label", getFile } as unknown as FileSystemFileHandle });
  await shown("Could not open label: disk went away");
  expect(getFile).toHaveBeenCalledTimes(3);
  expect(toastTitles()).toEqual(["Could not open label: disk went away"]);
  expect(toastTypes()).toEqual(["error"]);
}, 30_000);

it("a label file read that was aborted reports nothing", async () => {
  const getFile = vi.fn(async () => { throw new DOMException("Aborted", "AbortError"); });
  const { props } = await mount({ seq: 1, handle: { name: "gone.label", getFile } as unknown as FileSystemFileHandle });
  // The open ends after its third read; any report would land a tick later.
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1, false), { timeout: 15000 });
  expect(getFile).toHaveBeenCalledTimes(3);
  await settle();
  expect(toastTitles()).toEqual([]);
}, 30_000);

// The retry loop reports its own failures; this is the open's outer catch,
// reached when reading the recovery snapshot again (for the new tab's key) fails.
it("a recovered snapshot that cannot be read again reports it", async () => {
  const bytes = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} }, {});
  const file = new File([bytes as unknown as BlobPart], "alpha.label");
  let reads = 0;
  file.arrayBuffer = async () => {
    if (reads++) throw new Error("snapshot unreadable");
    return bytes.slice().buffer as ArrayBuffer;
  };
  await mount({ seq: 1, file, recovered: "old:1" });
  await shown("Could not open label: snapshot unreadable");
  expect(toastTitles()).toEqual(["Could not open label: snapshot unreadable"]);
}, 30_000);

// With no file picker (the browser fallback) Open Master clicks a hidden input.
it("Open Master through the hidden file input reports a file it cannot read", async () => {
  await mount();
  const input = document.querySelector<HTMLInputElement>('header input[type="file"]')!;
  const unreadable = new File(["x"], "broken.master");
  unreadable.arrayBuffer = async () => { throw new Error("file vanished"); };
  Object.defineProperty(input, "files", { value: [unreadable], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await shown("Could not open master: file vanished");
  expect(toastTitles()).toEqual(["Could not open master: file vanished"]);
  expect(toastTypes()).toEqual(["error"]);
}, 30_000);

// The art that failed to load is still not loaded after a Save, so its error stays.
it("a successful Save leaves the texture and mask error toasts up", async () => {
  picker();
  const { saveSlot } = await dropBrokenArt();
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  await settle();
  expect([...toastTitles()].sort()).toEqual(bothArtErrors);
  expect(removedFlags()).toEqual(["false", "false"]);
}, 30_000);

// A master switch leaves the texture and mask where they are, and so their errors.
it("a master switch keeps the texture and mask error toasts", async () => {
  await dropBrokenArt();
  openMasterFile({ ...lolevMaster(), id: "master-other", name: "Other" });
  await run("master-open");
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"), { timeout: 5_000 });
  await settle();
  expect([...toastTitles()].sort()).toEqual(bothArtErrors);
  expect(removedFlags()).toEqual(["false", "false"]);
}, 30_000);

// The user's close is final for that message: neither an edit nor the tab
// leaving and coming back shows it again. A different message is news. (The same
// text reported again changes no state, so there is nothing to test there.)
it("a render error the user closed stays closed until the message changes", async () => {
  const { props } = await mount();
  await act(async () => menu.renderError!("Preview failed: boom"));
  await shown("Preview failed: boom");
  act(() => { document.querySelector<HTMLButtonElement>("[data-close-button]")!.click(); });
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });

  await act(async () => root.render(createElement(DocumentEditor, { ...props, active: false })));
  await act(async () => root.render(createElement(DocumentEditor, { ...props, active: true })));
  await toggle("warning");
  await settle();
  expect(toastTitles()).toEqual([]);

  await act(async () => menu.renderError!("Preview failed: other"));
  await shown("Preview failed: other");
  expect(toastTitles()).toEqual(["Preview failed: other"]);
}, 30_000);

// #684: three fields hold typing until Enter or blur, and ⌘ commands stay live
// inside them, so a command must commit the draft before it reads the document.
const typeInto = (el: HTMLInputElement, text: string) => act(async () => {
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const pressSave = (from: Element) => act(async () => {
  from.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 10));
});
const selectLayer = async (id: string) => {
  await act(async () => (document.querySelector(`[data-layer-id="${id}"] [data-slot="sidebar-menu-button"]`) as HTMLElement).click());
};
const field = (selector: string) => vi.waitFor(() => {
  const el = document.querySelector(selector) as HTMLInputElement | null;
  expect(el).not.toBeNull();
  return el!;
});
// The preview is unavailable in this suite, so Edit opens the inspector fallback.
const openStyleChoice = async () => {
  await selectLayer("styleLine");
  await act(async () => document.getElementById("styleLine-content")!.click());
  return field('input#styleLine-content[role="combobox"]');
};
const openFillHex = async () => {
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Quick Fill color"]')!;
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
      trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    trigger.click();
  });
  return field('input[aria-label="Fill color"]');
};
const recordingPicker = () => {
  const written: Uint8Array[] = [];
  picker(async (bytes) => { written.push(bytes as unknown as Uint8Array); });
  return written;
};
const savedLabel = (written: Uint8Array[]) => JSON.stringify(unpackLabel(written.at(-1)!).label);

it("⌘S from a ChoiceBox saves what the field shows (#684)", async () => {
  const written = recordingPicker();
  await mount();
  const box = await openStyleChoice();
  await typeInto(box, "Hazy IPA");
  await pressSave(box);
  expect(savedLabel(written)).toContain("Hazy IPA");
});

it("⌘S with a draft on a clean tab saves it, though the command started disabled (#684)", async () => {
  const written = recordingPicker();
  const { onMeta } = await mount();
  const box = await openStyleChoice();
  await pressSave(document.body);
  await vi.waitFor(() => expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: false }));
  await typeInto(box, "Hazy IPA");
  await pressSave(box);
  expect(written).toHaveLength(2);
  expect(savedLabel(written)).toContain("Hazy IPA");
});

it("⌘S from the layer name box saves the typed name (#684)", async () => {
  const written = recordingPicker();
  await mount();
  await selectLayer("styleLine");
  const name = await field('input[id="styleLine-name"]');
  await typeInto(name, "Renamed layer");
  await pressSave(name);
  expect(savedLabel(written)).toContain("Renamed layer");
});

it("⌘S from a hex box saves a 3-digit colour that only commits on blur (#684)", async () => {
  const written = recordingPicker();
  await mount();
  await selectLayer("styleLine");
  const hex = await openFillHex();
  await typeInto(hex, "#abc");
  await pressSave(hex);
  expect(savedLabel(written).toLowerCase()).toContain("#aabbcc");
});

// The Style section skips the render the first edit causes (#715); the hex
// box's commit must still land on top of that edit.
it("⌘S from a hex box keeps an edit made after the box last rendered (#684, #715)", async () => {
  const written = recordingPicker();
  await mount();
  await typeInto(await openStyleChoice(), "Hazy IPA");
  const hex = await openFillHex();
  await typeInto(hex, "#abc");
  await pressSave(hex);
  expect(savedLabel(written)).toContain("Hazy IPA");
  expect(savedLabel(written).toLowerCase()).toContain("#aabbcc");
});

it("⌘S leaves focus in a field with nothing to commit (#684)", async () => {
  recordingPicker();
  await mount();
  const box = await openStyleChoice();
  await act(async () => box.focus());
  await pressSave(box);
  expect(document.activeElement).toBe(box);
});
