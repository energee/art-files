// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MasterUsageExplorer } from "../src/components/MasterUsageExplorer";
import type { UsageScan } from "../src/model/masterUsage";

const io = vi.hoisted(() => ({ choose: vi.fn(), scan: vi.fn(), review: vi.fn(), save: vi.fn() }));
vi.mock("@/masterUsageFiles", () => ({ chooseUsageFolder: io.choose, scanUsageFolder: io.scan, reviewUsageRepair: io.review, saveUsageRepair: io.save }));
let host: HTMLDivElement;
let root: Root;
const snapshot: UsageScan = {
  root: "chosen", native: false, complete: true, issues: [],
  files: [
    { path: "templates/design.master", kind: "master", id: "saved-id", name: "Design" },
    { path: "labels/first.label", kind: "label", id: "saved-id", hint: "../templates/design.master" },
    { path: "labels/second.label", kind: "label", id: "saved-id", hint: "../templates/design.master" },
    { path: "missing.label", kind: "label", id: "lost-id", hint: "missing.master" },
    { path: "bad.label", kind: "label", error: "Unsupported label version" },
  ],
};
const library = Object.freeze({ "saved-id": Object.freeze({ name: "Remembered design", path: "/not-selected/design.master" }) });

beforeEach(() => {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  io.choose.mockReset(); io.scan.mockReset(); io.review.mockReset(); io.save.mockReset();
  io.choose.mockResolvedValue("/chosen"); io.scan.mockResolvedValue(snapshot);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
function render(disabled = false) { act(() => root.render(createElement(MasterUsageExplorer, { library, disabled }))); }
function button(text: string): HTMLButtonElement {
  const element = [...document.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent?.trim() === text);
  if (!element) throw new Error(`Missing button: ${text}`);
  return element;
}
async function click(text: string) { await act(async () => button(text).click()); }
function search(value: string) {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Search usage paths, names or IDs"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function results() { return document.querySelector('[aria-label="Usage by master ID"]')!; }

describe("master usage explorer", () => {
  it("keeps the folder-wide view by default and scopes displayed dependencies only on request", async () => {
    act(() => root.render(createElement(MasterUsageExplorer, { library, disabled: false, inline: true, selectedId: "saved-id" })));
    expect(io.choose).not.toHaveBeenCalled();
    await click("Choose usage folder");
    expect(results().textContent).toContain("missing.label");
    expect(document.body.textContent).toContain("Unsupported label version");
    await click("Selected master");
    expect(results().textContent).toContain("labels/first.label");
    expect(results().textContent).toContain("labels/second.label");
    expect(results().textContent).not.toContain("missing.label");
    expect(document.querySelector('[aria-label="Invalid or unsupported files"]')).toBeNull();
    await click("All usage");
    expect(results().textContent).toContain("missing.label");
    expect(document.body.textContent).toContain("Unsupported label version");
    expect(io.scan).toHaveBeenCalledTimes(1);
    expect(io.review).not.toHaveBeenCalled();
    expect(io.save).not.toHaveBeenCalled();
  });

  it("reviews the saved ID and old/new paths before confirmation, with browser folder guidance and cancellation", async () => {
    io.scan.mockResolvedValue({ ...snapshot, files: [snapshot.files[0], { ...snapshot.files[1], hint: "old.master" }] });
    const review = { labelPath: "labels/first.label", masterPath: "templates/design.master", masterId: "saved-id", oldHint: "old.master", newHint: "../templates/design.master" };
    io.review.mockResolvedValue(review);
    render(); await click("Master usage…"); await click("Choose usage folder");
    await click("Review relink…");
    const panel = document.querySelector('[aria-label="Review saved path repair"]')!;
    expect(panel.textContent).toContain("Saved master ID: saved-id");
    expect(panel.textContent).toContain("Old saved path: old.master");
    expect(panel.textContent).toContain("New saved path: ../templates/design.master");
    expect(panel.textContent).toContain("move the repaired .label into the original label folder");
    expect(document.activeElement).toBe(panel);
    expect(io.save).not.toHaveBeenCalled();
    await click("Cancel");
    expect(document.querySelector('[aria-label="Review saved path repair"]')).toBeNull();
    expect(document.activeElement).toBe(button("Review relink…"));
    expect(io.save).not.toHaveBeenCalled();
    await click("Review relink…");
    io.save.mockResolvedValue("first-relinked.label");
    await click("Confirm and download repaired label");
    expect(io.save).toHaveBeenCalledWith(review, expect.any(AbortSignal));
    expect(document.activeElement).toBe(button("Review relink…"));
    expect(document.body.textContent).toContain("The original label, master and library are unchanged.");
    expect(document.body.textContent).toContain("move the repaired .label into the original label folder");
  });

  it("reports recheck errors and never offers repair for ambiguous or incomplete findings", async () => {
    io.scan.mockResolvedValue({ ...snapshot, files: [snapshot.files[0], { ...snapshot.files[1], hint: "old.master" }] });
    io.review.mockRejectedValue(new Error("The matching master changed"));
    render(); await click("Master usage…"); await click("Choose usage folder");
    await click("Review relink…");
    expect(document.body.textContent).toContain("The matching master changed");
    expect(io.save).not.toHaveBeenCalled();
    io.scan.mockResolvedValue({ ...snapshot, complete: false, files: [snapshot.files[0], { ...snapshot.files[1], hint: "old.master" }] });
    await click("Choose usage folder");
    expect([...document.querySelectorAll("button")].some((entry) => entry.textContent === "Review relink…")).toBe(false);
    io.scan.mockResolvedValue({ ...snapshot, files: [snapshot.files[0], { ...snapshot.files[0], path: "duplicate.master" }, { ...snapshot.files[1], hint: "old.master" }] });
    await click("Choose usage folder");
    expect([...document.querySelectorAll("button")].some((entry) => entry.textContent === "Review relink…")).toBe(false);
  });

  it("embeds without another dialog, focuses its own panel and reports busy state and Back", async () => {
    const onClose = vi.fn(); const onBusyChange = vi.fn();
    act(() => root.render(createElement(MasterUsageExplorer, { library, disabled: false, inline: true, onClose, onBusyChange })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('section[aria-label="Master usage"]'));
    await click("Choose usage folder");
    expect(onBusyChange.mock.calls.map(([busy]) => busy)).toEqual([false, true, false]);
    await click("Back");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("opens an accessible self-contained dialog without scanning or selecting automatically", async () => {
    render();
    expect(io.scan).not.toHaveBeenCalled();
    await click("Master usage…");
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    expect(dialog.textContent).toContain("No folder selected");
    expect(io.choose).not.toHaveBeenCalled();
    expect(io.scan).not.toHaveBeenCalled();
    await click("Close");
    render(true);
    expect(button("Master usage…").disabled).toBe(true);
  });

  it("groups relative paths with saved IDs, legend, missing status and original file errors", async () => {
    render(); await click("Master usage…"); await click("Choose usage folder");
    expect(results().textContent).toContain("Saved master ID: saved-id");
    expect(results().textContent).toContain("ID matched: labels/first.label");
    expect(results().textContent).toContain("Missing in folder: missing.label");
    expect(document.body.textContent).toContain("Unsupported label version");
    expect(document.body.textContent).toContain("Remembered library location (not read): /not-selected/design.master");
    expect(document.body.textContent).toContain("Usage status legend");
    expect(io.scan).toHaveBeenCalledWith("/chosen", expect.any(AbortSignal), expect.any(Function));
  });

  it("searches individual label paths without leaking unrelated labels in the same master group", async () => {
    render(); await click("Master usage…"); await click("Choose usage folder");
    search("first.label");
    expect(results().textContent).toContain("labels/first.label");
    expect(results().textContent).not.toContain("labels/second.label");
    expect(results().textContent).not.toContain("missing.label");
    search("saved-id");
    expect(results().textContent).toContain("labels/first.label");
    expect(results().textContent).toContain("labels/second.label");
    search("not-present");
    expect(document.body.textContent).toContain("No usage results match this search and filter.");
  });

  it("filters resolved labels out while retaining missing and invalid findings", async () => {
    render(); await click("Master usage…"); await click("Choose usage folder");
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Filter usage status"]')!.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((entry) => entry.textContent === "Usage issues only")!;
    await act(async () => option.click());
    expect(results().textContent).not.toContain("labels/first.label");
    expect(results().textContent).toContain("missing.label");
    expect(document.body.textContent).toContain("Unsupported label version");
  });

  it("uses a browser directory input, resets it for reselection and leaves cancellation alone", async () => {
    io.choose.mockResolvedValue(undefined);
    render(); await click("Master usage…");
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Usage folder files"]')!;
    const pick = vi.spyOn(input, "click");
    await click("Choose usage folder");
    expect(pick).toHaveBeenCalledOnce();
    expect(input.hasAttribute("webkitdirectory")).toBe(true);
    expect(input.multiple).toBe(true);
    const file = new File(["archive"], "design.master");
    Object.defineProperty(file, "webkitRelativePath", { value: "chosen/design.master" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(io.scan.mock.calls[0][0]).toEqual([file]);
    expect(input.value).toBe("");
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(io.scan).toHaveBeenCalledTimes(2);
    Object.defineProperty(input, "files", { configurable: true, value: [] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(io.scan).toHaveBeenCalledTimes(2);
    expect(results().textContent).toContain("Design");
  });

  it("aborts on Cancel and ignores late partial results", async () => {
    let finish!: (value: UsageScan) => void;
    io.scan.mockReturnValue(new Promise<UsageScan>((resolve) => { finish = resolve; }));
    render(); await click("Master usage…"); await click("Choose usage folder");
    const signal: AbortSignal = io.scan.mock.calls[0][1];
    await click("Cancel");
    expect(signal.aborted).toBe(true);
    expect(document.body.textContent).toContain("Partial results were discarded");
    await act(async () => finish(snapshot));
    expect(document.querySelector('[aria-label="Usage by master ID"]')).toBeNull();
    expect(button("Choose usage folder").disabled).toBe(false);
  });

  it("aborts a pending scan on close and discards the snapshot when reopened", async () => {
    let finish!: (value: UsageScan) => void;
    io.scan.mockReturnValue(new Promise<UsageScan>((resolve) => { finish = resolve; }));
    render(); await click("Master usage…"); await click("Choose usage folder");
    const signal: AbortSignal = io.scan.mock.calls[0][1];
    await click("Close");
    expect(signal.aborted).toBe(true);
    await act(async () => finish(snapshot));
    await click("Master usage…");
    expect(document.body.textContent).toContain("No folder selected");
    expect(document.querySelector('[aria-label="Usage by master ID"]')).toBeNull();
  });

  it("preserves a snapshot after native picker cancellation and reports empty or incomplete scans honestly", async () => {
    render(); await click("Master usage…"); await click("Choose usage folder");
    io.choose.mockResolvedValue(null);
    await click("Choose usage folder");
    expect(results().textContent).toContain("Design");
    io.choose.mockResolvedValue("/chosen");
    io.scan.mockResolvedValue({ ...snapshot, files: [], complete: false, issues: [{ path: "private", detail: "Access denied" }] });
    await click("Choose usage folder");
    expect(document.body.textContent).toContain("Unresolved dependencies remain unknown");
    expect(document.body.textContent).toContain("Access denied");
    expect(document.body.textContent).toContain("No .label or .master files were found in the checked selection.");
  });
});
