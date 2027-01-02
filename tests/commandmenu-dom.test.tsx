// @vitest-environment happy-dom
// commandmenu-dom.test.tsx — ⌘K palette rows keep their shortcut hints flush right;
// ⌘K never stacks the palette on top of another modal dialog (#237).
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandMenu, shortcutOf } from "@/components/CommandMenu";

Element.prototype.scrollIntoView ??= () => undefined;

it("renders each shortcut as the command-shortcut slot, so the row's spare check icon steps aside", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(CommandMenu, { actions: [
      { id: "new", label: "New Tab", run: () => undefined, key: "n", mods: "⌘" },
      { id: "plain", label: "Show Guides", run: () => undefined },
    ] }));
  });
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
  });
  // The palette body loads on the first ⌘K (#410).
  await vi.waitFor(() => expect(document.querySelector("[data-slot=command-item]")).not.toBeNull(), { timeout: 5000 });

  // CommandItem appends an invisible (opacity-0) ml-auto CheckIcon that is only
  // display:none when the row has a [data-slot=command-shortcut]. A plain span
  // leaves two auto margins splitting the free space, parking the hint mid-row
  // at an x that depends on the label's length (#133).
  const items = [...document.querySelectorAll("[data-slot=command-item]")];
  const withKey = items.find((el) => el.textContent?.startsWith("New Tab"));
  const shortcut = withKey?.querySelector("[data-slot=command-shortcut]");
  expect(shortcut?.textContent).toBe("Ctrl+N");
  const plain = items.find((el) => el.textContent === "Show Guides");
  expect(plain?.querySelector("[data-slot=command-shortcut]")).toBeNull();

  await act(async () => root.unmount());
  container.remove();
});

describe("⌘K over an open dialog (#237)", () => {
  let root: Root;
  beforeEach(async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(createElement(CommandMenu, { actions: [{ id: "a", label: "Show Guides", run: () => undefined }] }));
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
  });

  const palette = () => document.querySelector("[data-slot=command]");
  const pressK = (target: EventTarget) => act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  });
  /** A focused control inside an open modal dialog's DialogContent. */
  const focusedInDialog = (tag: "button" | "input") => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("data-slot", "dialog-content");
    const el = document.createElement(tag);
    dialog.append(el);
    document.body.append(dialog);
    el.focus();
    return el;
  };

  it("⌘K inside another open dialog does not open the palette over it", async () => {
    await pressK(focusedInDialog("button"));
    expect(palette()).toBeNull();
    // keyOwner reports a field in a dialog as "text"; the dialog still owns ⌘K.
    await pressK(focusedInDialog("input"));
    expect(palette()).toBeNull();
  });

  it.each([{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { altKey: true }, { shiftKey: true }])("does not toggle the palette for repeated, composing or differently modified shortcuts (%j)", async (init) => {
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, ...init }));
    });
    expect(palette()).toBeNull();
    await pressK(document.body);
    await vi.waitFor(() => expect(palette()).not.toBeNull());
    await act(async () => {
      palette()!.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, ...init }));
    });
    expect(palette()).not.toBeNull();
  });

  it("leaves a shortcut already handled by the focused control alone", async () => {
    const field = document.createElement("input");
    field.addEventListener("keydown", event => event.preventDefault());
    document.body.append(field);
    await pressK(field);
    expect(palette()).toBeNull();
  });

  it("Ctrl+K opens the palette with Caps Lock on, when the key reads as an upper-case K (#787)", async () => {
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "K", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(palette()).not.toBeNull(), { timeout: 5000 });
  });

  it("runs the command and reopens with an empty search even if exit motion never finishes", async () => {
    const run = vi.fn();
    await act(async () => root.render(<CommandMenu actions={[{ id: "view-rendered", label: "Rendered", run }]} />));
    await pressK(document.body);
    await vi.waitFor(() => expect(palette()).not.toBeNull());
    const input = palette()!.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Rendered");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe("Rendered");
    const dialog = input.closest('[role="dialog"]')!;
    Object.defineProperty(dialog, "getAnimations", { value: () => [{
      playState: "paused", finished: new Promise(() => {}), effect: { getComputedTiming: () => ({ endTime: 100 }) },
    }] });
    await act(async () => palette()!.querySelector<HTMLElement>('[cmdk-item]')!.click());
    expect(run).toHaveBeenCalledOnce();
    expect(dialog.isConnected).toBe(false);
    await pressK(document.body);
    expect(palette()!.querySelector("input")!.value).toBe("");
  });

  it("finds commands by either platform's shortcut and never runs a disabled match", async () => {
    const run = vi.fn();
    await act(async () => root.render(<CommandMenu actions={[
      { id: "save", label: "Save label", key: "s", mods: "⇧⌘", disabled: true, run },
      { id: "plain", label: "Other action", run: vi.fn() },
    ]} />));
    await pressK(document.body);
    await vi.waitFor(() => expect(palette()).not.toBeNull());
    const input = palette()!.querySelector<HTMLInputElement>("input")!;
    for (const search of ["Ctrl+Shift+S", "⇧⌘S"]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, search);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const match = palette()!.querySelector<HTMLElement>("[cmdk-item]")!;
      expect(match.textContent).toContain("Save label");
      expect(match.getAttribute("aria-disabled")).toBe("true");
      await act(async () => {
        match.click();
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(run).not.toHaveBeenCalled();
      expect(palette()).not.toBeNull();
    }
  });

  it("clears an empty-result search and returns keyboard focus to the search field", async () => {
    const run = vi.fn();
    await act(async () => root.render(<CommandMenu actions={[{ id: "a", label: "Show Guides", run }]} />));
    await pressK(document.body);
    await vi.waitFor(() => expect(palette()).not.toBeNull());
    const input = palette()!.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "not-a-real-command-xyz");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const clear = [...palette()!.querySelectorAll("button")].find(button => button.textContent === "Clear search")!;
    await act(async () => { clear.focus(); clear.click(); });
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(palette()!.querySelector("[cmdk-item]")?.textContent).toContain("Show Guides");
    const close = [...palette()!.querySelectorAll("button")].find(button => button.textContent === "Close")!;
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => {
      close.focus();
      close.dispatchEvent(enter);
      if (!enter.defaultPrevented) close.click();
    });
    expect(run).not.toHaveBeenCalled();
    expect(palette()).toBeNull();
  });

  it("Escape returns focus to the control that opened the palette", async () => {
    const trigger = document.body.appendChild(document.createElement("button"));
    trigger.textContent = "Edit layer";
    await act(async () => { trigger.focus(); });
    await pressK(trigger);
    await vi.waitFor(() => expect(palette()).not.toBeNull());
    const input = palette()!.querySelector<HTMLInputElement>("input")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(palette()).toBeNull();
  });

  it("⌘K opens the palette from the app, and ⌘K inside the palette closes it", async () => {
    await pressK(document.body);
    await vi.waitFor(() => expect(palette()).not.toBeNull(), { timeout: 5000 });
    const input = document.querySelector("[data-slot=command-input]") as HTMLInputElement;
    expect(input.getAttribute("aria-label")).toBe("Search for a command to run...");
    const label = document.getElementById(input.getAttribute("aria-labelledby")!);
    expect(label?.textContent).toBe("Search for a command to run...");
    expect(input.closest('[data-slot="dialog-content"]')).not.toBeNull();
    await pressK(input);
    expect(palette()).toBeNull();
  });
});

it("formats modified shortcuts for both platforms (#320)", () => {
  const cmd = { id: "save", label: "Save As", run: () => {}, key: "s", mods: "⇧⌘" as const };
  expect(shortcutOf(cmd, true)).toBe("⇧⌘S");
  expect(shortcutOf(cmd, false)).toBe("Ctrl+Shift+S");
});

it("lists a command no menu names in the trailing Other group, under its own label", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(CommandMenu, { actions: [
      { id: "variant-new", label: "New Variant", run: () => undefined },
    ] }));
  });
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
  });
  await vi.waitFor(() => expect(document.querySelector("[data-slot=command-item]")).not.toBeNull(), { timeout: 5000 });
  const group = document.querySelector("[data-slot=command-group]")!;
  expect(group.querySelector("[cmdk-group-heading]")?.textContent).toBe("Other");
  expect(group.querySelector("[data-slot=command-item]")?.textContent).toBe("New Variant");
  await act(async () => root.unmount());
  container.remove();
});
