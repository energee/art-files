// @vitest-environment happy-dom
// printer-profile-ui-dom.test.tsx — PrinterProfileField import, replace and
// remove in Output settings.
import { IDBFactory } from "fake-indexeddb";
import { act, createElement, useState, type Dispatch, type SetStateAction } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RenderSettings } from "../src/components/RenderSettings";
import { fileAsset, readTarget, type FileTarget } from "../src/files";
import { notify } from "../src/notify";
import { readPrinterProfile, savePrinterProfile } from "../src/printerProfiles";
import { DEFAULT_RENDER, type RenderSettings as Settings } from "../src/settings";

vi.mock("../src/icc", () => ({
  MAX_PROFILE_BYTES: 32 * 1024 * 1024,
  createPrinterTransform: (profile: { bytes: Uint8Array }) => {
    if (profile.bytes[0] === 0) throw new Error("raw engine details");
    return {};
  },
}));
const pickProfile = vi.hoisted(() => vi.fn<() => Promise<FileTarget | null | undefined>>());
vi.mock("../src/files", () => ({ openThrough: pickProfile, readTarget: vi.fn(), fileAsset: vi.fn() }));
vi.mock("../src/notify", () => ({ notify: { error: vi.fn() } }));

let host: HTMLDivElement;
let root: Root;
let current: Settings;
let update: Dispatch<SetStateAction<Settings>>;
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  pickProfile.mockReset();
  vi.mocked(readTarget).mockReset();
  vi.mocked(fileAsset).mockReset();
  vi.mocked(notify.error).mockReset();
  pickProfile.mockResolvedValue({ path: "Press.icc" });
  vi.mocked(readTarget).mockResolvedValue({ name: "Press.icc", bytes: new Uint8Array([1, 2, 3]) });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(initial: Settings = { ...DEFAULT_RENDER, cmykPdf: true }) {
  function Harness() {
    const [value, setValue] = useState(initial);
    current = value;
    update = setValue;
    return createElement(RenderSettings, { value, onChange: setValue });
  }
  await act(async () => { root.render(createElement(Harness)); });
}
function button(text: string) {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text);
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}
async function flushStorage() {
  // Join the import's outstanding IndexedDB work, not an arbitrary timer.
  await act(async () => { await readPrinterProfile({ id: "barrier", name: "barrier" }).catch(() => {}); });
}
async function click(text: string) {
  await act(async () => { button(text).click(); });
  await flushStorage();
}

it("imports, replaces, and removes profiles without storing bytes in settings", async () => {
  await mount();
  await click("Import profile…");
  const first = current.printerProfile!;
  expect(first).toEqual({ id: expect.any(String), name: "Press.icc" });
  expect((await readPrinterProfile(first)).bytes).toEqual(new Uint8Array([1, 2, 3]));
  expect(host.textContent).toContain("Press.icc");
  vi.mocked(readTarget).mockResolvedValue({ name: "Other.ICM", bytes: new Uint8Array([2]) });
  await click("Replace profile…");
  const replacement = current.printerProfile!;
  expect(replacement.name).toBe("Other.ICM");
  await expect(readPrinterProfile(first)).rejects.toThrow("Please choose the file again");
  await click("Remove");
  expect(current.printerProfile).toBeUndefined();
  await expect(readPrinterProfile(replacement)).rejects.toThrow("Please choose the file again");
});

it("keeps the selected profile when validation fails and localizes the error", async () => {
  const printerProfile = await savePrinterProfile({ name: "Existing.icc", bytes: new Uint8Array([1]) });
  await mount({ ...DEFAULT_RENDER, cmykPdf: true, printerProfile });
  vi.mocked(readTarget).mockResolvedValue({ name: "Invalid.icc", bytes: new Uint8Array([0]) });
  await click("Replace profile…");
  expect(current.printerProfile).toEqual(printerProfile);
  expect((await readPrinterProfile(printerProfile)).bytes).toEqual(new Uint8Array([1]));
  expect(notify.error).toHaveBeenCalledWith("Unsupported printer profile. Choose a CMYK ICC v2 or v4 file.");
});

it("does not select an imported profile if IndexedDB refuses the write", async () => {
  await mount();
  vi.stubGlobal("indexedDB", undefined);
  await act(async () => { button("Import profile…").click(); });
  expect(current.printerProfile).toBeUndefined();
  expect(notify.error).toHaveBeenCalledWith("Could not save printer profile. Check available storage and try again.");
});

it("does not let a slower import overwrite a newer choice", async () => {
  await mount();
  let resolveFirst!: (profile: { name: string; bytes: Uint8Array }) => void;
  const first = new Promise<{ name: string; bytes: Uint8Array }>((resolve) => { resolveFirst = resolve; });
  vi.mocked(readTarget).mockReturnValueOnce(first);
  await act(async () => { button("Import profile…").click(); });
  vi.mocked(readTarget).mockResolvedValue({ name: "Newer.icc", bytes: new Uint8Array([2]) });
  await click("Import profile…");
  const selected = current.printerProfile;
  await act(async () => { resolveFirst({ name: "Older.icc", bytes: new Uint8Array([1]) }); });
  expect(current.printerProfile).toEqual(selected);
  expect(current.printerProfile?.name).toBe("Newer.icc");
});

it("cancels pending imports when Original or another window changes the selection", async () => {
  await mount();
  let finish!: (profile: { name: string; bytes: Uint8Array }) => void;
  vi.mocked(readTarget).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await act(async () => { button("Import profile…").click(); });
  await act(async () => { update((value) => ({ ...value, cmykPdf: false })); });
  await act(async () => { finish({ name: "Pending.icc", bytes: new Uint8Array([1]) }); });
  expect(current.printerProfile).toBeUndefined();
  expect(host.textContent).not.toContain("Import profile…");

  await act(async () => { update((value) => ({ ...value, cmykPdf: true })); });
  vi.mocked(readTarget).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await act(async () => { button("Import profile…").click(); });
  const other = await savePrinterProfile({ name: "Other window.icc", bytes: new Uint8Array([2]) });
  await act(async () => { update((value) => ({ ...value, printerProfile: other })); });
  await act(async () => { finish({ name: "Pending.icc", bytes: new Uint8Array([1]) }); });
  expect(current.printerProfile).toEqual(other);
});

it("preserves settings changed while the file picker is pending", async () => {
  await mount();
  let finish!: (profile: { name: string; bytes: Uint8Array }) => void;
  vi.mocked(readTarget).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await act(async () => { button("Import profile…").click(); });
  await act(async () => { update((value) => ({ ...value, dpi: 600 })); });
  await act(async () => { finish({ name: "Press.icc", bytes: new Uint8Array([1]) }); });
  await flushStorage();
  expect(current).toMatchObject({ dpi: 600, printerProfile: { name: "Press.icc" } });
});

it("imports with the file-input fallback when no native or browser picker exists", async () => {
  await mount();
  pickProfile.mockResolvedValue(undefined);
  await click("Import profile…");
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File([new Uint8Array([1])], "Fallback.icm");
  vi.mocked(fileAsset).mockResolvedValue({ name: file.name, bytes: new Uint8Array([1]) });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await flushStorage();
  expect(current.printerProfile?.name).toBe("Fallback.icm");
  expect((await readPrinterProfile(current.printerProfile!)).bytes).toEqual(new Uint8Array([1]));
});

it("localizes picker and read failures without changing the selection", async () => {
  await mount();
  pickProfile.mockRejectedValueOnce(new Error("raw picker error"));
  await click("Import profile…");
  vi.mocked(readTarget).mockRejectedValueOnce(new Error("raw filesystem error"));
  await click("Import profile…");
  expect(current.printerProfile).toBeUndefined();
  expect(notify.error).toHaveBeenNthCalledWith(1, "Could not read printer profile. Please choose the file again.");
  expect(notify.error).toHaveBeenNthCalledWith(2, "Could not read printer profile. Please choose the file again.");
});

it("removes a profile selection even when its stored bytes cannot be deleted", async () => {
  const printerProfile = await savePrinterProfile({ name: "Existing.icc", bytes: new Uint8Array([1]) });
  await mount({ ...DEFAULT_RENDER, cmykPdf: true, printerProfile });
  vi.stubGlobal("indexedDB", undefined);
  await act(async () => { button("Remove").click(); });
  expect(current.printerProfile).toBeUndefined();
  expect(notify.error).toHaveBeenCalledWith("Could not remove stored printer profile. Check available storage and try again.");
});

it("treats picker cancellation as no change and no error", async () => {
  await mount();
  pickProfile.mockResolvedValue(null);
  await click("Import profile…");
  expect(current.printerProfile).toBeUndefined();
  expect(notify.error).not.toHaveBeenCalled();
});

// Review #858 (PrinterProfileField.tsx:104): an oversize file said "read
// failed, choose again", which choosing again can't fix.
it.each(["picker", "file input"] as const)("names the size limit for an oversize profile from the %s", async (path) => {
  await mount();
  const big = { name: "Huge.icc", bytes: new Uint8Array(32 * 1024 * 1024 + 1) };
  if (path === "picker") {
    vi.mocked(readTarget).mockResolvedValueOnce(big);
    await click("Import profile…");
  } else {
    pickProfile.mockResolvedValue(undefined);
    await click("Import profile…");
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = { name: "Huge.icc", size: big.bytes.length } as File;
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  }
  expect(current.printerProfile).toBeUndefined();
  expect(notify.error).toHaveBeenLastCalledWith("Printer profile is too large. Choose a file up to 32 MB.");
});
