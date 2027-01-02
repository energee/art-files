// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BatchExportDialog } from "../src/components/BatchExportDialog";
import type { BatchDocument } from "../src/batchExport";
import type { BatchFolder } from "../src/batchFolder";
import { exportsRunning } from "../src/exportsRunning";

const io = vi.hoisted(() => ({ choose: vi.fn(), read: vi.fn(), saved: [] as Uint8Array[] }));
vi.mock("../src/batchFolder", () => ({ chooseBatchFolder: io.choose, readBatchFolder: io.read }));
vi.mock("../src/files", () => ({ saveThrough: async (bytes: Uint8Array) => {
  io.saved.push(bytes);
  return { name: "batch.zip" };
} }));
vi.mock("../src/notify", () => ({ notify: { success: vi.fn() } }));
vi.mock("../src/reveal", () => ({ revealAction: () => undefined }));
let root: Root;
let host: HTMLDivElement;
const close = vi.fn();
function document(id: number, title: string, error?: string): BatchDocument {
  return { id, title, unsaved: false, createJob: vi.fn(() => {
    if (error) throw new Error(error);
    return { name: title, inspect: async () => [], release: vi.fn(), async *build() {
      yield { suffix: ".pdf" as const, bytes: new TextEncoder().encode(title) };
    } };
  }) };
}
function button(name: string) {
  const result = [...globalThis.document.querySelectorAll("button")].find(entry => entry.textContent === name);
  if (!result) throw new Error(`Missing button ${name}`);
  return result;
}
async function click(name: string) { await act(async () => button(name).click()); }
async function show(documents: BatchDocument[]) {
  await act(async () => root.render(createElement(BatchExportDialog, { documents, pair: false, onClose: close })));
}
beforeEach(() => {
  io.saved = [];
  io.choose.mockReset().mockResolvedValue(undefined);
  io.read.mockReset();
  close.mockClear();
  host = globalThis.document.createElement("div");
  globalThis.document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("lets folder-input users select saved files, review mixed errors and save successful PDFs without capturing open tabs", async () => {
  const open = document(1, "Open unsaved beer");
  const good = document(-1, "first/beer.label");
  const ignored = document(-2, "second/beer.label");
  const invalid = document(-3, "missing.label", "Master missing");
  const folder: BatchFolder = { name: "Chosen", documents: [good, ignored, invalid], issues: [] };
  io.read.mockResolvedValue(folder);
  await show([open]);
  await click("Choose label folder…");
  const input = globalThis.document.querySelector<HTMLInputElement>('[aria-label="Batch folder files"]')!;
  const file = new File(["test"], "beer.label");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(io.read.mock.calls[0][0]).toEqual([file]);
  const omitted = [...globalThis.document.querySelectorAll("label")].find(entry => entry.textContent?.includes("second/beer.label"))!;
  await act(async () => omitted.querySelector("input")!.click());
  await click("Check selected labels");
  expect(globalThis.document.body.textContent).toContain("Master missing");
  await click("Build batch ZIP");
  await click("Save ZIP…");
  expect(Object.keys(unzipSync(io.saved[0]))).toEqual(["first_beer.label/first_beer.label.pdf"]);
  expect(open.createJob).not.toHaveBeenCalled();
  expect(ignored.createJob).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("cancels an in-flight native inventory and keeps the previous open-tab selection", async () => {
  io.choose.mockResolvedValue("/Chosen");
  io.read.mockImplementation((_folder: string, signal: AbortSignal) => new Promise<BatchFolder>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
  }));
  const open = document(1, "Still open");
  await show([open]);
  await click("Choose label folder…");
  expect(globalThis.document.body.textContent).toContain("Reading selected folder…");
  expect(exportsRunning()).toBe(1);
  await click("Cancel");
  expect(globalThis.document.body.textContent).toContain("Still open");
  expect(globalThis.document.body.textContent).not.toContain("Use open tabs");
  expect(exportsRunning()).toBe(0);
  await click("Check selected labels");
  expect(open.createJob).toHaveBeenCalledOnce();
});
