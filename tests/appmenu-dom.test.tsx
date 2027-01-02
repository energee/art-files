// @vitest-environment happy-dom
// appmenu-dom.test.tsx — the in-window menu draws text rows without icons.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { APP_MENUS, AppMenu, actionsIn } from "@/components/AppMenu";
import { openGuide } from "@/guide";
import { setLanguage } from "@/i18n";
import { notify } from "@/notify";
import { keyOwner } from "@/keys";
import { setViewport } from "./viewport";

afterEach(async () => {
  setViewport(1024, 768);
  vi.restoreAllMocks();
  await setLanguage("en");
});

/** `checked` and `disabled` (command ids) set row state, for parity checks. */
async function renderMenu(checked: Record<string, boolean> = {}, disabled: readonly string[] = []) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(AppMenu, {
      actions: actionsIn(APP_MENUS).map((entry) => ({
        id: entry.id, label: entry.text,
        run: entry.id === "help-guide" ? () => void openGuide() : () => undefined,
        disabled: disabled.includes(entry.id),
      })),
      checked,
      onNativeError: () => undefined,
      onCheckForUpdates: () => undefined,
    }));
  });
  return { container, root };
}

async function openMenu(container: HTMLElement, name: string) {
  const trigger = [...container.querySelectorAll("[data-slot=menubar-trigger]")]
    .find((el) => el.textContent === name);
  if (!(trigger instanceof HTMLElement)) throw new Error(`${name} trigger missing`);
  await press(trigger);
}

async function press(el: HTMLElement) {
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    }
    el.click();
    await Promise.resolve();
  });
}

function menuItem(label: string) {
  const item = [...document.querySelectorAll("[role=menuitem], [role=menuitemcheckbox]")]
    .find((el) => el.textContent?.includes(label));
  if (!(item instanceof HTMLElement)) throw new Error(`${label} item missing`);
  return item;
}

it.each([false, true])("opens Help → Captiva Guide safely in a new browser tab (phone: %s)", async (phone) => {
  if (phone) setViewport(390, 844);
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const { container, root } = await renderMenu();
  try {
    await openMenu(container, phone ? "Menu" : "Help");
    if (phone) await press(subTrigger("Help"));
    expect([...document.querySelectorAll("[role=menuitem]")].some((el) => el.textContent === "Check for Updates…")).toBe(false);
    await press(menuItem("Captiva Guide"));
    expect(open).toHaveBeenCalledExactlyOnceWith("https://energ.ee/art-files/guide/docs/", "_blank", "noopener,noreferrer");
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

it("localizes Help and the guide action and reports browser opening errors", async () => {
  await setLanguage("de");
  vi.spyOn(window, "open").mockImplementation(() => { throw new Error("navigation denied"); });
  const error = vi.spyOn(notify, "error").mockReturnValue("guide-error");
  const { container, root } = await renderMenu();
  try {
    await openMenu(container, "Hilfe");
    await press(menuItem("Captiva-Handbuch"));
    expect(error).toHaveBeenCalledExactlyOnceWith("Captiva-Handbuch konnte nicht geöffnet werden: navigation denied");
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

it("disables both Illustrator rows while busy without showing shortcuts", async () => {
  const { container, root } = await renderMenu({}, ["export-ai", "export-ai-as"]);
  try {
    await openMenu(container, "File");
    await press(subTrigger("Export"));
    for (const label of ["Export Illustrator (.ai)", "Export Illustrator (.ai) As…"]) {
      const row = menuItem(label);
      expect(row.hasAttribute("data-disabled")).toBe(true);
      expect(row.querySelector("[data-slot=menubar-shortcut]")).toBeNull();
    }
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

it("draws no icon on a row: only the text, shortcut and checkmark", async () => {
  const { container, root } = await renderMenu();
  try {
    await openMenu(container, "File");
    expect(menuItem("New Tab").querySelector("svg")).toBeNull();
    // Close File first: clicking another trigger while a menu is open closes it
    // rather than switching (same in Chrome on Base UI 1.6 and 1.8).
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
    });
    await openMenu(container, "View");
    expect(menuItem("Label").querySelector("svg.lucide-rectangle-horizontal")).toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

const escape = () => act(async () => {
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await Promise.resolve();
});
const subTrigger = (name: string) => [...document.querySelectorAll("[data-slot=menubar-sub-trigger]")]
  .find((el) => el.textContent === name) as HTMLElement;

it("folds all desktop menus into one ☰ menu on a phone", async () => {
  const props = [{ "view-label": true }, ["redo"]] as const;
  const desktop = await renderMenu(...props);
  const titles = [...desktop.container.querySelectorAll("[data-slot=menubar-trigger]")].map((el) => el.textContent);
  await openMenu(desktop.container, "Edit");
  const redoDisabled = menuItem("Redo").hasAttribute("data-disabled");
  await escape();
  await openMenu(desktop.container, "View");
  const desktopState = { labelChecked: menuItem("Label").getAttribute("aria-checked"), redoDisabled };
  expect(desktopState).toEqual({ labelChecked: "true", redoDisabled: true });
  await act(async () => { desktop.root.unmount(); });
  desktop.container.remove();

  setViewport(390, 844);
  const { container, root } = await renderMenu(...props);
  try {
    expect(container.querySelectorAll("[data-slot=menubar-trigger]")).toHaveLength(1);
    await openMenu(container, "Menu");
    const subs = [...document.querySelectorAll("[data-slot=menubar-sub-trigger]")];
    expect(subs.map((el) => el.textContent)).toEqual(titles);
    await press(subTrigger("Edit"));
    expect(menuItem("Undo")).toBeTruthy();
    const phoneRedoDisabled = menuItem("Redo").hasAttribute("data-disabled");
    await press(subTrigger("View"));
    expect({ labelChecked: menuItem("Label").getAttribute("aria-checked"), redoDisabled: phoneRedoDisabled })
      .toEqual(desktopState);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

it("sizes the ☰ glyph like the menu rows' glyphs", async () => {
  setViewport(390, 844);
  const { container, root } = await renderMenu();
  try {
    const glyph = container.querySelector("[data-slot=menubar-trigger] svg");
    expect(glyph?.classList.contains("size-4")).toBe(true);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

it("owns bare keys on closed menu triggers and open menu items", async () => {
  const { container, root } = await renderMenu();
  try {
    const trigger = container.querySelector<HTMLElement>("[data-slot=menubar-trigger]")!;
    await act(async () => { trigger.focus(); });
    expect(document.querySelector("[role=menu]")).toBeNull();
    expect(keyOwner(document.activeElement)).toBe("popup");
    await openMenu(container, "File");
    const item = menuItem("New Tab");
    await act(async () => { item.focus(); });
    expect(keyOwner(document.activeElement)).toBe("popup");
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

it("Escape closes ☰ and returns focus to it", async () => {
  setViewport(390, 844);
  const { container, root } = await renderMenu();
  try {
    const trigger = container.querySelector("[data-slot=menubar-trigger]") as HTMLElement;
    await openMenu(container, "Menu");
    expect(document.querySelector("[data-slot=menubar-content]")).not.toBeNull();
    await escape();
    expect(document.querySelector("[data-slot=menubar-content]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});
