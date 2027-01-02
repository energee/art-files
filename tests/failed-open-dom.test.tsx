// failed-open-dom.test.tsx — a .label open that fails mid-way (an embedded
// asset won't decode) must leave the tab exactly as it was: still showing the
// previous file, still bound to the previous file's Save target, so ⌘S can
// never write the failed file's content over the file the tab came from (#81).
// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import { packLabel, unpackLabel } from "../src/model/files";
import { setLanguage } from "../src/i18n";
import { mountToaster, toastTitles, unmountToaster } from "./real-timer-toaster";
import { memoryFileHandle } from "./memory-file-handle";
import { strToU8, zipSync } from "fflate";

// Written against the Lolev layers and its "lolev" id (barcode, QR, Collab),
// so the shipped master is swapped for the Lolev fixture here.
vi.mock("../src/model/starterLayers", async () => ({ starterMaster: (await import("./fixtures/lolevMaster")).lolevMaster }));
vi.mock("../src/masterCache", () => ({
  cacheMaster: async () => {},
  cachedMaster: async () => null,
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../src/components/PreviewCompare", () => ({ PreviewCompare: () => null }));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));

const { DocumentEditor } = await import("../src/App");

beforeEach(() => {
  localStorage.clear();
  // Every raster decode fails, so b.label's embedded texture throws mid-open.
  vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("decode failed")));
});
afterEach(async () => { vi.unstubAllGlobals(); await setLanguage("system"); localStorage.clear(); });

const labelBytes = (name: string, assets = {}) => packLabel({
  formatVersion: 3, masterId: "lolev", enabledVariants: [],
  values: { name: [{ text: name, fill: "#F3CD80", layer: "metallic" }] },
}, assets);

/** A FileSystemFileHandle stand-in recording every write. */
function fakeHandle(fileName: string, bytes: Uint8Array) {
  const writes: Uint8Array[] = [];
  const handle = memoryFileHandle(fileName, { bytes, write: (bytes) => writes.push(bytes) }) as unknown as FileSystemFileHandle;
  return { handle, writes };
}

it.each([
  { assets: { texture: { name: "bad.png", bytes: new Uint8Array([1, 2, 3]) } } },
  { overrides: { name: { lines: "oops" } } },
  { values: { name: ["oops"] } },
  { overrides: { name: { kind: "qr" } } },
  { overrides: { name: null } },
  // Overrides the resolver tolerates but the UI can't draw (#267 follow-up):
  // an unknown kind, a whole layer with no id, a required field nulled out.
  { overrides: { stamp: { kind: "shape", id: "stamp", name: "Stamp" } } },
  { overrides: { stamp: { kind: "text", name: "Stamp" } } },
  { overrides: { name: { style: null } } },
])("a failed open keeps the tab and Save target: %j", (bad) => failedOpen(bad), 30_000);

it.each(["missing footer", "damaged metadata"] as const)("a corrupt archive preserves the previous document and save target: %s", async (damage) => {
  const bytes = labelBytes("Beta");
  if (damage === "damaged metadata") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const payload = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    bytes[payload] ^= 1;
  }
  await failedOpen(damage === "missing footer" ? bytes.subarray(0, bytes.length - 22) : bytes, (text) => {
    expect(text).toContain("Archive is damaged or incomplete");
    expect(text).toContain("restore a backup");
  });
}, 30_000);

it.each([
  ["image", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), /image.*Browse.*image layer/],
  ["master archive", zipSync({ "master.json": strToU8("{}") }), /master document.*Open Master/],
  ["unrelated ZIP", zipSync({ "print.pdf": strToU8("%PDF-1.7\n") }), /ZIP has no label document.*\.label/],
] as const)("a rejected %s keeps unsaved edits and the original Save target", async (_kind, bytes, advice) => {
  await failedOpen(bytes, (text) => {
    expect(text).toMatch(advice);
    expect(text).not.toContain("damaged");
  });
}, 30_000);

// The override check rewrites the layer check's "Invalid master file:" prefix,
// in whatever language it was translated into, so the error blames the label.
it("names a label override the UI can't draw as an invalid override, in the UI language", async () => {
  await setLanguage("es");
  await failedOpen({ overrides: { name: { style: null } } }, (text) => {
    expect(text).toContain("No se pudo abrir b.label: anulación no válida: ");
    expect(text).not.toContain("Archivo de plantilla no válido");
  });
}, 30_000);

/** Open a.label, then the bad b.label; the failed open must leave a.label's
 *  content and Save target in place. `check` sees the error toast's text. */
async function failedOpen(bad: object | Uint8Array, check?: (text: string) => void) {
  const a = fakeHandle("a.label", labelBytes("Alpha"));
  const b = fakeHandle("b.label", bad instanceof Uint8Array ? bad : packLabel({
    formatVersion: 3, masterId: "lolev", enabledVariants: [], values: {}, ...bad,
  } as Parameters<typeof packLabel>[0], ("assets" in bad ? bad.assets : undefined) ?? {}));
  const onMeta = vi.fn();
  const onOpenSettled = vi.fn();
  const saveSlot: { current: (() => Promise<boolean>) | null } = { current: null };
  const props: ComponentProps<typeof DocumentEditor> = {
    active: true, fileToOpen: { seq: 1, handle: a.handle }, onOpenSettled, onMeta,
    saveSlot, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
    onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
    onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
  };
  const lastTitle = () => onMeta.mock.calls.at(-1)?.[0]?.title;
  const settle = (seq: number) => vi.waitFor(async () => {
    await act(async () => {});
    expect(onOpenSettled).toHaveBeenCalledWith(seq);
  }, { timeout: 4000 });

  await mountToaster();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(DocumentEditor, props)); });
    await settle(1);
    expect(lastTitle()).toBe("a");
    if (bad instanceof Uint8Array) {
      const row = container.querySelector<HTMLButtonElement>('[data-layer-id="name"] [data-slot="sidebar-menu-button"]')!;
      await act(async () => { row.click(); });
      await act(async () => { document.getElementById("name-content")!.click(); });
      const field = document.querySelector<HTMLElement>('[contenteditable="true"]')!;
      await act(async () => {
        field.innerHTML = "<div>Unsaved Alpha</div>";
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: true, edited: true });
    }

    // A failed open must not replace either the current content or its binding.
    await act(async () => {
      root.render(createElement(DocumentEditor, { ...props, fileToOpen: { seq: 2, handle: b.handle } }));
    });
    await settle(2);
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(toastTitles()).toHaveLength(1);
    }, { timeout: 15000 });
    expect(document.querySelector("[data-sonner-toast]")!.getAttribute("data-type")).toBe("error");
    if (check) check(toastTitles()[0]!);
    else expect(toastTitles()[0]).toContain("Could not open b.label");

    // The tab still shows a.label, and ⌘S writes a.label's own content back.
    expect(lastTitle()).toBe("a");
    if (bad instanceof Uint8Array) expect(onMeta.mock.lastCall?.[0]).toMatchObject({ dirty: true, edited: true });
    const picked = fakeHandle("picked.label", new Uint8Array());
    vi.stubGlobal("showSaveFilePicker", async () => picked.handle);
    await act(async () => { await saveSlot.current!(); });
    expect(picked.writes).toHaveLength(0);
    expect(b.writes).toHaveLength(0);
    expect(a.writes).toHaveLength(1);
    expect(unpackLabel(a.writes[0]).label?.values.name?.[0]).toMatchObject({ text: bad instanceof Uint8Array ? "Unsaved Alpha" : "Alpha" });
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    await unmountToaster();
  }
}
