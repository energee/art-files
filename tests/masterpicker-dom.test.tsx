// masterpicker-dom.test.tsx — DOM behavior of MasterPicker
// (src/components/MasterPicker.tsx): the Design sidebar's "Master: Lolev ▾"
// selector. The editor handles review and Undo for the resolved master.
// Scoped to a DOM environment per-file, matching tests/fieldlist-dom.test.ts's
// setup — no @testing-library/react in this repo, so this drives real DOM
// nodes through react-dom/client + act, the same as that suite.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MasterPicker, entryDetails } from "../src/components/MasterPicker";
import { lolevMaster } from "./fixtures/lolevMaster";
import type { Master } from "../src/model/layers";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

/** A different brewery's master, with no variants. */
const otherMaster: Master = { ...lolevMaster(), id: "other", name: "Other Brewery", variants: [] };

function renderPicker(props: Partial<Parameters<typeof MasterPicker>[0]> = {}) {
  const full: Parameters<typeof MasterPicker>[0] = {
    master: lolevMaster(),
    library: { lolev: { name: "Lolev" }, other: { name: "Other Brewery" } },
    resolve: vi.fn().mockResolvedValue({ master: otherMaster, assets: {} }),
    onMaster: vi.fn(), onNewVariant: vi.fn().mockReturnValue("variant-2"),
    onRenameVersion: vi.fn(), onRemoveVersion: vi.fn(), onSaveMaster: vi.fn(), saveLabel: "Save Master…",
    onOpenMaster: vi.fn(), onLibrary: vi.fn(), onSaveMasterAs: vi.fn(), canSave: true, canSaveAs: true,
    onEditMaster: vi.fn(), canEdit: true,
    templateMoved: true, version: null, onVersion: vi.fn(),
    ...props,
  };
  act(() => { root.render(createElement(MasterPicker, full)); });
  return full;
}

const trigger = () => container.querySelector("#master-picker") as HTMLButtonElement;
const openMenu = () => act(() => { trigger().click(); });
const actions = () => container.querySelector<HTMLButtonElement>('button[aria-label="Master actions"]')!;
const openActions = () => act(() => {
  const button = actions();
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
    button.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
  button.click();
});
/** The menu item (or any button) whose visible text STARTS with `text` — the
 *  library rows may append an ellipsis while resolving. */
const itemStarting = (text: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("button, [role=option], [role=menuitem]"))
    .find((b) => (b.getAttribute("aria-label") ?? b.textContent)?.trim().startsWith(text)) as HTMLButtonElement | undefined;
const deleteVariant = () => { openActions(); act(() => { itemStarting("Delete Variant")!.click(); }); };

describe("MasterPicker", () => {
  it("names the current master on the trigger", () => {
    renderPicker();
    expect(trigger().textContent).toContain("Lolev");
  });

  it("passes the resolved master and its assets to the editor for review", async () => {
    const onMaster = vi.fn();
    const resolve = vi.fn().mockResolvedValue({ master: otherMaster, assets: {} });
    renderPicker({ onMaster, resolve });
    openMenu();
    await act(async () => {
      itemStarting("Other Brewery")!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(resolve).toHaveBeenCalledWith("other");
    expect(onMaster).toHaveBeenCalledWith({ master: otherMaster, assets: {} });
  });

  // The Select stays disabled until the switch lands: a second pick in that
  // window would rebind the label twice.
  it("keeps the picker disabled while a switch commits", async () => {
    let finish!: () => void;
    const onMaster = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    renderPicker({ onMaster });
    openMenu();
    await act(async () => {
      itemStarting("Other Brewery")!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onMaster).toHaveBeenCalledTimes(1);
    expect(trigger().disabled).toBe(true);
    expect(actions().disabled).toBe(true);
    await act(async () => { finish(); await Promise.resolve(); });
    expect(trigger().disabled).toBe(false);
  });

  it("keeps the active master and allows another pick after a library read rejects", async () => {
    const { onMaster } = renderPicker({ resolve: vi.fn().mockRejectedValue(new Error("Read denied")) });
    openMenu();
    await act(async () => { itemStarting("Other Brewery")!.click(); });
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Read denied");
    expect(trigger().textContent).toContain("Lolev");
    expect(trigger().disabled).toBe(false);
    expect(actions().disabled).toBe(false);
    expect(onMaster).not.toHaveBeenCalled();
  });

  it("says why when the switch fails", async () => {
    const onMaster = vi.fn().mockRejectedValue(new Error("disk full"));
    renderPicker({ onMaster });
    openMenu();
    await act(async () => {
      itemStarting("Other Brewery")!.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.querySelector("#master-picker-error")?.textContent).toContain("disk full");
  });

  it("announces the failure to screen readers (#786)", async () => {
    const onMaster = vi.fn().mockRejectedValue(new Error("disk full"));
    renderPicker({ onMaster });
    openMenu();
    await act(async () => {
      itemStarting("Other Brewery")!.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.querySelector("#master-picker-error")?.closest('[role="status"], [role="alert"]')).not.toBeNull();
  });

  it("lists the current master's variants as versions of it", () => {
    const onVersion = vi.fn();
    const resolve = vi.fn();
    renderPicker({ onVersion, resolve });
    openMenu();
    act(() => { itemStarting("Collab")!.click(); });
    expect(onVersion).toHaveBeenCalledWith("collab");
    // Switching version is not a rebind — nothing is resolved or benched.
    expect(resolve).not.toHaveBeenCalled();
  });

  it("names the version being edited on the trigger", () => {
    renderPicker({ version: "collab" });
    expect(trigger().textContent).toContain("Collab");
  });

  it("switches back to the base master without rebinding onto itself", () => {
    const onVersion = vi.fn();
    const resolve = vi.fn();
    renderPicker({ version: "collab", onVersion, resolve });
    openMenu();
    act(() => { itemStarting("Lolev")!.click(); });
    expect(onVersion).toHaveBeenCalledWith(null);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("creates a variant without picking another master", () => {
    const onNewVariant = vi.fn();
    const onMaster = vi.fn();
    const resolve = vi.fn();
    renderPicker({ onNewVariant, onMaster, resolve });
    openActions();
    act(() => { itemStarting("New Variant")!.click(); });
    expect(onNewVariant).toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(onMaster).not.toHaveBeenCalled();
  });

  it("opens a name field on the new variant and commits the rename", () => {
    const onRenameVersion = vi.fn();
    renderPicker({ onRenameVersion });
    openActions();
    act(() => { itemStarting("New Variant")!.click(); });
    const input = container.querySelector('input[aria-label="Variant name"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    input.value = "  Collab  ";
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(onRenameVersion).toHaveBeenCalledWith("variant-2", "Collab");
  });

  it("deletes only the variant being edited", () => {
    const onRemoveVersion = vi.fn();
    const onMaster = vi.fn();
    renderPicker({ version: "collab", onRemoveVersion, onMaster });
    deleteVariant();
    expect(onRemoveVersion).toHaveBeenCalledWith("collab");
    expect(onMaster).not.toHaveBeenCalled();
    // No permanent Delete button sits in the sidebar any more.
    expect(container.querySelector("#variant-remove")).toBeNull();
  });

  it("renames the variant being edited", () => {
    const onRenameVersion = vi.fn();
    renderPicker({ version: "collab", onRenameVersion });
    openActions();
    act(() => { itemStarting("Rename Variant")!.click(); });
    const input = container.querySelector('input[aria-label="Variant name"]') as HTMLInputElement;
    expect(input.value).toBe("Collab");
    expect(input.matches("[data-draft]")).toBe(true); // commitFieldDraft can reach it (#684)
    input.value = "Guest";
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(onRenameVersion).toHaveBeenCalledWith("collab", "Guest");
  });

  // An unchanged name is no edit: committing it anyway left an undo step
  // and marked the label unsaved.
  it("closes Rename Variant… with the name unchanged without renaming", () => {
    const onRenameVersion = vi.fn();
    renderPicker({ version: "collab", onRenameVersion });
    openActions();
    act(() => { itemStarting("Rename Variant")!.click(); });
    const input = container.querySelector('input[aria-label="Variant name"]') as HTMLInputElement;
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(onRenameVersion).not.toHaveBeenCalled();
    expect(container.querySelector('input[aria-label="Variant name"]')).toBeNull();
  });

  it("returns to the picker without renaming when Escape cancels a draft", () => {
    const { onRenameVersion } = renderPicker({ version: "collab" });
    openActions();
    act(() => { itemStarting("Rename Variant")!.click(); });
    const input = container.querySelector<HTMLInputElement>('[aria-label="Variant name"]')!;
    input.value = "Wrong version";
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onRenameVersion).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().textContent).toContain("Collab");
  });

  it("offers Rename and Delete Variant only while a variant is the version", () => {
    renderPicker({ version: null });
    openActions();
    expect(itemStarting("Rename Variant")).toBeUndefined();
    expect(itemStarting("Delete Variant")).toBeUndefined();
  });

  it("says a deleted variant comes back with Undo (#426)", () => {
    // isMacOS() reads the user agent; happy-dom's is Linux (Ctrl+Z).
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
    onTestFinished(() => ua.mockRestore());
    const props = renderPicker({ version: "collab" });
    deleteVariant();
    // App's delete drops the variant from the master and the version.
    const without = { ...props.master, variants: [] };
    act(() => { root.render(createElement(MasterPicker, { ...props, master: without, version: null })); });
    const status = () => container.querySelector('[role="status"]')!.textContent!;
    expect(status()).toContain("Deleted “Collab”");
    expect(status()).toContain("⌘Z");
    // ⌘Z puts it back; the note goes with it.
    act(() => { root.render(createElement(MasterPicker, props)); });
    expect(status()).toBe("");
  });

  it("drops the delete note once another master replaces the one the delete left (#426)", () => {
    const props = renderPicker({ version: "collab" });
    deleteVariant();
    const without = { ...props.master, variants: [] };
    act(() => { root.render(createElement(MasterPicker, { ...props, master: without, version: null })); });
    const status = () => container.querySelector('[role="status"]')!.textContent!;
    expect(status()).toContain("Deleted “Collab”");
    // File → Open (or any later master edit) brings a different master that
    // also lacks the variant; Open resets the history, so ⌘Z can't help.
    const opened = { ...props.master, id: "other", variants: [] };
    act(() => { root.render(createElement(MasterPicker, { ...props, master: opened, version: null })); });
    expect(status()).toBe("");
  });

  it("opens the Save Master review from the picker, for the named version", () => {
    const onSaveMaster = vi.fn();
    renderPicker({ version: "collab", onSaveMaster, saveLabel: "Save Variant…" });
    const save = container.querySelector("#variant-save") as HTMLButtonElement;
    // The File menu's own wording for the same command (App passes it).
    expect(save.textContent).toBe("Save Variant…");
    act(() => { save.click(); });
    expect(onSaveMaster).toHaveBeenCalled();
  });

  it("shows no Save button while the master itself is unchanged", () => {
    renderPicker({ templateMoved: false });
    expect(container.querySelector("#variant-save")).toBeNull();
  });

  it("keeps destructive and file actions out of version navigation", () => {
    renderPicker({ version: "collab" });
    openMenu();
    const options = [...document.querySelectorAll('[role=option]')].map((option) => option.textContent);
    expect(options).toContain("Other Brewery");
    expect(options).not.toContain("Delete Variant");
    expect(options).not.toContain("Open Master…");
    expect(document.querySelector('[role="option"] button')).toBeNull();
  });

  it("a clean master can still be forked without saving over the original", () => {
    const { onSaveMaster, onSaveMasterAs } = renderPicker({ templateMoved: false, canSave: false });
    openActions();
    expect(itemStarting("Save Master…")!.getAttribute("aria-disabled")).toBe("true");
    act(() => { itemStarting("Save Master As…")!.click(); });
    expect(onSaveMasterAs).toHaveBeenCalledOnce();
    expect(onSaveMaster).not.toHaveBeenCalled();
  });

  it("heads only the other masters, each row with its file and last use (#625)", () => {
    renderPicker({ library: {
      lolev: { name: "Lolev", builtIn: true },
      other: { name: "Lolev", inLibrary: true, path: "/Users/x/Labels/collab.master", lastSeen: "2026-10-01T12:00:00Z" },
    } });
    openMenu();
    const text = document.body.textContent ?? "";
    // The current master heads the menu on its own: no heading over it.
    expect(text).not.toContain("Current master");
    expect(text).toContain("Other masters");
    // Two masters named "Lolev" are told apart by file.
    expect(text).toContain("collab.master · Used");
    expect(text).toContain("Built in");
  });

  it("gives a uniquely named master no detail line", () => {
    renderPicker({ library: { lolev: { name: "Lolev", builtIn: true }, other: { name: "Other", path: "/x/o.master" } } });
    openMenu();
    expect(document.body.textContent).not.toContain("o.master");
  });

  it("entryDetails: Built in only for the shipped master, folder on a shared file name", () => {
    const d = entryDetails([
      ["lolev", { name: "Lolev", builtIn: true }],
      ["fork", { name: "Lolev", path: "", lastSeen: "nope" }],
      ["solo", { name: "Solo", path: "/x/solo.master" }],
      ["a", { name: "Lolev", path: "/Users/x/Labels/lolev.master" }],
      ["b", { name: "Lolev", path: "C:\\Shared\\lolev.master", lastSeen: "2026-10-01T12:00:00Z" }],
    ]);
    expect(d.lolev).toBe("Built in");
    expect(d.fork).toBe("No file");
    expect(d.solo).toBe("");
    expect(d.a).toBe("lolev.master: Labels");
    expect(d.b).toMatch(/^lolev\.master: Shared · Used /);
  });

  it("gives each master row its name as the option label, apart from the detail", () => {
    renderPicker({ library: { lolev: { name: "Lolev" }, other: { name: "Lolev", path: "/x/o.master" } } });
    openMenu();
    const row = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.includes("o.master"))!;
    expect(row.textContent).toContain("Lolev, o.master");
  });

});
