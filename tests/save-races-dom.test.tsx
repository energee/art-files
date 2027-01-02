// save-races-dom.test.tsx — App-level Save / Save Master write paths: pending
// writes, cancelled browser save targets, and what a Save Master bundles; and
// Open Master over hidden values, and the Switched toast that follows it. Export,
// save and open results are toasts, so the real <Toaster /> is mounted beside
// the editor (mount) and read from the document. The native menu's errors are
// toasts too: AppMenu is mocked, and the test calls the callback App gives it.
// The last section covers which toasts go with the tab, which survive a Save or
// a master switch, and the error paths of opening and saving (a promotion and a
// boot restore that fail are simulated by mocks: no user action reaches them).
// @vitest-environment happy-dom
import * as nativePath from "@tauri-apps/api/path";
import { IDBFactory } from "fake-indexeddb";
import { masterHistory, readRevision } from "../src/masterHistory";
import { strToU8, zipSync } from "fflate";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/defaults";
import * as files from "../src/files";
import * as fonts from "../src/fonts";
import { fileVersion } from "../src/fileVersions";
import { DEFAULT_RENDER } from "../src/settings";
import { deferred } from "./deferred";
import { fileDrag } from "./dom-drag";
import { headerMessages, mountToaster, removedFlags, settle, shown, toastTitles, unmountToaster } from "./real-timer-toaster";
import { memoryFileHandle } from "./memory-file-handle";
import type { Command } from "../src/components/CommandMenu";
import type * as AssetIo from "../src/assets/io";
import type * as MasterSwitch from "../src/useMasterSwitch";
import type * as ProjectSave from "../src/useProjectSave";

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
  assetReads: [] as Promise<unknown>[],
  heldDecode: undefined as string | null | undefined,
  masterToOpen: "",
  openingMaster: null as Promise<void> | null,
  savingProject: null as Promise<boolean> | null,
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
      // These races begin at the file picker, after preflight. Use a printable
      // QR for the brewery home page, not a metallic, product-specific link.
      for (const layer of m.layers) {
        if (layer.kind === "image" && layer.id === "logo") layer.asset = "";
        if (layer.kind === "qr") {
          layer.value = "https://lolev.beer/";
          layer.style = { fill: "#000000", layer: "white", stroke: "#FFFFFF", strokeLayer: "white", strokeWidth: 0 };
          layer.solidBackground = true;
        }
      }
      return m;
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
  loadLabelFaces: vi.fn(async () => {
    if (menu.fontError) throw new Error(menu.fontError);
    return (t: string, s: number) => t.length * s * 0.55;
  }),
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
// Menu commands intentionally return void. Retain their real tasks rather
// than mistaking a dispatched command for a completed save or open.
vi.mock("../src/useProjectSave", async (importOriginal) => {
  const projectSave = await importOriginal<typeof ProjectSave>();
  return {
    ...projectSave,
    useProjectSave(...args: Parameters<typeof projectSave.useProjectSave>) {
      const state = projectSave.useProjectSave(...args);
      return {
        ...state,
        saveProject: (...saveArgs: Parameters<typeof state.saveProject>) => {
          const saving = state.saveProject(...saveArgs);
          menu.savingProject = saving;
          return saving;
        },
      };
    },
  };
});
// Decode-race tests still stop at the visible commit instead of the full open.
vi.mock("../src/useMasterSwitch", async (importOriginal) => {
  const masterSwitch = await importOriginal<typeof MasterSwitch>();
  return {
    ...masterSwitch,
    useMasterSwitch(...args: Parameters<typeof masterSwitch.useMasterSwitch>) {
      const state = masterSwitch.useMasterSwitch(...args);
      return {
        ...state,
        openMasterPicker: () => {
          const opening = state.openMasterPicker();
          menu.openingMaster = opening;
          return opening;
        },
      };
    },
  };
});
vi.mock("../src/assets/io", async (importOriginal) => {
  const io = await importOriginal<typeof AssetIo>();
  function tracked<T>(read: (file: File) => Promise<T>) {
    return (file: File) => {
      const pending = read(file);
      menu.assetReads.push(pending);
      return pending;
    };
  }
  return {
    ...io,
    readRaster: tracked(io.readRaster),
    readCustomImage: tracked(io.readCustomImage),
    readPrintMask: tracked(io.readPrintMask),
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
vi.mock(import("../src/canvas/draw"), async (original) => ({
  ...await original(),
  drawPlate: vi.fn(),
}));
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
  alerts: [] as string[],
}));
vi.mock("@tauri-apps/api/path", { spy: true });
vi.mock("@tauri-apps/plugin-fs", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/plugin-fs")>(),
  exists: async () => true,
  readFile: async (path: string) => {
    for (let i = desktopSave.writes.length - 1; i >= 0; i--) {
      const saved = desktopSave.writes[i];
      if (saved.name === path) return saved.bytes;
    }
    return new Uint8Array();
  },
  stat: async () => {
    const mtime = desktopSave.mtime;
    return { mtime: new Date(mtime) };
  },
}));
vi.mock("@tauri-apps/plugin-dialog", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/plugin-dialog")>(),
  message: async (text: string) => { desktopSave.alerts.push(text); return desktopSave.answer; },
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
      if (await options.beforeWrite?.({ path: name }) === false) return null;
      desktopSave.writes.push({ suggested: options.name, name, bytes, target: options.target ?? null });
      // Desktop returns the version of the bytes it wrote, not an eventual
      // stat of a destination another writer may already have changed.
      const version = await fileVersion(bytes, desktopSave.mtime);
      return { name, bytes, version, target: { path: name } };
    },
  };
});
import { DocumentEditor, type FileToOpen } from "../src/App";
import { MasterUpdatesProvider } from "../src/masterUpdates";
import { KnownLabelsProvider } from "../src/masterImpact";
import { buildPsd } from "../src/psd/build";
import { buildPdfOffThread } from "../src/pdf/offThread";
import { lolevMaster } from "./fixtures/lolevMaster";
import { packLabel, packMaster, unpackLabel, unpackMaster } from "../src/model/files";
import type { ImageLayer, Master } from "../src/model/layers";
import { resolveLayers } from "../src/model/resolveLayers";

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
  desktopSave.alerts = [];
  menu.fontError = "";
  menu.promoteError = "";
  menu.restoreError = "";
  menu.holdRemember = null;
  menu.remembering = false;
  menu.restored = null;
  menu.assetReads = [];
  menu.heldDecode = undefined;
  menu.masterToOpen = "";
  menu.openingMaster = null;
  menu.savingProject = null;
});
async function mount(fileToOpen: FileToOpen | null = null, twoFilePdfExport = false) {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await mountToaster();
  const saveSlot: { current: (() => Promise<boolean>) | null } = { current: null };
  const masterSaveSlot: typeof saveSlot = { current: null };
  const onMeta = vi.fn();
  const props = {
    active: true, fileToOpen, onOpenSettled: vi.fn(), onMeta, saveSlot, masterSaveSlot,
    render: { ...DEFAULT_RENDER, twoFilePdfExport }, onRenderChange: vi.fn(), onOpenProject: vi.fn(),
    onNewTab: vi.fn(), onCloseTab: vi.fn(), onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
  };
  await act(async () => root.render(createElement(DocumentEditor, props)));
  return { saveSlot, masterSaveSlot, onMeta, props };
}
async function toggle(id: string) {
  const b = document.querySelector(`[data-layer-id="${id}"] button[aria-label$=": enabled"]`) as HTMLButtonElement;
  expect(b).not.toBeNull();
  await act(async () => b.click());
}
function picker(write: (bytes: Uint8Array) => Promise<void> = async () => {}, name = "Beer.label") {
  /** The last step of a write: once it has run, the save is about to report. */
  let committed = new Uint8Array();
  let staged = committed;
  const close = vi.fn(async () => { committed = staged; });
  const handle = {
    name, getFile: vi.fn(async () => new File([committed as unknown as BlobPart], name, { lastModified: 1 })),
    createWritable: vi.fn(async () => ({
      write: async (bytes: Uint8Array) => { await write(bytes); staged = bytes as Uint8Array<ArrayBuffer>; },
      close, abort: async () => {},
    })),
  };
  const pick = vi.fn(async () => handle);
  vi.stubGlobal("showSaveFilePicker", pick);
  return { handle, pick, close };
}

/** The write callback sees staged bytes. A subsequent label save must wait
 * for the fork to be committed and adopted by the editor. */
async function reopenSavedMaster(handle: ReturnType<typeof picker>["handle"]) {
  await shown(`Saved ${handle.name}`);
  return unpackMaster(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
}

/** Hold the actual write, after picker, version and overwrite checks. */
function heldWrite(name = "Beer.master") {
  const entered = deferred<void>();
  const gate = deferred<void>();
  const write = vi.fn(() => { entered.resolve(); return gate.promise; });
  const started = async () => {
    await entered.promise;
    expect(write).toHaveBeenCalledOnce();
  };
  return { ...picker(write, name), started, finish: gate.resolve };
}

it("keeps edits made during a write dirty and refuses close-after-save (#263)", async () => {
  const { started, finish } = heldWrite("Beer.label");
  const { saveSlot, onMeta } = await mount();
  let saving!: Promise<boolean>;
  await act(async () => { saving = saveSlot.current!(); });
  await started();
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
  await shown("Restore permission or use Save As");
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
  await shown("Could not save label: Storage is full.");
  await settle();
  expect(toastTitles()).toEqual([expect.stringContaining("Could not save label: Storage is full.")]);
}, 30_000);
// A failed Save is a problem with that Save: the next one that works ends it.
it("a save failure's toast goes when the next save succeeds", async () => {
  let attempts = 0;
  picker(async () => { if (!attempts++) throw new Error("Disk full"); });
  const { saveSlot } = await mount();
  await act(async () => { expect(await saveSlot.current!()).toBe(false); });
  await shown("Could not save label: Storage is full.");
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
  await settle();
  expect(toastTitles()).toEqual(failure);
  expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-removed")).toBe("false");
}, 30_000);
it("a cancelled Save As preserves the original target (#265)", async () => {
  const { handle, pick } = picker();
  const { saveSlot, onMeta } = await mount();
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  pick.mockRejectedValueOnce(new DOMException("Cancelled", "AbortError"));
  await run("project-save-as");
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
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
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
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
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
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1), { timeout: 5000 });
  const opened = onMeta.mock.calls.findIndex(([meta]) => !meta.dirty);
  expect(opened).toBeGreaterThanOrEqual(0);
  expect(onMeta.mock.calls[opened][0]).toMatchObject({ title: "beer", filePath: null });
  expect(onMeta.mock.invocationCallOrder[opened]).toBeLessThan(props.onOpenSettled.mock.invocationCallOrder[0]);
}, 30_000);

/** The Save Master review loads on first open (#410): wait for its row. */
async function reviewRow(id: string) {
  const row = await vi.waitFor(async () => {
    await act(async () => {});
    const row = document.querySelector(`[data-row="${id}"]`);
    if (!row) throw new Error(`no review row ${id}`);
    return row;
  }, { timeout: 5000 });
  const details = row.closest("details");
  if (details && !details.open) {
    await act(async () => details.querySelector("summary")!.click());
  }
  return row;
}

async function addPrivateText() {
  const previous = new Set([...document.querySelectorAll("[data-layer-id]")].map((row) => row.getAttribute("data-layer-id")));
  const trigger = document.querySelector('[aria-label="Add layer"]') as HTMLElement;
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
      trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    trigger.click();
  });
  const text = [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent?.trim() === "Text") as HTMLElement;
  await act(async () => text.click());
  const row = [...document.querySelectorAll("[data-layer-id]")].find((item) => !previous.has(item.getAttribute("data-layer-id")))!;
  return row.getAttribute("data-layer-id")!;
}

it("Save Master As leaves an unchecked added layer private to the label", async () => {
  const { handle } = picker(undefined, "fork.master");
  const { saveSlot } = await mount();
  const id = await addPrivateText();
  await run("master-save-as");
  const row = await reviewRow(`promote-${id}-layer`);
  expect((row.closest("label")!.querySelector("input") as HTMLInputElement).checked).toBe(false);
  await acceptDialog("Save Master As");
  const { master } = await reopenSavedMaster(handle);
  expect(master.layers.some((layer) => layer.id === id)).toBe(false);
  const saved = await savedAssets(saveSlot);
  expect(saved.label?.overrides?.[id]).toMatchObject({ kind: "text" });
  expect(saved.label?.masterId).toBe(master.id);
});

it.each(["edit", "delete"] as const)("a promoted added layer preserves a later %s during the master write", async (change) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let written: Uint8Array | undefined;
  picker(async (bytes) => { written = bytes; await held; }, "promoted.master");
  const { saveSlot } = await mount();
  const id = await addPrivateText();
  await saveMasterPromoting(`promote-${id}-layer`);
  await vi.waitFor(() => expect(written).toBeDefined());
  if (change === "edit") await toggle(id);
  else {
    const row = document.querySelector(`[data-layer-id="${id}"] [data-slot="sidebar-menu-button"]`) as HTMLElement;
    await act(async () => row.click());
    await act(async () => row.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })));
    expect(document.querySelector(`[data-layer-id="${id}"]`)).toBeNull();
  }
  await act(async () => release());
  await shown("Saved promoted.master");
  const { master } = unpackMaster(written!);
  expect(master.layers.find((layer) => layer.id === id)).toMatchObject({ kind: "text", enabled: true });
  const saved = await savedAssets(saveSlot);
  const resolved = resolveLayers(master, saved.label!.enabledVariants, saved.label!.values, saved.label!.overrides);
  expect(resolved.warnings).toEqual([]);
  expect(saved.label?.overrides?.[id]).toMatchObject({ enabled: false });
  expect(resolved.layers.some((layer) => layer.id === id)).toBe(false);
});

it("Save Master preserves a newer edit to a promoted field (#263)", async () => {
  const { started, finish } = heldWrite();
  const { onMeta } = await mount();
  await toggle("warning");
  await saveMasterPromoting("promote-warning-enabled");
  await started();
  await toggle("warning");
  await act(async () => finish());
  await shown("Saved Beer.master");
  expect(document.querySelector('[data-layer-id="warning"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: true, edited: true });
});

const warningPressed = () =>
  document.querySelector('[data-layer-id="warning"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed");
async function reorderName() {
  const button = document.querySelector('[data-layer-id="name"] [data-slot="sidebar-menu-button"]') as HTMLElement;
  await act(async () => button.click());
  await act(async () => {
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
  });
}

it("Save Master waits for confirmation even for a change to layer order alone", async () => {
  const { handle, pick } = picker(undefined, "Beer.master");
  await mount();
  await reorderName();
  await run("master-save");
  const save = await dialogAction("Save Master");
  expect(pick).not.toHaveBeenCalled();
  await act(async () => save.click());
  const { master } = await reopenSavedMaster(handle);
  expect(pick).toHaveBeenCalledOnce();
  expect(master.layers.filter((layer) => layer.id === "name" || layer.id === "logo").map((layer) => layer.id))
    .toEqual(["name", "logo"]);
});

// A queued fork waits for the first write, then requires explicit approval
// before replacing the first fork's now-existing destination.
it("a queued Save Master waits and requires approval before replacing the first fork", async () => {
  const finish: (() => void)[] = [];
  const { handle, pick } = picker(() => new Promise<void>((resolve) => { finish.push(resolve); }), "Lolev.master");
  await mount();
  await reorderName();
  await run("master-save-as");
  await vi.waitFor(() => expect(finish).toHaveLength(1));
  await run("master-save-as");
  expect(pick).toHaveBeenCalledOnce(); // the second is still waiting its turn
  await act(async () => finish[0]());
  const replace = await dialogAction("Replace master");
  expect(handle.createWritable).toHaveBeenCalledOnce();
  const firstId = unpackMaster(new Uint8Array(await (await handle.getFile()).arrayBuffer())).master.id;
  await act(async () => replace.click());
  await vi.waitFor(() => expect(finish).toHaveLength(2));
  await act(async () => finish[1]());
  await vi.waitFor(async () => {
    const reopened = unpackMaster(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
    expect(reopened.master.id).not.toBe(firstId);
    expect(reopened.master.layers.filter((layer) => ["name", "logo"].includes(layer.id)).map((layer) => layer.id))
      .toEqual(["name", "logo"]);
  });
}, 30_000);

it("Save Master As with nothing to promote goes straight to the save dialog", async () => {
  const { pick } = picker();
  await mount();
  await run("master-save-as");
  await vi.waitFor(() => expect(pick).toHaveBeenCalledOnce());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("protects a different master without local history, then saves to a new file without redirecting the original", async () => {
  vi.stubGlobal("indexedDB", undefined);
  await mount();
  await reorderName();
  const original = openMasterFile({ ...lolevMaster(), name: "Shared packaging", id: "original-brand" });
  vi.stubGlobal("showSaveFilePicker", async () => original);
  await run("master-save-as");
  const cancel = await dialogAction("Cancel");
  const warning = cancel.closest('[role="dialog"]')!.textContent;
  expect(warning).toContain("Shared packaging");
  expect(warning).toContain("original-brand");
  expect(warning).toContain("other.master");
  expect(warning).toContain("Labels linked to this file");
  await act(async () => cancel.click());
  expect(original.createWritable).not.toHaveBeenCalled();
  expect(menu.actions.find((c) => c.id === "master-save")!.disabled).toBe(false);
  let saved: Master | undefined;
  picker(async (bytes) => { saved = unpackMaster(bytes).master; }, "Private.master");
  await run("master-save-as");
  await vi.waitFor(() => expect(saved?.name).toBe("Private"));
  expect(saved!.layers.filter((layer) => ["name", "logo"].includes(layer.id)).map((l) => l.id)).toEqual(["name", "logo"]);
  expect(original.createWritable).not.toHaveBeenCalled();
});

it("requires explicit replacement even when forking over the source file, and archives the old ID", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  await mount();
  const source = { ...lolevMaster(), name: "Original brand", id: "original-brand" };
  const sourceFile = openMasterFile(source);
  await run("master-open");
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain(source.name));
  let saved: Master | undefined;
  const { handle: file } = picker(async (bytes) => { saved = unpackMaster(bytes).master; }, sourceFile.name);
  file.getFile.mockImplementation(sourceFile.getFile);
  await run("master-save-as");
  const confirm = await dialogAction("Replace master");
  expect(file.createWritable).not.toHaveBeenCalled();
  const warning = confirm.closest('[role="dialog"]')!.textContent;
  await act(async () => confirm.click());
  await shown("Saved other.master");
  expect(saved!.id).not.toBe(source.id);
  expect(warning).toContain(saved!.id);
  const [revision] = await masterHistory(source.id);
  expect((await readRevision(revision)).master).toMatchObject({ id: source.id, name: source.name });
});

it("releases a pending close without saving when the tab leaves the replacement prompt", async () => {
  const { props, masterSaveSlot } = await mount();
  await reorderName();
  const existing = openMasterFile({ ...lolevMaster(), id: "other-brand" });
  vi.stubGlobal("showSaveFilePicker", async () => existing);
  let result!: Promise<boolean>;
  await act(async () => { result = masterSaveSlot.current!(); });
  await dialogAction("Replace master");
  await act(async () => root.render(createElement(DocumentEditor, { ...props, active: false })));
  await expect(result).resolves.toBe(false);
  expect(existing.createWritable).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("refuses to replace newer bytes even under the ID that was just approved", async () => {
  await mount();
  const { handle } = picker(undefined, "Brand.master");
  const existing = { ...lolevMaster(), id: "brand" };
  const file = (name: string) => new File([packMaster({ ...existing, name }, {}) as unknown as BlobPart], handle.name, { lastModified: 1 });
  const original = file("Original");
  handle.getFile.mockResolvedValueOnce(original).mockResolvedValueOnce(original).mockResolvedValueOnce(original)
    .mockResolvedValue(file("Newer edit"));
  await run("master-save-as");
  await acceptDialog("Replace master");
  await shown("Could not save master: The destination changed during review. Choose the file again.");
  expect(handle.createWritable).not.toHaveBeenCalled();
});

it("does not overwrite an unrecognized file or treat it as a new master", async () => {
  await mount();
  const { handle } = picker(undefined, "Brand.master");
  handle.getFile.mockResolvedValue(new File(["not a master"], handle.name));
  await run("master-save-as");
  await shown("Could not save master: Cannot identify the master in this file. Choose a new file instead.");
  expect(handle.createWritable).not.toHaveBeenCalled();
});

/** Opens the Save Master review, ticks the `ids` promotion rows, and saves. */
async function saveMasterPromoting(...ids: string[]) {
  await act(async () => menu.actions.find((c) => c.id === "master-save")!.run());
  for (const id of ids) {
    const row = await reviewRow(id);
    await act(async () => (row.closest("label")!.querySelector("input") as HTMLInputElement).click());
  }
  const save = await dialogAction("Save Master");
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  await act(async () => save.click());
}

// The shared toast lifetime is gated with fake time in toaster-dom.test.tsx.
it("Save Master toasts Saved Lolev.master with the number of changes", async () => {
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
}, 30_000);

it("Save Master with no changes toasts Saved with no count", async () => {
  picker(async () => {}, "Lolev.master");
  await mount();
  await run("master-save-as");
  await shown("Saved Lolev.master");
  expect(toastTitles()).toEqual(["Saved Lolev.master"]);
  expect(document.querySelector("[data-sonner-toast] [data-description]")).toBeNull();
}, 30_000);

it("Save Master names the file by its base name when the desktop returns a path", async () => {
  desktopSave.path = "/Users/ted/masters/Lolev.master";
  await mount();
  await run("master-save-as");
  await shown("Saved Lolev.master");
  expect(toastTitles()).toEqual(["Saved Lolev.master"]);
}, 30_000);

it("rebases dependent promotions together when a master edit lands during the write", async () => {
  await mount();
  const master = lolevMaster();
  // Keep one independent neighbour so the name can move while the
  // dependent pair is being written.
  master.variants = [];
  master.layers = master.layers
    .filter(l => ["volume", "name", "styleLine"].includes(l.id))
    .map(l => l.id === "styleLine" ? { ...l, y: { below: "name", gap: 4 } } : l);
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
  handle.createWritable.mockResolvedValue({ write, close: async () => {}, abort: async () => {} });
  await saveMasterPromoting("promote-name-enabled", "promote-styleLine-enabled");
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  const order = () => [...document.querySelectorAll<HTMLElement>("[data-layer-id]")].map(row => row.dataset.layerId);
  const original = order();
  await reorderName();
  const reordered = order();
  expect(reordered).not.toEqual(original);
  await act(async () => { finish(); });
  await shown("Saved other.master");
  expect(order()).toEqual(reordered);
  expect(document.querySelector('[data-layer-id="name"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(document.querySelector('[data-layer-id="styleLine"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed")).toBe("false");
});

it("Save Master keeps a promotion when the master is edited during the write", async () => {
  const { started, finish } = heldWrite();
  await mount();
  await toggle("warning");
  await saveMasterPromoting("promote-warning-enabled");
  await started();
  const order = () => [...document.querySelectorAll("[data-layer-id]")].map((e) => e.getAttribute("data-layer-id")).join();
  const before = order();
  await reorderName();
  expect(order()).not.toBe(before); // the master edit landed during the write
  await act(async () => finish());
  await shown("Saved Beer.master");
  // The promoted "off" is still what the document draws…
  expect(warningPressed()).toBe("false");
  // …and the next review has no warning row to revert it with.
  await act(async () => menu.actions.find((c) => c.id === "master-save")!.run());
  expect(document.querySelector('[data-row*="warning"]')).toBeNull();
});

/** Drops `file` on the preview: the left half takes it as the texture, the
 *  right half as the mask. */
async function dropArt(file: File, clientX = 10) {
  const before = menu.assetReads.length;
  const e = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], items: [{ kind: "file", type: file.type }], files: [file] } });
  Object.defineProperty(e, "clientX", { value: clientX });
  await act(async () => { document.body.dispatchEvent(e); });
  const read = menu.assetReads[before];
  expect(read).toBeDefined();
  if (file.name !== menu.heldDecode) {
    await act(async () => { await Promise.allSettled([read]); });
  }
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
  menu.heldDecode = slow;
  class FakeBitmap { width = 10; height = 10; close() {} }
  vi.stubGlobal("ImageBitmap", FakeBitmap);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  vi.stubGlobal("createImageBitmap", async (f: Blob) => {
    if (((f as File).name ?? null) === slow) { await gate; if (fail) throw new Error("Invalid image"); }
    return new FakeBitmap();
  });
  return () => act(async () => {
    expect(menu.assetReads.length).toBeGreaterThan(0);
    release();
    await Promise.allSettled(menu.assetReads);
  });
}
const ownAsset = (name: string) => ({ name, bytes: new Uint8Array([1, 2, 3, 4]) });
async function openLabel(props: Awaited<ReturnType<typeof mount>>["props"], assets: Parameters<typeof packLabel>[1]) {
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {} }, assets);
  await act(async () => root.render(createElement(DocumentEditor, {
    ...props, fileToOpen: { seq: 1, file: new File([label as unknown as BlobPart], "beer.label") },
  })));
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1), { timeout: 15000 });
}
async function savedAssets(saveSlot: { current: (() => Promise<boolean>) | null }) {
  let written: Uint8Array | undefined;
  picker(async (bytes) => { written = bytes as unknown as Uint8Array; });
  await act(async () => { await saveSlot.current!(); });
  return unpackLabel(written!);
}

it("cannot write only the faster half of an artwork and mask import", async () => {
  const release = gateDecoding("large.png");
  const { saveSlot, masterSaveSlot } = await mount();
  await dropArt(textureFile("large.png"));
  await dropArt(textureFile("foil.png"), 10_000);
  expect(document.body.textContent).toContain("Wait before saving or exporting");
  const { pick } = picker();
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "e", metaKey: true, bubbles: true }));
    await saveSlot.current?.();
    await masterSaveSlot.current?.();
  });
  expect(pick).not.toHaveBeenCalled();
  await release();
  const { assets } = await savedAssets(saveSlot);
  expect(assets.texture?.name).toBe("large.png");
  expect(assets.mask?.name).toBe("foil.png");
});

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
  });
  await vi.waitFor(() => expect(document.querySelector('[data-layer-id="name"]')?.textContent).toContain("Beer name"));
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

it("blocks proof approval and save until both plates from the opened master are ready", async () => {
  const release = gateDecoding("slow-mask.png");
  const { saveSlot } = await mount();
  openMasterFile(otherMaster("two-plates"), { texture: ownAsset("art.png"), mask: ownAsset("slow-mask.png") });
  await run("master-open");
  await textureShown("art.png");
  const approval = () => menu.actions.find(c => c.id === "artwork-approval")!;
  expect(approval().disabled).toBe(true);
  expect(saveSlot.current).toBeNull();

  await release();
  expect(approval().disabled).toBe(false);
  const { assets } = await savedAssets(saveSlot);
  expect(assets.texture?.name).toBe("art.png");
  expect(assets.mask?.name).toBe("slow-mask.png");
});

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

it.each(["label", "master"] as const)("a previous master's delayed image never enters the next %s", async (destination) => {
  const release = gateDecoding(null);
  const { props, saveSlot } = await mount();
  const imageId = "shared-image";
  const master: Master = {
    ...otherMaster("master-old"),
    layers: lolevMaster().layers.map((layer) => layer.id === "logo" ? { ...layer, asset: imageId } : layer),
  };
  openMasterFile(master, { customImages: { [imageId]: ownAsset("previous-logo.png") } });
  await run("master-open");
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("master-old"));

  if (destination === "label") {
    const bytes = packLabel({
      formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { logo: imageId },
    }, {});
    await act(async () => root.render(createElement(DocumentEditor, {
      ...props, fileToOpen: { seq: 1, file: new File([bytes as unknown as BlobPart], "next.label") },
    })));
    await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
  } else {
    openMasterFile({ ...master, id: "master-next", name: "Next" });
    await run("master-open");
    await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Next"));
  }

  await release();
  const saved = await savedAssets(saveSlot);
  expect(saved.label?.masterId).toBe(destination === "label" ? "lolev" : "master-next");
  expect(saved.assets.customImages?.[imageId]).toBeUndefined();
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
  });
  await vi.waitFor(() => expect(menu.assetReads.length).toBeGreaterThan(0));
  const v1 = zipSync({ "config.json": strToU8(JSON.stringify({ version: 1, ...defaultConfig() })) });
  const file = new File([v1 as unknown as BlobPart], "old.label");
  let read!: () => void;
  const held = new Promise<void>((r) => { read = r; });
  file.arrayBuffer = async () => { await held; return v1.buffer as ArrayBuffer; };
  await act(async () => root.render(createElement(DocumentEditor, { ...props, fileToOpen: { seq: 1, file } })));
  await release();
  await act(async () => read());
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1), { timeout: 15000 });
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
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1), { timeout: 15000 });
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
    expect(document.body.textContent).toContain(`Saved renamed-art.${extension}. Storage is full.`);
    // Toggling a plate reruns asset assembly; its success must not wipe the
    // export's error, which it did not set (#511).
    const assembled = vi.mocked(fonts.loadLabelFaces);
    const before = assembled.mock.calls.length;
    await toggle("mask");
    await vi.waitFor(() => expect(assembled.mock.calls.length).toBeGreaterThan(before));
    await act(async () => { await assembled.mock.results.at(-1)!.value; });
    await settle();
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
  menu.masterToOpen = m.name;
  let bytes = packMaster(m, assets);
  let staged = bytes;
  const handle = {
    name: "other.master",
    getFile: async () => new File([bytes as unknown as BlobPart], "other.master", { lastModified: 1 }),
    createWritable: vi.fn(async () => ({
      write: async (next: Uint8Array) => { staged = next; }, close: async () => { bytes = staged; }, abort: async () => {},
    })),
  };
  vi.stubGlobal("showOpenFilePicker", async () => [handle]);
  return handle;
}
async function run(id: string) {
  const expectedMaster = id === "master-open" ? menu.masterToOpen : "";
  if (expectedMaster) menu.masterToOpen = "";
  if (id === "project-save-as") menu.savingProject = null;
  await act(async () => { await menu.actions.find((c) => c.id === id)!.run(); });
  if (id === "project-save-as") {
    expect(menu.savingProject).not.toBeNull();
    await act(async () => { await menu.savingProject; });
  }
  if (id === "master-open" && menu.heldDecode === undefined) {
    await act(async () => { await menu.openingMaster; });
  }
  if (expectedMaster) await vi.waitFor(async () => {
    await act(async () => {});
    const applied = document.querySelector("#master-picker")?.textContent?.includes(expectedMaster);
    const review = [...document.querySelectorAll('[role="dialog"] button')]
      .some((button) => button.textContent?.trim() === "Switch master");
    expect(applied || review).toBe(true);
  }, { timeout: 5000 });
}
const reviewRows = () => document.querySelectorAll("[data-row]").length;

function dialogAction(text: string) {
  return vi.waitFor(async () => {
    await act(async () => {});
    const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find((el) => el.textContent?.trim() === text);
    if (!button) throw new Error(`Missing dialog action: ${text}. Dialog: ${document.querySelector('[role="dialog"]')?.textContent ?? "none"}. Messages: ${toastTitles().join(" | ")}`);
    return button;
  }, { timeout: 5000 });
}
async function acceptDialog(text: string) {
  const button = await dialogAction(text);
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
}
const confirmSwitch = () => acceptDialog("Switch master");

it("a sibling save is optional, preserves this tab's label edits, and can be undone", async () => {
  const { props } = await mount();
  const sibling = { ...props, saveSlot: { current: null }, onMeta: vi.fn(), tabStripHost: vi.fn() };
  const view = (second: boolean) => act(async () => root.render(
    <MasterUpdatesProvider>
      <KnownLabelsProvider>
        <section id="first"><DocumentEditor {...props} active={!second} /></section>
        <section id="second"><DocumentEditor {...sibling} active={second} /></section>
      </KnownLabelsProvider>
    </MasterUpdatesProvider>,
  ));
  const enabled = (id: string) => document.querySelector<HTMLButtonElement>(
    `#second [data-layer-id="${id}"] button[aria-label$=": enabled"]`)!;
  await view(true);
  await act(async () => enabled("qr").click());
  expect(enabled("qr").getAttribute("aria-pressed")).toBe("false");
  await view(false);
  picker(async () => {}, "Lolev.master");
  await toggle("warning");
  await saveMasterPromoting("promote-warning-enabled");
  await shown("Saved Lolev.master");
  expect(document.querySelector("#first")?.textContent).not.toContain("Review update");
  await view(true);
  const review = () => [...document.querySelectorAll<HTMLButtonElement>("#second button")]
    .find((el) => el.textContent === "Review update");
  expect(enabled("warning").getAttribute("aria-pressed")).toBe("true");
  // Conflict resolution should not also undo the unrelated QR edit.
  const layer = document.querySelector<HTMLElement>('#second [data-layer-id="name"] [data-slot="sidebar-menu-button"]')!;
  await act(async () => layer.click());
  await act(async () => layer.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true })));
  await act(async () => review()!.click());
  expect((await dialogAction("Apply update")).disabled).toBe(true);
  await acceptDialog("Cancel");
  await pressUndo();
  expect(enabled("qr").getAttribute("aria-pressed")).toBe("false");
  await act(async () => review()!.click());
  await acceptDialog("Cancel");
  expect(enabled("warning").getAttribute("aria-pressed")).toBe("true");
  await act(async () => review()!.click());
  await acceptDialog("Apply update");
  expect(enabled("warning").getAttribute("aria-pressed")).toBe("false");
  expect(enabled("qr").getAttribute("aria-pressed")).toBe("false");
  expect(review()).toBeUndefined();
  await pressUndo();
  expect(enabled("warning").getAttribute("aria-pressed")).toBe("true");
  expect(enabled("qr").getAttribute("aria-pressed")).toBe("false");
  expect(review()).toBeDefined();
  await run("redo");
  expect(enabled("warning").getAttribute("aria-pressed")).toBe("false");
  expect(review()).toBeUndefined();
}, 30_000);

it("cancelling a switch leaves the field, the bound file and the last-used template alone", async () => {
  const { saveSlot } = await openHidingMaster(false);
  const cancel = await dialogAction("Cancel");
  expect(cancel.closest('[role="dialog"]')?.textContent).toMatch(/Fields set aside.*volume/i);
  expect(document.querySelector('[data-layer-id="volume"]')).not.toBeNull();
  await act(async () => cancel.click());
  expect(localStorage.getItem("labellab.lastMaster")).not.toBe("master-other");
  const saved = await savedAssets(saveSlot);
  expect(saved.label).toMatchObject({ masterId: "lolev", values: { volume: "16 FL OZ" } });
});

it("Undo and Redo restore master art and the original file binding, including a shared image id", async () => {
  stubDecoding([]);
  const { saveSlot } = await mount();
  const load = async (id: string, byte: number) => {
    const asset = (name: string) => ({ name: id + name, bytes: new Uint8Array([byte, 2, 3, 4]) });
    const master = otherMaster(id);
    const handle = openMasterFile({ ...master, layers: master.layers.map((layer) =>
      layer.id === "logo" ? { ...layer, asset: "same" } : layer) }, {
      texture: asset("-page.png"), mask: asset("-mask.png"), customImages: { same: asset("-logo.png") },
    });
    await run("master-open");
    return handle;
  };
  const first = await load("first", 1);
  await textureShown("first-page.png");
  const second = await load("second", 7);
  const apply = await dialogAction("Switch master");
  expect(apply.closest('[role="dialog"]')?.textContent).toContain("first-logo.png");
  await confirmSwitch();
  await textureShown("second-page.png");
  await pressUndo();
  await textureShown("first-page.png");
  const restored = await savedAssets(saveSlot);
  expect(restored.assets.texture?.name).toBe("first-page.png");
  expect(restored.assets.mask?.name).toBe("first-mask.png");
  expect(restored.assets.customImages?.same.bytes[0]).toBe(1);
  await run("redo");
  let bytes!: Uint8Array;
  const { close } = picker(async (written) => { bytes = written; });
  await run("project-save-as");
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  const redone = unpackLabel(bytes);
  expect(redone.assets.mask?.name).toBe("second-mask.png");
  expect(redone.assets.customImages?.same.bytes[0]).toBe(7);
  await pressUndo();
  await toggle("warning");
  await saveMasterPromoting("promote-warning-enabled");
  await shown("Saved other.master");
  const reopened = unpackMaster(new Uint8Array(await (await first.getFile()).arrayBuffer()));
  expect(reopened.master.layers.find(layer => layer.id === "warning")?.enabled).toBe(false);
  expect(reopened.assets.customImages?.same.bytes[0]).toBe(1);
  expect(second.createWritable).not.toHaveBeenCalled();
}, 30_000);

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
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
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
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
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
  const { pick, close, started, finish } = heldWrite();
  await mount();
  await toggle("warning");
  await saveMasterPromoting("promote-warning-enabled");
  await started();
  const other = openMasterFile({ ...lolevMaster(), id: "master-other", name: "Other" });
  await run("master-open");
  await act(async () => finish());
  // The write's last step has run; the commit after it takes a moment more.
  await vi.waitFor(() => expect(close).toHaveBeenCalled(), { timeout: 5_000 });
  await settle();
  // The finished write must not pull the doc back to the saved master…
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"));
  expect(document.body.textContent).not.toContain("Could not");
  // …nor announce a save of the master the document left.
  expect(toastTitles()).toEqual([]);
  // …nor move Other's baseline: its review lists only this label's override.
  await run("master-save");
  expect(reviewRows()).toBe(1);
  // …nor steal Other's save target: saving it writes to the file it came from.
  const row = await reviewRow("promote-warning-enabled");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("other.master");
  await act(async () => row.closest("label")!.querySelector("input")!.click());
  const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save Master")!;
  await act(async () => save.click());
  await shown("Saved other.master");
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
  await saveMasterPromoting("promote-warning-enabled");
  await vi.waitFor(() => expect(menu.remembering).toBe(true), { timeout: 5_000 });
  openMasterFile({ ...lolevMaster(), id: "master-other", name: "Other" });
  await run("master-open");
  await act(async () => release());
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"));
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
  const { props } = await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
  const base = lolevMaster();
  openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") },
    { texture: { name: "art.png", bytes: new Uint8Array([137, 80, 78, 71]) } });
  await run("master-open");
  await confirmSwitch();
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
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"));
  await pressUndo();
  expect(document.querySelector("#master-picker")?.textContent).toContain("Lolev");
  expect(qrPressed()).toBe("false");
}, 30_000);

it("a Save Master landing just after an edit is its own undo step (#702)", async () => {
  const { started, finish } = heldWrite();
  await mount();
  await toggle("warning");
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + 10_000);
  await saveMasterPromoting("promote-warning-enabled");
  await started();
  await toggle("qr");
  await act(async () => finish());
  await shown("Saved Beer.master");
  await pressUndo();
  expect(qrPressed()).toBe("false");
}, 30_000);

/** A label filling `volume`, and a master without that layer to open over it. */
async function openHidingMaster(apply = true) {
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { volume: "16 FL OZ" } }, {});
  const { onMeta, saveSlot, props } = await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
  const base = lolevMaster();
  const handle = openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") });
  await run("master-open");
  if (apply) await confirmSwitch();
  return { ...handle, onMeta, saveSlot };
}

// A second switch replaces the first one's toast rather than stacking beside it.
it("two quick master switches leave one Switched toast", async () => {
  const label = packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { volume: "16 FL OZ", abv: "5%" },
  }, {});
  const { props } = await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
  const base = lolevMaster();
  openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") });
  await run("master-open");
  await confirmSwitch();
  await shown("Switched to “Other”");
  openMasterFile({ ...base, id: "master-third", name: "Third", layers: base.layers.filter((l) => l.id !== "abv") });
  await run("master-open");
  await confirmSwitch();
  await shown("Switched to “Third”");
  await settle();
  expect(toastTitles()).toEqual(["Switched to “Third”"]);
}, 30_000);

it("Open Master over hidden values offers Undo, which restores them", async () => {
  const { onMeta, saveSlot } = await openHidingMaster();
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"));
  expect(localStorage.getItem("labellab.lastMaster")).toBe("master-other");
  expect(document.querySelector('[data-layer-id="volume"]')).toBeNull();
  // The toast names the master, what was set aside, and carries the Undo.
  await shown("Switched to “Other”");
  const toast = document.querySelector("[data-sonner-toast]")!;
  expect(toast.getAttribute("data-type")).toBe("info");
  expect(toast.querySelector("[data-description]")!.textContent).toContain("volume");
  expect(toast.textContent).not.toContain("Note:");
  const undo = [...toast.querySelectorAll("button")].find((b) => b.textContent === "Undo")!;
  await act(async () => undo.click());
  expect(document.querySelector("#master-picker")?.textContent).toContain("Lolev");
  expect(document.querySelector('[data-layer-id="volume"]')).not.toBeNull();
  expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: true, masterUnsaved: false });
  expect((await savedAssets(saveSlot)).label).toMatchObject({ masterId: "lolev", values: { volume: "16 FL OZ" } });
}, 30_000);

// The undo is the switch's own: once the document has moved on, its Undo could
// only do nothing, so the toast goes with the edit rather than offer it.
it("the Switched toast is dismissed once the label is edited", async () => {
  await openHidingMaster();
  await shown("Switched to “Other”");
  await toggle("warning");
  await vi.waitFor(() => expect(toastTitles()).toEqual([]), { timeout: 5_000 });
  // The edit stands; nothing undid the switch.
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"));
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
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"));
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
  await shown("Could not open other.master: ");
  expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-type")).toBe("error");
  expect(document.querySelector("#master-picker")?.textContent).toContain("Lolev");
}, 30_000);

it("Open Master leaves a collapsed sidebar collapsed", async () => {
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { volume: "16 FL OZ" } }, {});
  const { props } = await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
  const sidebar = () => document.querySelector('[data-slot="sidebar"]')!.getAttribute("data-state");
  act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true, cancelable: true })); });
  expect(sidebar()).toBe("collapsed");
  const base = lolevMaster();
  openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") });
  await run("master-open");
  await confirmSwitch();
  expect(sidebar()).toBe("collapsed");
});

it("Open Master over hidden values binds Save Master to the opened file", async () => {
  const other = await openHidingMaster();
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"));
  await toggle("warning");
  await run("master-save");
  const row = await reviewRow("promote-warning-enabled");
  await act(async () => row.closest("label")!.querySelector("input")!.click());
  const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save Master")!;
  await act(async () => save.click());
  await shown("Saved other.master");
  expect(other.createWritable).toHaveBeenCalledOnce();
});

// #682: a bound file changed since this tab last saw it (another tab's Save
// Master, a cloud sync) stops for the alert instead of being overwritten.
async function savedLabelThenChangedOnDisk() {
  desktopSave.path = "/Users/ted/labels/Beer.label";
  const { saveSlot } = await mount();
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  expect(desktopSave.targets).toEqual([null]);
  expect(desktopSave.writes).toHaveLength(1);
  desktopSave.mtime = 2;
  await toggle("warning");
  return saveSlot;
}
async function savedMasterThenChangedOnDisk() {
  desktopSave.path = "/Users/ted/masters/Lolev.master";
  await mount();
  await reorderName();
  await saveMasterPromoting();
  await shown("Saved Lolev.master");
  expect(desktopSave.targets).toEqual([null]);
  expect(desktopSave.writes).toHaveLength(1);
  desktopSave.mtime = 2;
  await reorderName();
}

it("a label changed on disk stays unwritten when the alert is cancelled (#682)", async () => {
  const saveSlot = await savedLabelThenChangedOnDisk();
  let saved: boolean | undefined;
  await act(async () => { saved = await saveSlot.current!(); });
  expect(saved).toBe(false);
  expect(desktopSave.alerts).toHaveLength(1);
  expect(desktopSave.targets).toHaveLength(1);
  expect(desktopSave.writes).toHaveLength(1);
});

it("a label changed on disk is rewritten only on Overwrite, then saves quietly (#682)", async () => {
  const saveSlot = await savedLabelThenChangedOnDisk();
  desktopSave.answer = "Overwrite";
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  expect(desktopSave.targets).toEqual([null, { path: "/Users/ted/labels/Beer.label" }]);
  expect(desktopSave.writes).toHaveLength(2);
  expect(unpackLabel(desktopSave.writes[1].bytes).label?.overrides?.warning).toMatchObject({ enabled: false });
  desktopSave.answer = "Cancel"; // the new mtime is the baseline now: no alert
  await toggle("warning");
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  expect(desktopSave.targets).toHaveLength(3);
  expect(desktopSave.writes).toHaveLength(3);
  expect(desktopSave.alerts).toHaveLength(1);
});

it("Save As from the alert takes a label through the dialog (#682)", async () => {
  const saveSlot = await savedLabelThenChangedOnDisk();
  desktopSave.answer = "Save As…";
  await act(async () => { expect(await saveSlot.current!()).toBe(true); });
  expect(desktopSave.targets).toEqual([null, null]);
  expect(desktopSave.alerts).toHaveLength(1);
  expect(desktopSave.writes).toHaveLength(2);
  expect(unpackLabel(desktopSave.writes[1].bytes).label?.overrides?.warning).toMatchObject({ enabled: false });
});

it("an unchanged label saves with no alert (#682)", async () => {
  desktopSave.path = "/Users/ted/labels/Beer.label";
  const { saveSlot } = await mount();
  await act(async () => { await saveSlot.current!(); });
  await toggle("warning");
  await act(async () => { expect(await saveSlot.current!()).toBe(true); }); // answer stays Cancel
  expect(desktopSave.targets).toHaveLength(2);
  expect(desktopSave.writes).toHaveLength(2);
  expect(desktopSave.alerts).toEqual([]);
});

it("a master changed on disk stays unwritten when the alert is cancelled (#682)", async () => {
  await savedMasterThenChangedOnDisk();
  await saveMasterPromoting();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(desktopSave.alerts).toHaveLength(1);
  });
  expect(desktopSave.targets).toHaveLength(1);
  expect(desktopSave.writes).toHaveLength(1);
});

it("a master changed on disk is rewritten on Overwrite (#682)", async () => {
  await savedMasterThenChangedOnDisk();
  desktopSave.answer = "Overwrite";
  await saveMasterPromoting();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(desktopSave.writes).toHaveLength(2);
  });
  expect(desktopSave.targets).toEqual([null, { path: "/Users/ted/masters/Lolev.master" }]);
  expect(desktopSave.alerts).toHaveLength(1);
  expect(unpackMaster(desktopSave.writes[1].bytes).master.id).toBe(unpackMaster(desktopSave.writes[0].bytes).master.id);
});

it("Save As from the changed-file alert still protects the original master path (#682)", async () => {
  await savedMasterThenChangedOnDisk();
  const original = unpackMaster(desktopSave.writes[0].bytes).master;
  desktopSave.answer = "Save As…";
  await saveMasterPromoting();
  const confirm = await dialogAction("Replace master");
  expect(confirm.closest('[role="dialog"]')!.textContent).toContain(desktopSave.path);
  expect(desktopSave.alerts).toHaveLength(1);
  expect(desktopSave.targets).toEqual([null, null]);
  expect(desktopSave.writes).toHaveLength(1);
  await act(async () => confirm.click());
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(desktopSave.writes).toHaveLength(2);
  });
  const replacement = unpackMaster(desktopSave.writes[1].bytes).master;
  expect(replacement.id).not.toBe(original.id);
  expect(replacement.layers.map((layer) => layer.id)).not.toEqual(original.layers.map((layer) => layer.id));
});

// The master's art only fills slots the label left empty, so art the label
// already has wins over the opened master's texture.
it("Open Master keeps art the label already has", async () => {
  stubDecoding([]);
  const label = packLabel({ formatVersion: 3, masterId: "lolev", enabledVariants: [], values: { volume: "16 FL OZ" } }, {});
  const { props, saveSlot } = await mount({ seq: 1, file: new File([label as unknown as BlobPart], "beer.label") });
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
  const art = textureFile("mine.png");
  await dropArt(art);
  await textureShown(art.name);

  const base = lolevMaster();
  openMasterFile({ ...base, id: "master-other", name: "Other", layers: base.layers.filter((l) => l.id !== "volume") },
    templateArt("master-art.png"));
  await run("master-open");
  await confirmSwitch();
  await vi.waitFor(() => expect(document.querySelector("#master-picker")?.textContent).toContain("Other"));

  // Preview decodes also use createImageBitmap. Check the artwork Save actually keeps (#767).
  const saved = await savedAssets(saveSlot);
  expect(saved.label?.masterId).toBe("master-other");
  expect(saved.assets.texture).toMatchObject({ name: art.name, bytes: new Uint8Array(await art.arrayBuffer()) });
});

it("a promotion whose layer is deleted during the write doesn't cost the others", async () => {
  const { started, finish } = heldWrite();
  await mount();
  await toggle("warning");
  await toggle("storeCold");
  await saveMasterPromoting("promote-warning-enabled", "promote-storeCold-enabled");
  await started();
  const warning = document.querySelector('[data-layer-id="warning"] [data-slot="sidebar-menu-button"]') as HTMLElement;
  await act(async () => warning.click());
  await act(async () => { warning.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
  expect(document.querySelector('[data-layer-id="warning"]')).toBeNull();
  await act(async () => finish());
  await shown("Saved Beer.master");
  expect(document.body.textContent).not.toContain("Unknown layer");
  // Store cold's promotion still stands in the document, so the next review
  // can't offer to revert it — only the deletion the user really made.
  expect(document.querySelector('[data-layer-id="storeCold"] button[aria-label$=": enabled"]')?.getAttribute("aria-pressed")).toBe("false");
  await act(async () => menu.actions.find((c) => c.id === "master-save")!.run());
  expect(document.querySelector('[data-row*="storeCold"]')).toBeNull();
});

async function checkFile(key: string) {
  const row = await reviewRow(key);
  await act(async () => row.closest("label")!.querySelector("input")!.click());
}

it("only a successful overwrite archives the displaced master, never the label's private artwork", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  stubDecoding([]);
  await mount();
  const original = lolevMaster();
  original.id = "record-this-file";
  original.name = "Recorded version";
  original.layers = original.layers.map((layer) => layer.id === "logo" ? { ...layer, asset: "" } : layer);
  const file = openMasterFile(original);
  const before = new Uint8Array(await (await file.getFile()).arrayBuffer());
  await run("master-open");
  await vi.waitFor(() => expect(document.body.textContent).toContain(original.name));
  await dropArt(textureFile("label-only.png"));
  await toggle("warning");
  file.createWritable.mockRejectedValueOnce(new Error("Write denied"));
  await saveMasterPromoting("promote-warning-enabled");
  await shown("Could not save master: Write denied");
  expect(await masterHistory(original.id)).toEqual([]);
  await saveMasterPromoting("promote-warning-enabled");
  await shown("Saved other.master");
  const [entry] = await masterHistory(original.id);
  const restored = await readRevision(entry);
  expect(restored.master.layers.find((layer) => layer.id === "warning")?.enabled).toBe(true);
  expect(restored.assets.texture).toBeUndefined();
  expect(restored.bytes).toEqual(before);
  const current = unpackMaster(new Uint8Array(await (await file.getFile()).arrayBuffer()));
  expect(current.master.layers.find(layer => layer.id === "warning")?.enabled).toBe(false);
});

it("Promote all label changes shares the chosen properties, not the label's background or mask", async () => {
  stubDecoding([]);
  const { saveSlot } = await mount();
  await dropArt(textureFile("private.png"));
  await dropArt(textureFile("private-mask.png"), 10_000);
  await toggle("warning");
  await toggle("storeCold");
  const { handle } = picker(undefined, "Shared.master");
  await saveMasterPromoting("all");
  const saved = await reopenSavedMaster(handle);
  expect(saved.master.layers.find((layer) => layer.id === "warning")?.enabled).toBe(false);
  expect(saved.assets.texture).toBeUndefined();
  expect(saved.assets.mask).toBeUndefined();
  const local = await savedAssets(saveSlot);
  expect(local.assets.texture?.name).toBe("private.png");
  expect(local.assets.mask?.name).toBe("private-mask.png");
});

it("Save Master As retains the saved background and shares only the approved new mask", async () => {
  stubDecoding([]);
  const { saveSlot } = await mount();
  const original = templateArt("template.png");
  openMasterFile(otherMaster("old"), original);
  await run("master-open");
  await textureShown("template.png");
  await dropArt(textureFile("private.png"));
  await dropArt(textureFile("shared-mask.png"), 10_000);
  const { handle, pick } = picker(undefined, "Fork.master");
  await run("master-save-as");
  await reviewRow("page:texture");
  expect(pick).not.toHaveBeenCalled();
  await checkFile("page:mask");
  await acceptDialog("Save Master As");
  const fork = await reopenSavedMaster(handle);
  expect(fork.master.id).not.toBe("old");
  expect(fork.assets.texture).toEqual(original.texture);
  expect(fork.assets.mask?.bytes).toEqual(new TextEncoder().encode("shared-mask.png"));
  expect((await savedAssets(saveSlot)).assets.texture?.name).toBe("private.png");
});
it("clearing an inherited background requires its own confirmation before removing it from a master", async () => {
  stubDecoding([]);
  await mount();
  openMasterFile(otherMaster("source"), templateArt("keep.png"));
  await run("master-open");
  await textureShown("keep.png");
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Remove Texture"]')!.click());
  const { handle } = picker(undefined, "Copy.master");
  await run("master-save-as");
  const removal = await reviewRow("page:texture");
  expect(removal.closest("label")!.textContent).toContain("Remove keep.png");
  expect(removal.closest("label")!.querySelector("input")!.checked).toBe(false);
  await checkFile("page:texture");
  await acceptDialog("Save Master As");
  expect((await reopenSavedMaster(handle)).assets.texture).toBeUndefined();
});
/** A .label handle whose `logo` value is `logo`, with `assets` embedded. */
function logoLabel(logo: string, assets: Parameters<typeof packLabel>[1] = {}, enabledVariants: string[] = []) {
  const bytes = packLabel({ formatVersion: 3, masterId: lolevMaster().id, enabledVariants, values: { logo } }, assets);
  return { seq: 1, handle: memoryFileHandle("a.label", { bytes }) as unknown as FileSystemFileHandle };
}
/** Opens the review via `cmd`, ticks the logo image promotion, saves, and
 *  resolves with the bytes written. */
async function promoteLogo(cmd: string, written: () => Uint8Array | undefined, image: string) {
  const action = cmd === "master-save-as" ? "Save Master As" : "Save Master";
  await run(cmd);
  await checkFile("promote-logo-asset-value");
  expect((await dialogAction(action)).disabled).toBe(true);
  await checkFile(`custom:${image}`);
  await acceptDialog(action);
  return vi.waitFor(() => {
    expect(written(), document.querySelector('[role="dialog"] [role="alert"]')?.textContent ?? undefined).toBeDefined();
    return written()!;
  });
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
  picker(async (b) => { written = b; }, "Artwork.master");
  const { props } = await mount(logoLabel("img1", { customImages: { img1: { name: "script.svg", bytes: svg } } }, variants));
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1));
  const { master, assets } = unpackMaster(await promoteLogo(cmd, () => written, "img1"));
  expect(target(master)).toMatchObject({ asset: "img1" });
  expect(assets.customImages?.img1?.name).toBe("script.svg");
  expect(assets.customImages?.img1?.bytes).toEqual(svg);
});

it.each([
  { cmd: "master-save", variants: [] as string[] },
  { cmd: "master-save", variants: ["collab"] },
  { cmd: "master-save-as", variants: [] as string[] },
])("blocks a new missing image promotion before a write ($cmd, $variants)", async ({ cmd, variants }) => {
  const { pick, handle } = picker();
  await mount(logoLabel("ghost", {}, variants));
  await run(cmd);
  await checkFile("promote-logo-asset-value");
  const save = await dialogAction(cmd === "master-save-as" ? "Save Master As" : "Save Master");
  expect(save.disabled).toBe(true);
  expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("Image ghost used by");
  await act(async () => save.click());
  expect(pick).not.toHaveBeenCalled();
  expect(handle.createWritable).not.toHaveBeenCalled();
});

it("keeps a close-requested master save open when a selected image has no bytes", async () => {
  const { pick, handle } = picker();
  const { masterSaveSlot } = await mount(logoLabel("ghost"));
  let saved!: Promise<boolean>;
  await act(async () => { saved = masterSaveSlot.current!(); });
  await checkFile("promote-logo-asset-value");
  expect((await dialogAction("Save Master")).disabled).toBe(true);
  expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("Image ghost used by");
  expect(pick).not.toHaveBeenCalled();
  expect(handle.createWritable).not.toHaveBeenCalled();
  await acceptDialog("Cancel");
  expect(await saved).toBe(false);
});

async function openLegacyMissingImageMaster() {
  await mount();
  const legacy = lolevMaster();
  legacy.layers = legacy.layers.map((layer) => layer.id === "logo" ? { ...layer, asset: "ghost" } : layer);
  openMasterFile(legacy);
  await run("master-open");
}

// An unchanged missing image in an older master remains a warning for an
// unrelated save, not permission to introduce another broken reference.
it("an unchanged legacy image with no file to save warns in its own toast", async () => {
  await openLegacyMissingImageMaster();
  let written: Uint8Array | undefined;
  picker(async (b) => { written = b; }, "Lolev.master");
  await run("master-save-as");
  await vi.waitFor(() => expect(written).toBeDefined());
  expect(unpackMaster(written!).master.layers.find((layer) => layer.id === "logo")).toMatchObject({ asset: "ghost" });
  await shown("1 image in Lolev.master has no file to save");
  const toasts = [...document.querySelectorAll("[data-sonner-toast]")];
  const warning = toasts.find((li) => li.getAttribute("data-type") === "warning")!;
  expect(warning.querySelector("[data-title]")!.textContent).toBe("1 image in Lolev.master has no file to save");
  expect(warning.querySelector("[data-description]")!.textContent).toBe("It will be blank when you reopen this master.");
  const saved = toasts.find((li) => li.getAttribute("data-type") === "success")!;
  expect(saved.querySelector("[data-title]")!.textContent).toBe("Saved Lolev.master");
  expect(saved.textContent).not.toContain("no file");
}, 30_000);

it("rejects a stale master save when the label changes while its picker is open", async () => {
  await mount();
  let choose!: (file: FileSystemFileHandle) => void;
  const promise = new Promise<FileSystemFileHandle>((resolve) => { choose = resolve; });
  const pick = vi.fn(() => promise);
  const createWritable = vi.fn(async () => ({ write: vi.fn(), close: vi.fn() }));
  vi.stubGlobal("showSaveFilePicker", pick);
  await run("master-save-as");
  expect(pick).toHaveBeenCalledOnce();
  await toggle("warning");
  await act(async () => choose({ name: "stale.master", createWritable } as unknown as FileSystemFileHandle));
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent)
    .toContain("The label or master changed. Review it again."));
  expect(createWritable).not.toHaveBeenCalled();
});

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
  await openLegacyMissingImageMaster();
  picker(async () => {}, "Lolev.master");
  await run("master-save-as");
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
  await shown("Could not save master: Storage is full.");
  expect(toastTitles()).toEqual([expect.stringContaining("Could not save master: Storage is full.")]);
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
  await vi.waitFor(() => expect(props.onOpenSettled).toHaveBeenCalledWith(1), { timeout: 15000 });
  expect(getFile).toHaveBeenCalledTimes(3);
  await settle();
  expect(toastTitles()).toEqual([]);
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
  const { close } = picker(async bytes => { written.push(bytes); });
  const pressSave = async (from: Element) => {
    const next = written.length + 1;
    await act(async () => {
      from.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(next));
  };
  return { written, pressSave };
};

it("⌘S from a ChoiceBox saves what the field shows (#684)", async () => {
  const { written, pressSave } = recordingPicker();
  await mount();
  const box = await openStyleChoice();
  await typeInto(box, "Hazy IPA");
  await pressSave(box);
  expect(unpackLabel(written.at(-1)!).label?.values.styleLine)
    .toEqual([expect.objectContaining({ text: "Hazy IPA" })]);
});

it("⌘S with a draft on a clean tab saves it, though the command started disabled (#684)", async () => {
  const { written, pressSave } = recordingPicker();
  const { onMeta } = await mount();
  const box = await openStyleChoice();
  await pressSave(document.body);
  await vi.waitFor(() => expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: false }));
  await typeInto(box, "Hazy IPA");
  await pressSave(box);
  expect(written).toHaveLength(2);
  expect(unpackLabel(written.at(-1)!).label?.values.styleLine)
    .toEqual([expect.objectContaining({ text: "Hazy IPA" })]);
});

it("⌘S from the layer name box saves the typed name (#684)", async () => {
  const { written, pressSave } = recordingPicker();
  await mount();
  await selectLayer("styleLine");
  const name = await field('input[id="styleLine-name"]');
  await typeInto(name, "Renamed layer");
  await pressSave(name);
  expect(unpackLabel(written.at(-1)!).label?.overrides?.styleLine)
    .toMatchObject({ name: "Renamed layer" });
});

it("⌘S from a hex box saves a 3-digit colour that only commits on blur (#684)", async () => {
  const { written, pressSave } = recordingPicker();
  await mount();
  await selectLayer("styleLine");
  const hex = await openFillHex();
  await typeInto(hex, "#abc");
  await pressSave(hex);
  expect(unpackLabel(written.at(-1)!).label?.overrides?.styleLine)
    .toMatchObject({ style: { fill: expect.stringMatching(/^#aabbcc$/i) } });
});

// The Style section skips the render the first edit causes (#715); the hex
// box's commit must still land on top of that edit.
it("⌘S from a hex box keeps an edit made after the box last rendered (#684, #715)", async () => {
  const { written, pressSave } = recordingPicker();
  await mount();
  await typeInto(await openStyleChoice(), "Hazy IPA");
  const hex = await openFillHex();
  await typeInto(hex, "#abc");
  await pressSave(hex);
  expect(unpackLabel(written.at(-1)!).label?.values.styleLine)
    .toEqual([expect.objectContaining({ text: "Hazy IPA" })]);
  expect(unpackLabel(written.at(-1)!).label?.overrides?.styleLine)
    .toMatchObject({ style: { fill: expect.stringMatching(/^#aabbcc$/i) } });
});

it("⌘S leaves focus in a field with nothing to commit (#684)", async () => {
  const { pressSave } = recordingPicker();
  await mount();
  const box = await openStyleChoice();
  await act(async () => box.focus());
  await pressSave(box);
  expect(document.activeElement).toBe(box);
});
