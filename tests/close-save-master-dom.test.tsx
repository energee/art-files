// close-save-master-dom.test.tsx — closing a tab with unsaved master edits
// (issue #159). The editor's own saveSlot still writes only the .label; the
// close prompt's Save writes BOTH: the master first (masterSaveSlot — straight
// to the file when there is nothing to promote and no other known labels,
// else a Save Master review replaces the prompt), then the .label, and
// closes the tab. A cancelled or failed master save cancels the close; a
// master save that leaves nothing unsaved closes the tab without saving the
// .label again; an editor that unmounts mid-review resolves it as not saved.
// The prompt has three buttons and no master warning.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";

vi.mock("../src/components/PreviewCompare", () => ({ PreviewCompare: () => null }));
vi.mock("../src/components/CanView", () => ({ CanView: () => null }));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));
import { DocumentEditor } from "../src/App";
import TabsShell from "../src/TabsShell";

// The browser download fallback (no FS-Access picker in happy-dom) ends in an
// <a download> click; record the file names instead of navigating.
let savedNames: string[] = [];
beforeEach(() => {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    if (this.download) savedNames.push(this.download);
  });
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  container?.remove();
  root = null; container = null;
  savedNames = [];
  vi.restoreAllMocks();
});

async function render(el: ReturnType<typeof createElement>) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(el); });
}

async function mountEditor() {
  const saveSlot: { current: (() => Promise<boolean>) | null } = { current: null };
  const masterSaveSlot: { current: (() => Promise<boolean>) | null } = { current: null };
  const onMeta = vi.fn();
  await render(createElement(DocumentEditor, {
    active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta,
    saveSlot, masterSaveSlot, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
    onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
    onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
  }));
  return { saveSlot, masterSaveSlot, onMeta };
}

/** A master edit: select the Volume row, then Delete removes the layer from
 *  the master (Add layer is a label edit since it lands in the .label). */
async function editMaster() {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-layer-id="volume"] [data-slot="sidebar-menu-button"]'))
    .find((element) => !element.closest(".hidden"))!;
  await act(async () => { row.click(); });
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
  });
}

const reviewOpen = () =>
  Array.from(document.querySelectorAll('[role="dialog"]'))
    .some((d) => d.textContent?.includes("Save Master"));

const closePrompt = () =>
  Array.from(document.querySelectorAll('[role="dialog"]'))
    .find((d) => d.textContent?.includes("will be lost")) ?? null;

it.each([true, false])(
  "the editor's own Save writes only the label, with no master review (master edit: %s)",
  async (masterEdit) => {
    const { saveSlot, onMeta } = await mountEditor();
    if (masterEdit) await editMaster();
    expect(onMeta.mock.lastCall?.[0]).toMatchObject({ masterUnsaved: masterEdit });
    let result: boolean | undefined;
    await act(async () => { result = await saveSlot.current!(); });
    // true = TabsShell closes the tab, as before #159; no review detour.
    expect(result).toBe(true);
    expect(reviewOpen()).toBe(false);
    expect(savedNames).toHaveLength(1);
    expect(savedNames[0]).toMatch(/\.label$/);
  });

it("the close prompt offers Cancel, Discard and Save, with no master warning", async () => {
  await render(createElement(TabsShell));
  await editMaster();
  const close = document.querySelector('[role="tab"] + button') as HTMLElement;
  await act(async () => { close.click(); });
  const prompt = closePrompt();
  expect(prompt).not.toBeNull();
  expect(prompt!.textContent).not.toContain("master changes");
  expect(Array.from(prompt!.querySelectorAll("button")).map((b) => b.textContent))
    .toEqual(["Cancel", "Discard", "Save"]);
  // No second dialog (the Save Master review) alongside the prompt. Counted
  // by dialog-content: the narrow happy-dom viewport also mounts the
  // sidebar as a role="dialog" sheet.
  expect(document.querySelectorAll('[data-slot="dialog-content"]')).toHaveLength(1);
});

const tabCount = () => document.querySelectorAll('[role="tab"]').length;
// Open dialogs only: base-ui keeps a closing one mounted, data-closed, until
// an exit animation happy-dom never finishes.
const dialogCount = () => document.querySelectorAll('[data-slot="dialog-content"]:not([data-closed])').length;
const button = (scope: ParentNode, text: string) =>
  Array.from(scope.querySelectorAll("button")).find((b) => b.textContent === text) as HTMLButtonElement;
/** A label override (the warning switched on), so a master save has a
 *  promotion to offer and opens the review. */
const overrideWarning = () => act(async () => {
  (document.querySelector('[data-layer-id="warning"] button[aria-label$=": enabled"]') as HTMLButtonElement).click();
});
/** Nothing left mounted: a closed-but-mounted prompt keeps its blurred
 *  backdrop over the window and swallows every click. */
const nothingMounted = () => vi.waitFor(() => expect(document.querySelectorAll(
  '[data-slot="dialog-overlay"], [data-slot="dialog-content"]')).toHaveLength(0));

async function pressCloseSave() {
  const close = document.querySelector('[role="tab"][aria-selected="true"] + button') as HTMLElement;
  await act(async () => { close.click(); });
  await act(async () => { button(closePrompt()!, "Save").click(); });
}

it("a structural-only close reviews affected open labels before writing", async () => {
  await render(createElement(TabsShell));
  await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="New tab"]')!.click(); });
  expect(tabCount()).toBe(2);
  await editMaster();
  await pressCloseSave();
  await vi.waitFor(() => expect(reviewOpen()).toBe(true), { timeout: 5000 });
  const impact = review().querySelector('section[aria-label="Affected existing labels"]')!;
  expect(impact.textContent).toContain("Untitled");
  expect(impact.textContent).toContain("Unsaved tab");
  expect(savedNames).toEqual([]);
  await act(async () => { button(review(), "Cancel").click(); });
  expect(tabCount()).toBe(2);
  expect(savedNames).toEqual([]);
});

it("Save with master edits and nothing to promote writes the master, then the label, and closes", async () => {
  await render(createElement(TabsShell));
  await editMaster();
  const layersBefore = document.querySelectorAll('[data-layer-id]').length;
  await pressCloseSave();
  await vi.waitFor(() => expect(savedNames).toHaveLength(2));
  expect(savedNames).toEqual([expect.stringMatching(/\.master$/), expect.stringMatching(/\.label$/)]);
  expect(reviewOpen()).toBe(false);
  await nothingMounted();
  // A fresh Untitled, Volume and all, replaces the closed tab.
  expect(document.querySelectorAll('[data-layer-id]').length).toBeGreaterThan(layersBefore);
});

async function openReviewFromPrompt() {
  await render(createElement(TabsShell));
  await editMaster();
  await overrideWarning();
  await pressCloseSave();
  // The review loads on first open (#410).
  await vi.waitFor(() => expect(reviewOpen()).toBe(true), { timeout: 5000 });
}

const review = () =>
  Array.from(document.querySelectorAll('[data-slot="dialog-content"]'))
    .find((d) => d.textContent?.includes("Save Master"))!;

it("Save with something to promote swaps the prompt for the review; cancelling it cancels the close", async () => {
  await openReviewFromPrompt();
  expect(closePrompt()).toBeNull();
  expect(dialogCount()).toBe(1);
  await act(async () => { button(review(), "Cancel").click(); });
  await vi.waitFor(() => expect(dialogCount()).toBe(0));
  expect(tabCount()).toBe(1);
  expect(savedNames).toHaveLength(0);
});

it("a saved review goes on to save the .label and close the tab", async () => {
  await openReviewFromPrompt();
  expect(document.querySelector('[data-layer-id="volume"]')).toBeNull();
  // The review opens before the affected-label check finishes. A click on
  // the disabled action is discarded, not queued for after the check.
  await vi.waitFor(() => expect(button(review(), "Save Master").disabled).toBe(false));
  await act(async () => { button(review(), "Save Master").click(); });
  await vi.waitFor(() => expect(savedNames).toHaveLength(2));
  expect(savedNames).toEqual([expect.stringMatching(/\.master$/), expect.stringMatching(/\.label$/)]);
  await nothingMounted();
  // Closing the sole edited tab creates a pristine replacement, not just a
  // closed review. The removed Volume layer is back in that new document.
  expect(document.querySelector('[data-layer-id="volume"]')).not.toBeNull();
});

it("Save closes the tab after the master when the .label was already saved", async () => {
  await render(createElement(TabsShell));
  await editMaster();
  // ⌘S writes the .label; only the master edit is left unsaved.
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "s", metaKey: true }));
  });
  await vi.waitFor(() => expect(savedNames).toHaveLength(1));
  await pressCloseSave();
  await nothingMounted();
  // The master only: nothing was left for a second .label write.
  expect(savedNames).toEqual([expect.stringMatching(/\.label$/), expect.stringMatching(/\.master$/)]);
  expect(document.querySelector('[data-layer-id="volume"]')).not.toBeNull();
}, 15000);

it("an editor that unmounts mid-review resolves the close prompt's review as not saved", async () => {
  const { masterSaveSlot } = await mountEditor();
  await editMaster();
  await overrideWarning();
  let result: boolean | undefined;
  await act(async () => { void masterSaveSlot.current!().then((saved) => { result = saved; }); });
  await vi.waitFor(() => expect(reviewOpen()).toBe(true), { timeout: 5000 });
  // A shell still awaiting it would leave `reviewing` set and stall a quit sweep.
  await act(async () => { root!.unmount(); });
  root = null;
  expect(result).toBe(false);
});

// #684: ⌘W reads the tab's unsaved state, so a draft in a ChoiceBox has to
// commit first or the tab closes with no prompt and the typing is lost.
it("⌘W from a ChoiceBox with a draft prompts rather than closing the tab", async () => {
  await render(createElement(TabsShell));
  const row = await vi.waitFor(() => {
    const el = document.querySelector('[data-layer-id="styleLine"] [data-slot="sidebar-menu-button"]') as HTMLElement | null;
    expect(el).not.toBeNull();
    return el!;
  });
  await act(async () => row.click());
  await act(async () => document.getElementById("styleLine-content")!.click());
  const box = await vi.waitFor(() => {
    const el = document.querySelector('input#styleLine-content[role="combobox"]') as HTMLInputElement | null;
    expect(el).not.toBeNull();
    return el!;
  });
  await act(async () => {
    box.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "Hazy IPA");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 10));
  });
  expect(closePrompt()).not.toBeNull();
});
