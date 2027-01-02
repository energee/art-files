// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BatchExportDialog } from "../src/components/BatchExportDialog";
import type { BatchDocument, BatchExportJob } from "../src/batchExport";
import { exportsRunning } from "../src/exportsRunning";

const io = vi.hoisted(() => ({ saved: [] as { bytes: Uint8Array; options: { target?: unknown } }[], cancel: false }));
vi.mock("../src/files", () => ({ saveThrough: async (bytes: Uint8Array, options: { target?: unknown }) => {
  io.saved.push({ bytes, options });
  return io.cancel ? null : { bytes, name: "picked.zip" };
} }));
vi.mock("../src/notify", () => ({ notify: { success: vi.fn() } }));
vi.mock("../src/reveal", () => ({ revealAction: () => undefined }));
let root: Root;
let host: HTMLDivElement;
const close = vi.fn();
const bytes = (text: string) => new TextEncoder().encode(text);
function document(id: number, title: string, warnings: string[] = [], build?: BatchExportJob["build"]): BatchDocument {
  return {
    id, title, unsaved: true,
    createJob: () => ({
      name: title, inspect: async () => warnings, release: vi.fn(),
      build: build ?? (async function* () { yield { suffix: ".pdf", bytes: bytes(title) }; }),
    }),
  };
}
function button(name: string) {
  const found = [...globalThis.document.querySelectorAll("button")].find(entry => entry.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}
async function click(name: string) { await act(async () => button(name).click()); }
async function show(documents: BatchDocument[]) {
  await act(async () => root.render(createElement(BatchExportDialog, { documents, pair: false, onClose: close })));
}
beforeEach(() => {
  io.saved = [];
  io.cancel = false;
  close.mockClear();
  host = globalThis.document.createElement("div");
  globalThis.document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("requires explicit warning consent, reports invalid labels and saves one ZIP without a remembered target", async () => {
  const invalid = document(2, "Invalid");
  invalid.createJob = () => { throw new Error("Invalid barcode"); };
  await show([document(1, "Unsaved beer", ["Missing artwork"]), invalid]);
  act(() => button("Check selected labels").focus());
  await click("Check selected labels");
  expect(globalThis.document.activeElement).toBe(globalThis.document.querySelector('[data-slot="dialog-title"]'));
  expect(globalThis.document.body.textContent).toContain("Invalid barcode");
  expect(button("Build batch ZIP").disabled).toBe(true);
  expect(io.saved).toEqual([]);
  const consent = globalThis.document.querySelector<HTMLElement>('[role="checkbox"]')!;
  await act(async () => consent.closest("label")!.querySelector("input")!.click());
  expect(button("Build batch ZIP").disabled).toBe(false);
  act(() => button("Build batch ZIP").focus());
  await click("Build batch ZIP");
  expect(globalThis.document.activeElement).toBe(globalThis.document.querySelector('[data-slot="dialog-title"]'));
  expect(globalThis.document.body.textContent).toContain("Unsaved beer/Unsaved beer.pdf");
  expect(globalThis.document.body.textContent).not.toContain("Invalid/Invalid.pdf");
  expect(exportsRunning()).toBe(0);
  io.cancel = true;
  await click("Save ZIP…");
  expect(globalThis.document.body.textContent).not.toContain("Saved picked.zip");
  io.cancel = false;
  await click("Save ZIP…");
  expect(globalThis.document.body.textContent).toContain("Saved picked.zip");
  expect(io.saved.map(save => save.options.target)).toEqual([undefined, undefined]);
  expect(Object.keys(unzipSync(io.saved[1].bytes))).toEqual(["Unsaved beer/Unsaved beer.pdf"]);
});

it("exports only selected open tabs and returns to selection without keeping old warning consent", async () => {
  const excluded = document(2, "Excluded");
  const excludedBuild = vi.fn(excluded.createJob);
  excluded.createJob = excludedBuild;
  await show([document(1, "Included", ["Check the proof"]), excluded]);
  const checkboxes = globalThis.document.querySelectorAll<HTMLElement>('fieldset [role="checkbox"]');
  await act(async () => checkboxes[1].closest("label")!.querySelector("input")!.click());
  await click("Check selected labels");
  await act(async () => globalThis.document.querySelector<HTMLElement>('[role="checkbox"]')!.closest("label")!.querySelector("input")!.click());
  expect(button("Build batch ZIP").disabled).toBe(false);
  await click("Change selection");
  await click("Check selected labels");
  expect(button("Build batch ZIP").disabled).toBe(true);
  expect(excludedBuild).not.toHaveBeenCalled();
});

it("filters unapproved labels without warning consent overriding the gate", async () => {
  const approved = document(1, "Approved");
  const factory = approved.createJob;
  approved.createJob = options => ({ ...factory(options), approved: async () => true });
  const unapproved = document(2, "Unapproved", ["This output is not approved"]);
  const never = vi.fn(unapproved.createJob);
  unapproved.createJob = options => ({ ...never(options), approved: async () => false });
  await show([approved, unapproved]);
  await act(async () => globalThis.document.querySelector('label')!.querySelector("input")!.click());
  await click("Check selected labels");
  expect(globalThis.document.body.textContent).toContain("Skipped: current artwork");
  expect(globalThis.document.body.textContent).not.toContain("I reviewed the warnings");
  await click("Build batch ZIP");
  expect(globalThis.document.body.textContent).toContain("Completed: 1. Skipped: 1. Failed: 0.");
  await click("Save ZIP…");
  expect(Object.keys(unzipSync(io.saved[0].bytes))).toEqual(["Approved/Approved.pdf"]);
});

it("refuses to save approved-only bytes when the reviewed approval becomes stale", async () => {
  let current = true;
  const approved = document(1, "Approved");
  const factory = approved.createJob;
  approved.createJob = options => ({ ...factory(options), approved: async () => current });
  await show([approved]);
  await act(async () => globalThis.document.querySelector('label')!.querySelector("input")!.click());
  await click("Check selected labels");
  await click("Build batch ZIP");
  current = false;
  await click("Save ZIP…");
  expect(globalThis.document.querySelector('[role="alert"]')!.textContent).toContain("Batch review is stale");
  expect(io.saved).toEqual([]);
});

it("rechecks and retries failures without rebuilding successful labels", async () => {
  const success = vi.fn(async function* () { yield { suffix: ".pdf" as const, bytes: bytes("SUCCESS") }; });
  let attempts = 0;
  const flaky = document(2, "flaky", [], async function* () {
    if (++attempts === 1) throw new Error("Temporary renderer failure");
    yield { suffix: ".pdf", bytes: bytes("RECOVERED") };
  });
  await show([document(1, "keep", [], success), flaky]);
  await click("Check selected labels");
  await click("Build batch ZIP");
  expect(globalThis.document.body.textContent).toContain("Completed: 1. Skipped: 0. Failed: 1.");
  await click("Retry failed labels");
  await click("Build batch ZIP");
  expect(globalThis.document.body.textContent).toContain("Completed: 2. Skipped: 0. Failed: 0. Cancelled: 0. Retried: 1.");
  await click("Save ZIP…");
  const files = unzipSync(io.saved[0].bytes);
  expect(new TextDecoder().decode(files["keep/keep.pdf"])).toBe("SUCCESS");
  expect(new TextDecoder().decode(files["flaky/flaky.pdf"])).toBe("RECOVERED");
  expect(success).toHaveBeenCalledTimes(1);
});

it("keeps the original ZIP available when retry inspection still fails", async () => {
  const success = vi.fn(async function* () { yield { suffix: ".pdf" as const, bytes: bytes("KEEP") }; });
  const invalid = document(2, "Invalid");
  invalid.createJob = () => { throw new Error("Missing required content"); };
  await show([document(1, "Ready", [], success), invalid]);
  await click("Check selected labels");
  await click("Build batch ZIP");
  await click("Retry failed labels");
  await click("Build batch ZIP");
  expect(globalThis.document.body.textContent).toContain("Completed: 1. Skipped: 0. Failed: 1. Cancelled: 0. Retried: 1.");
  await click("Save ZIP…");
  expect(Object.keys(unzipSync(io.saved[0].bytes))).toEqual(["Ready/Ready.pdf"]);
  expect(success).toHaveBeenCalledTimes(1);
});

it("cancels a running batch while preserving completed PDFs for a partial save", async () => {
  let notifyStarted!: () => void;
  const started = new Promise<void>(resolve => { notifyStarted = resolve; });
  const slow = document(2, "Slow", [], async function* (signal) {
    notifyStarted();
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    signal.throwIfAborted();
    yield { suffix: ".pdf", bytes: bytes("cancelled") };
  });
  await show([document(1, "Finished"), slow]);
  await click("Check selected labels");
  await act(async () => { button("Build batch ZIP").click(); await started; });
  expect(exportsRunning()).toBe(1);
  expect(globalThis.document.body.textContent).toContain("Building batch PDFs…");
  await click("Cancel");
  expect(globalThis.document.body.textContent).toContain("Batch cancelled.");
  expect(exportsRunning()).toBe(0);
  expect(close).not.toHaveBeenCalled();
  await click("Save ZIP…");
  expect(Object.keys(unzipSync(io.saved[0].bytes))).toEqual(["Finished/Finished.pdf"]);
});
