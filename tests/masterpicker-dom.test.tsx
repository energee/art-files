// masterpicker-dom.test.tsx — DOM behavior of MasterPicker
// (src/components/MasterPicker.tsx): the Design sidebar's "Master: Lolev ▾"
// selector. Choosing another library master switches at once through
// onMaster — no confirm card: the rebind is one undoable step and App's
// toast names what it set aside.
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
    onRenameVersion: vi.fn(), onRemoveVersion: vi.fn(), onSaveMaster: vi.fn(), saveLabel: "Save Master…", onForget: vi.fn().mockResolvedValue(vi.fn()),
    templateMoved: true, version: null, onVersion: vi.fn(),
    ...props,
  };
  act(() => { root.render(createElement(MasterPicker, full)); });
  return full;
}

const trigger = () => container.querySelector("#master-picker") as HTMLButtonElement;
const openMenu = () => act(() => { trigger().click(); });
/** The menu item (or any button) whose visible text STARTS with `text` — the
 *  library rows may append an ellipsis while resolving. */
const itemStarting = (text: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("button, [role=option]"))
    .find((b) => (b.getAttribute("aria-label") ?? b.textContent)?.trim().startsWith(text)) as HTMLButtonElement | undefined;
/** The menu foot's Delete Variant, the one way to delete the version. */
const deleteVariant = () => { openMenu(); act(() => { itemStarting("Delete Variant")!.click(); }); };

describe("MasterPicker", () => {
  it("names the current master on the trigger", () => {
    renderPicker();
    expect(trigger().textContent).toContain("Lolev");
  });

  // A switch commits at once, even one that sets filled values aside: it is
  // one undoable step, and App's toast names what moved and offers Undo.
  it("switches at once to a master that sets values aside, with no card", async () => {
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
    expect(onMaster).toHaveBeenCalledWith(otherMaster, {});
    expect(container.querySelector("#master-picker-preview")).toBeNull();
    expect(container.textContent).not.toContain("Continue");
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
    await act(async () => { finish(); await Promise.resolve(); });
    expect(trigger().disabled).toBe(false);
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

  it("creates a variant from the foot of the menu, without picking a master", () => {
    const onNewVariant = vi.fn();
    const onMaster = vi.fn();
    const resolve = vi.fn();
    renderPicker({ onNewVariant, onMaster, resolve });
    openMenu();
    act(() => { itemStarting("New Variant")!.click(); });
    expect(onNewVariant).toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(onMaster).not.toHaveBeenCalled();
  });

  it("opens a name field on the new variant and commits the rename", () => {
    const onRenameVersion = vi.fn();
    renderPicker({ onRenameVersion });
    openMenu();
    act(() => { itemStarting("New Variant")!.click(); });
    const input = container.querySelector('input[aria-label="Variant name"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    input.value = "  Collab  ";
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(onRenameVersion).toHaveBeenCalledWith("variant-2", "Collab");
  });

  it("deletes the variant being edited from the menu's foot", () => {
    const onRemoveVersion = vi.fn();
    const onMaster = vi.fn();
    renderPicker({ version: "collab", onRemoveVersion, onMaster });
    deleteVariant();
    expect(onRemoveVersion).toHaveBeenCalledWith("collab");
    expect(onMaster).not.toHaveBeenCalled();
    // No permanent Delete button sits in the sidebar any more.
    expect(container.querySelector("#variant-remove")).toBeNull();
  });

  it("renames the variant being edited from the menu's foot", () => {
    const onRenameVersion = vi.fn();
    renderPicker({ version: "collab", onRenameVersion });
    openMenu();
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
    openMenu();
    act(() => { itemStarting("Rename Variant")!.click(); });
    const input = container.querySelector('input[aria-label="Variant name"]') as HTMLInputElement;
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(onRenameVersion).not.toHaveBeenCalled();
    expect(container.querySelector('input[aria-label="Variant name"]')).toBeNull();
  });

  it("offers Rename and Delete Variant only while a variant is the version", () => {
    renderPicker({ version: null });
    openMenu();
    expect(itemStarting("Rename Variant")).toBeUndefined();
    expect(itemStarting("Delete Variant")).toBeUndefined();
  });

  it("says a deleted variant comes back with Undo (#426)", () => {
    // isMacOS() reads the user agent; happy-dom's is Linux (Ctrl+Z).
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
    onTestFinished(() => ua.mockRestore());
    const props = renderPicker({ version: "collab" });
    deleteVariant();
    // The editor's delete drops the variant from the master and the version.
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

  it("gives the library remove button a 44px target on touch", () => {
    renderPicker({ library: { lolev: { name: "Lolev" }, other: { name: "Other Brewery", inLibrary: true } } });
    openMenu();
    const x = document.querySelector('[aria-label="Remove Other Brewery from the library"]')!;
    expect(x.className).toContain("touch:size-tap");
  });

  it("removes a remembered master from its own row, without picking it", async () => {
    const onForget = vi.fn().mockResolvedValue(vi.fn());
    const onMaster = vi.fn();
    const resolve = vi.fn();
    renderPicker({
      onForget, onMaster, resolve,
      library: { lolev: { name: "Lolev" }, other: { name: "Other Brewery", inLibrary: true } },
    });
    openMenu();
    const x = document.querySelector('[aria-label="Remove Other Brewery from the library"]') as HTMLButtonElement;
    await act(async () => {
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
        x.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      }
      await Promise.resolve();
    });
    expect(onForget).toHaveBeenCalledTimes(1);
    expect(onForget).toHaveBeenCalledWith("other");
    expect(resolve).not.toHaveBeenCalled();
    expect(onMaster).not.toHaveBeenCalled();
  });

  it("removes the highlighted remembered master with Delete, for keyboard users", async () => {
    const onForget = vi.fn().mockResolvedValue(vi.fn());
    const onMaster = vi.fn();
    renderPicker({
      onForget, onMaster,
      library: { lolev: { name: "Lolev" }, other: { name: "Other Brewery", inLibrary: true } },
    });
    openMenu();
    const row = document.querySelector('[aria-label="Remove Other Brewery from the library"]')!.closest('[role="option"]') as HTMLElement;
    expect(row.getAttribute("aria-keyshortcuts")).toBe("Delete");
    const press = (key: string, repeat = false) => act(async () => {
      row.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await press("Backspace");
    await press("Delete", true);
    expect(onForget).not.toHaveBeenCalled();
    await press("Delete");
    expect(onForget).toHaveBeenCalledTimes(1);
    expect(onForget).toHaveBeenCalledWith("other");
    expect(onMaster).not.toHaveBeenCalled();
  });

  // #402: a removal says, in plain view, that the file is untouched, and
  // can be undone without browsing back to the file.
  it("says the file stays after a removal, and Undo puts the master back", async () => {
    const undo = vi.fn().mockResolvedValue(undefined);
    const onForget = vi.fn().mockResolvedValue(undo);
    renderPicker({
      onForget,
      library: { lolev: { name: "Lolev" }, other: { name: "Other Brewery", inLibrary: true } },
    });
    openMenu();
    const x = document.querySelector('[aria-label="Remove Other Brewery from the library"]') as HTMLButtonElement;
    await act(async () => { x.click(); await Promise.resolve(); });
    const note = container.querySelector("#master-picker-removed") as HTMLElement;
    expect(note.textContent).toContain("Removed \u201cOther Brewery\u201d from the library");
    expect(note.textContent).toContain("The file stays where it is.");
    const undoButton = note.querySelector("button") as HTMLButtonElement;
    expect(undoButton.textContent).toBe("Undo");
    await act(async () => { undoButton.click(); await Promise.resolve(); });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(container.querySelector("#master-picker-removed")).toBeNull();
    // The note took the focused Undo with it: focus lands on the picker.
    expect(document.activeElement).toBe(trigger());
  });

  // Every open tab keeps its editor mounted (TabsShell hides inactive ones), so
  // the page holds one #master-picker per tab: Undo must focus its own picker,
  // not the first one in the document.
  it("Undo focuses its own picker when another tab's picker comes first", async () => {
    const otherTab = document.createElement("button");
    otherTab.id = "master-picker";
    document.body.prepend(otherTab);
    try {
      renderPicker({
        library: { lolev: { name: "Lolev" }, other: { name: "Other Brewery", inLibrary: true } },
      });
      openMenu();
      const x = document.querySelector('[aria-label="Remove Other Brewery from the library"]') as HTMLButtonElement;
      await act(async () => { x.click(); await Promise.resolve(); });
      const undoButton = container.querySelector("#master-picker-removed button") as HTMLButtonElement;
      await act(async () => { undoButton.click(); await Promise.resolve(); });
      expect(document.activeElement).toBe(trigger());
    } finally {
      otherTab.remove();
    }
  });

  // A second press while the first removal is still running would snapshot a
  // row that is already gone, and its empty undo would replace the real one.
  it("ignores a second remove of the same master while the first is running", async () => {
    let finish: (undo: () => Promise<void>) => void = () => {};
    const onForget = vi.fn(() => new Promise<() => Promise<void>>((r) => { finish = r; }));
    renderPicker({
      onForget,
      library: { lolev: { name: "Lolev" }, other: { name: "Other Brewery", inLibrary: true } },
    });
    openMenu();
    const x = document.querySelector('[aria-label="Remove Other Brewery from the library"]') as HTMLButtonElement;
    await act(async () => { x.click(); x.click(); await Promise.resolve(); });
    expect(onForget).toHaveBeenCalledTimes(1);
    await act(async () => { finish(vi.fn()); await Promise.resolve(); });
  });

  // One removal finishing must not clear another's double-press guard.
  it("still ignores a second remove of one master after another removal finishes", async () => {
    const finish: Record<string, (undo: () => Promise<void>) => void> = {};
    const onForget = vi.fn((id: string) => new Promise<() => Promise<void>>((r) => { finish[id] = r; }));
    renderPicker({
      onForget,
      library: {
        lolev: { name: "Lolev" },
        a: { name: "A", inLibrary: true },
        b: { name: "B", inLibrary: true },
      },
    });
    openMenu();
    const x = (name: string) => document.querySelector(`[aria-label="Remove ${name} from the library"]`) as HTMLButtonElement;
    await act(async () => { x("A").click(); x("B").click(); await Promise.resolve(); });
    await act(async () => { finish.a(vi.fn()); await Promise.resolve(); });
    await act(async () => { x("B").click(); await Promise.resolve(); });
    expect(onForget).toHaveBeenCalledTimes(2);
    await act(async () => { finish.b(vi.fn()); await Promise.resolve(); });
  });

  // A live region inserted with its text is often not announced: the status
  // container is there before the removal and only its contents change.
  it("announces a removal through a live region that was already mounted", async () => {
    renderPicker({
      library: { lolev: { name: "Lolev" }, other: { name: "Other Brewery", inLibrary: true } },
    });
    const regions = [...container.querySelectorAll('[role="status"]')];
    openMenu();
    const x = document.querySelector('[aria-label="Remove Other Brewery from the library"]') as HTMLButtonElement;
    await act(async () => { x.click(); await Promise.resolve(); });
    expect(regions.some((r) => r.isConnected && r.textContent?.includes("The file stays where it is."))).toBe(true);
  });

  it("shows no remove button on a master the library does not remember", () => {
    renderPicker({ library: { lolev: { name: "Lolev" }, other: { name: "Other Brewery", inLibrary: false } } });
    openMenu();
    expect(document.querySelector('[aria-label^="Remove "]')).toBeNull();
  });

  it("offers nothing but the library — file verbs live in the File menu", () => {
    renderPicker();
    expect(itemStarting("Open Master")).toBeUndefined();
    expect(itemStarting("Duplicate as new master")).toBeUndefined();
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
