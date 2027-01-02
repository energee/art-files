// missing-master-dom.test.tsx — a .label whose master can't be found asks
// what to open it on instead of failing: "Use current" opens the label on the
// tab's master (values kept), Cancel leaves the tab as it was and does not
// re-ask on the quiet retries. A failed or unavailable Locate explains
// why in a toast. A located v1 master is refused, naming the release that
// updates it, and an oversized file is refused before it is read.
// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import { packLabel } from "../src/model/files";
import { mountToaster, settle, toastTitles, unmountToaster } from "./real-timer-toaster";

vi.mock("../src/masterCache", () => ({
  cacheMaster: async () => {},
  cachedMaster: async () => null,
  dropCachedMaster: async () => {},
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

afterEach(() => { localStorage.clear(); document.body.innerHTML = ""; });

const orphan = () => {
  const bytes = packLabel({
    formatVersion: 3, masterId: "master-gone", masterHint: "/elsewhere/gone.master", enabledVariants: [],
    values: { name: [{ text: "Orphan", fill: "#F3CD80", layer: "metallic" }] },
  }, {});
  return { name: "o.label", getFile: async () => new File([bytes as unknown as BlobPart], "o.label") } as unknown as FileSystemFileHandle;
};

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text));

async function openOrphan(pick: string) {
  const onMeta = vi.fn();
  const onOpenSettled = vi.fn();
  const props: ComponentProps<typeof DocumentEditor> = {
    active: true, fileToOpen: { seq: 1, handle: orphan() }, onOpenSettled, onMeta,
    saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
    onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
    onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
  };
  await mountToaster();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(DocumentEditor, props)); });
    for (let i = 0; i < 400 && !button(pick); i++) await tick();
    expect(document.body.textContent).toContain("This label was made with a different master");
    expect(document.querySelector('[data-slot="dialog-content"][data-bar]')).not.toBeNull(); // a locking bar
    await act(async () => { button(pick)!.click(); });
    for (let i = 0; i < 400 && !onOpenSettled.mock.calls.length; i++) await tick();
    expect(onOpenSettled).toHaveBeenCalledWith(1);
    await settle(); // the open has settled; a toast lands a tick after its message is sent
    const title = onMeta.mock.calls.at(-1)?.[0]?.title;
    const reasked = !!button(pick);
    const toasts = toastTitles();
    let name: string | undefined;
    if (pick === "Use “") {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-layer-id="name"] [data-slot="sidebar-menu-button"]')!.click();
      });
      await act(async () => {
        const field = document.getElementById("name-content")!;
        if (field instanceof HTMLButtonElement) field.click();
      });
      const field = document.getElementById("name-content")!;
      name = field instanceof HTMLInputElement ? field.value : field.textContent ?? undefined;
    }
    return { title, name, reasked, toasts };
  } finally {
    await act(async () => { root.unmount(); });
    await unmountToaster();
  }
}

it("Use current opens the label on this tab's master", async () => {
  const r = await openOrphan("Use “");
  expect(r.title).toBe("o");
  expect(r.name).toBe("Orphan");
  expect(r.reasked).toBe(false);
  expect(r.toasts).toEqual([]);
}, 30_000);

it("Cancel leaves the tab alone and does not ask again", async () => {
  const r = await openOrphan("Cancel");
  expect(r.title).toBe("Untitled");
  expect(r.reasked).toBe(false);
  expect(r.toasts).toEqual([]);
}, 30_000);

it("Locate shows why it failed instead of quietly asking again", async () => {
  const broken = { getFile: async () => { throw new Error("disk went away"); } };
  (window as unknown as { showOpenFilePicker: () => Promise<unknown[]> }).showOpenFilePicker = async () => [broken];
  try {
    const r = await openOrphan("Locate");
    expect(r.title).toBe("Untitled");
    expect(r.reasked).toBe(false);
    expect(r.toasts).toEqual(["Could not open master: disk went away"]);
  } finally {
    delete (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  }
}, 30_000);

// A file far bigger than any .master is refused by its size before it is read.
it("Locate refuses an oversized file unread, naming it", async () => {
  const file = new File([], "movie.mov");
  Object.defineProperty(file, "size", { value: 300 * 1024 * 1024 });
  const read = vi.fn(() => { throw new Error("the oversized file was read"); });
  file.arrayBuffer = read;
  vi.stubGlobal("showOpenFilePicker", async () => [{ name: "movie.mov", getFile: async () => file }]);
  try {
    const r = await openOrphan("Locate");
    expect(r.title).toBe("Untitled");
    expect(r.toasts).toEqual(['Could not open master: Archive is too large: "movie.mov" exceeds the 128 MiB file or 256 MiB total limit.']);
    expect(read).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
}, 30_000);

// No FS-Access picker and no desktop dialog: Locate cannot ask for a file, and
// says so (the File menu's Open Master still has its file input).
it("Locate without a file picker says so instead of quietly asking again", async () => {
  const r = await openOrphan("Locate");
  expect(r.title).toBe("Untitled");
  expect(r.reasked).toBe(false);
  expect(r.toasts).toEqual(["Could not open master: this browser has no file picker. Use File → Open Master… first."]);
}, 30_000);

// The located master is parsed like any Open Master: a v1 file is refused,
// and the toast says which Captiva release can still update it.
it("a located v1 master is refused with the release that updates it", async () => {
  const old = { formatVersion: 1, id: "master-gone", name: "Old" };
  const located = { getFile: async () => new File([JSON.stringify(old)], "located.master") };
  (window as unknown as { showOpenFilePicker: () => Promise<unknown[]> }).showOpenFilePicker = async () => [located];
  try {
    const r = await openOrphan("Locate");
    expect(r.title).toBe("Untitled");
    expect(r.toasts).toEqual(["Could not open located.master: This master is from Label Lab 0.1.36 or earlier. Open it in Label Lab 0.1.116 and save it to update it."]);
  } finally {
    delete (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  }
}, 30_000);
