// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { PDFDocument } from "pdf-lib";
import { afterEach, expect, it, vi } from "vitest";
import { bytesPart } from "@/filePickers";
import { useExport } from "@/useExport";
import { mountToaster, shown, unmountToaster } from "./real-timer-toaster";
import { assets } from "./fixtures";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("@/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadFonts: async () => assets.fonts,
}));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(["write", "close"] as const)("an interrupted export %s preserves the old PDF, reports failure and permits a complete retry", async (step) => {
  const original = await PDFDocument.create();
  original.setTitle("Previously approved export");
  original.addPage([72, 72]);
  const previous = await original.save();
  let committed = previous;
  let interrupt = true;
  let locked = false;
  const abort = vi.fn(async () => { locked = false; });
  const handle = {
    name: "Recovered.pdf",
    getFile: async () => new File([bytesPart(committed)], "Recovered.pdf", { lastModified: 1 }),
    createWritable: async () => {
      if (locked) throw new DOMException("Another export holds the file", "NoModificationAllowedError");
      locked = true;
      let staged = previous;
      return {
        write: async (bytes: Uint8Array) => {
          staged = bytes;
          if (interrupt && step === "write") throw new DOMException("Export interrupted", "AbortError");
        },
        close: async () => {
          if (interrupt && step === "close") throw new DOMException("Export interrupted", "AbortError");
          committed = staged;
          locked = false;
        },
        abort,
      };
    },
  } as unknown as FileSystemFileHandle;
  vi.stubGlobal("showSaveFilePicker", async () => handle);
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click");
  let api!: { buildFull: () => Promise<void> };
  function Probe() {
    api = useExport({
      drawLayers: [], family: "poppins", liveImages: {}, planAssets: () => ({}), pageArt: () => ({}),
      title: "Recovered export", exportBase: "Recovered", exportAgain: vi.fn(),
    });
    return null;
  }
  await mountToaster();
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => { root.render(createElement(Probe)); });
    await act(async () => { await api.buildFull(); });
    await shown("Couldn't save Recovered.pdf");
    expect(document.querySelector("[data-sonner-toast] [data-description]")?.textContent).toContain("Export interrupted");
    expect(committed).toBe(previous);
    expect((await PDFDocument.load(committed)).getTitle()).toBe("Previously approved export");
    expect(abort).toHaveBeenCalledOnce();
    expect(locked).toBe(false);
    expect(download).not.toHaveBeenCalled();

    interrupt = false;
    await act(async () => { await api.buildFull(); });
    await shown("Saved Recovered.pdf");
    expect((await PDFDocument.load(committed)).getTitle()).toContain("Recovered export");
  } finally {
    await act(async () => { root.unmount(); });
    await unmountToaster();
  }
});
