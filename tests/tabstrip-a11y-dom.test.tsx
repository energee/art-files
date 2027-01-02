// tabstrip-a11y-dom.test.tsx — the shell's tab strip is a real tablist
// (#404): each document tab carries role="tab" and aria-selected, so a
// screen reader announces which tab is active, shows a focus ring when
// reached by keyboard, and keeps keyboard focus on the selected tab after an
// Enter/Space switch, + or close re-hosts the strip, and bare Left/Right move
// focus between tabs. DocumentEditor is stubbed: it hands the shell a slot
// for the strip (the real tabStripHost contract) and exposes onNewTab and
// the active tab's onMeta.
// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentMeta } from "../src/App";

const mocks = vi.hoisted(() => ({
  newTab: null as null | (() => void),
  onMeta: null as null | ((meta: DocumentMeta) => void),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));
vi.mock("../src/components/DesktopUpdater", () => ({ DesktopUpdater: () => null }));
vi.mock("../src/App", () => ({
  DocumentEditor: ({ active, tabStripHost, onNewTab, onMeta }: {
    active: boolean; tabStripHost: (el: HTMLDivElement | null) => void; onNewTab: () => void;
    onMeta: (meta: DocumentMeta) => void;
  }) => {
    if (active) { mocks.newTab = onNewTab; mocks.onMeta = onMeta; }
    useEffect(() => {
      if (!active) return;
      const slot = document.createElement("div");
      document.body.appendChild(slot);
      tabStripHost(slot);
      return () => { tabStripHost(null); slot.remove(); };
    }, [active, tabStripHost]);
    return null;
  },
}));

const { default: TabsShell } = await import("../src/TabsShell");

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(createElement(TabsShell)); });
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')];
const closeButtons = () => [...document.querySelectorAll<HTMLElement>('[role="tab"] + button')];
/** Focus `el` and press `key` on it; returns the event. */
const pressOn = (el: HTMLElement, key: string) => {
  el.focus();
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
};

// ARIA lets a tablist own tabs only (Lighthouse aria-required-children,
// #615): each × stays a mouse target but is hidden from assistive tech and
// the Tab order. Delete on a focused tab, or File → Close Tab, closes it.
it("keeps every × out of the tablist's accessibility tree and Tab order", async () => {
  await act(async () => { mocks.newTab?.(); });
  expect(closeButtons()).toHaveLength(2);
  for (const close of closeButtons()) {
    expect(close.getAttribute("aria-hidden")).toBe("true");
    expect(close.tabIndex).toBe(-1);
  }
});

it("renders the strip as a tablist with one selected tab", async () => {
  expect(document.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBeTruthy();
  expect(tabs()).toHaveLength(1);
  expect(tabs()[0].getAttribute("aria-selected")).toBe("true");

  await act(async () => { mocks.newTab?.(); });

  // The new tab is active; the first is still a tab but no longer selected.
  expect(tabs().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true"]);
});

it("connects each tab to its document panel", async () => {
  await act(async () => { mocks.newTab?.(); });
  for (const tab of tabs()) {
    const panel = document.getElementById(tab.getAttribute("aria-controls")!);
    expect(panel?.getAttribute("role")).toBe("tabpanel");
    expect(panel?.getAttribute("aria-labelledby")).toBe(tab.id);
  }
});

it.each([{ isComposing: true }, { keyCode: 229 }])("does not close or move tabs during IME composition (%j)", async (init) => {
  await act(async () => { mocks.newTab?.(); });
  const selected = tabs()[1];
  for (const key of ["Delete", "Backspace", "ArrowLeft", "Home"]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    await act(async () => { selected.focus(); selected.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(selected);
    expect(tabs()).toHaveLength(2);
  }
});
it("gives each tab a keyboard focus ring", () => {
  expect(tabs()).toHaveLength(1);
  expect(tabs()[0].className).toContain("focus-visible:ring-2");
});

it("keeps keyboard focus on the strip when Enter switches tabs", async () => {
  await act(async () => { mocks.newTab?.(); });
  const first = tabs()[0];
  first.focus();
  // A keyboard activation is a click with detail 0 — what .click() sends.
  await act(async () => { first.click(); });

  // Switching re-hosts the strip in the new editor's slot; focus follows
  // the newly selected tab instead of dropping to <body>.
  expect(document.activeElement).toBe(tabs()[0]);
  expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
});

it("leaves focus alone when a mouse click switches tabs", async () => {
  await act(async () => { mocks.newTab?.(); });
  await act(async () => {
    tabs()[0].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
  // No forced focus: the arrows go back to nudging the canvas.
  expect(document.activeElement?.getAttribute("role")).not.toBe("tab");
});

it("lets go of focus when the mouse clicks the already-active tab", async () => {
  // Chromium focuses a button on mouse click; nothing re-hosts for the
  // active tab, so the click itself must release focus for the arrows.
  tabs()[0].focus();
  await act(async () => {
    tabs()[0].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(document.activeElement?.getAttribute("role")).not.toBe("tab");
});

it("moves focus between tabs with Left/Right, wrapping, without switching", async () => {
  await act(async () => { mocks.newTab?.(); });
  const press = (key: string) => act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
  tabs()[0].focus();
  await press("ArrowRight");
  expect(document.activeElement).toBe(tabs()[1]);
  await press("ArrowRight");
  expect(document.activeElement).toBe(tabs()[0]);
  await press("ArrowLeft");
  expect(document.activeElement).toBe(tabs()[1]);
  // Focus only: the second tab (from New Tab) is still the selected one.
  expect(tabs().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true"]);
  // A modified arrow (⌘← is "go back") is not the strip's to take.
  const modified = new KeyboardEvent("keydown", { key: "ArrowRight", metaKey: true, bubbles: true, cancelable: true });
  await act(async () => { document.activeElement?.dispatchEvent(modified); });
  expect(document.activeElement).toBe(tabs()[1]);
  expect(modified.defaultPrevented).toBe(false);
});

it("has one keyboard stop, moves it with Home and End, and resets on leaving the strip", async () => {
  await act(async () => { mocks.newTab?.(); });
  await act(async () => { mocks.newTab?.(); });
  const stops = () => tabs().filter(tab => tab.tabIndex === 0);
  expect(stops()).toEqual([tabs()[2]]);
  await act(async () => { pressOn(tabs()[2], "Home"); });
  expect(document.activeElement).toBe(tabs()[0]);
  expect(stops()).toEqual([tabs()[0]]);
  expect(tabs()[2].getAttribute("aria-selected")).toBe("true");
  await act(async () => { pressOn(tabs()[0], "End"); });
  expect(document.activeElement).toBe(tabs()[2]);
  await act(async () => { pressOn(tabs()[2], "ArrowLeft"); });
  expect(stops()).toEqual([tabs()[1]]);
  await act(async () => { document.querySelector<HTMLElement>('[aria-label="New tab"]')!.focus(); });
  expect(stops()).toEqual([tabs()[2]]);
});

it("keeps keyboard focus on the strip when Enter on + adds a tab", async () => {
  const plus = document.querySelector<HTMLElement>('[aria-label="New tab"]')!;
  plus.focus();
  await act(async () => { plus.click(); });
  // The new tab is selected and the strip re-hosted; focus follows it.
  expect(tabs()).toHaveLength(2);
  expect(document.activeElement).toBe(tabs()[1]);
});

it("refocuses the strip once the unsaved-close dialog is cancelled", async () => {
  await act(async () => { mocks.newTab?.(); });
  await act(async () => {
    mocks.onMeta?.({ title: "Draft", dirty: true, edited: true, masterUnsaved: false, filePath: null });
  });
  expect(tabs()[1].getAttribute("aria-label")).toBe("Draft (unsaved changes)");
  await act(async () => { pressOn(tabs()[1], "Delete"); });
  const cancel = [...document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"] button')]
    .find((b) => b.textContent === "Cancel")!;
  await act(async () => { cancel.click(); });
  // The tab stays, and focus lands on it rather than a detached ×.
  await vi.waitFor(() => expect(document.activeElement).toBe(tabs()[1]));
  expect(tabs()).toHaveLength(2);
});

it("closes the focused tab with Delete and keeps keyboard focus on the strip", async () => {
  await act(async () => { mocks.newTab?.(); });
  await act(async () => { mocks.newTab?.(); });
  // Close the active (last) tab: its left neighbour takes over and the
  // strip re-hosts in that editor's slot.
  const del = pressOn(tabs()[2], "Delete");
  await act(async () => {});
  // Taken by the strip, so the editor's Delete (remove layer) never sees it.
  expect(del.defaultPrevented).toBe(true);
  expect(tabs()).toHaveLength(2);
  expect(document.activeElement).toBe(tabs()[1]);
  // Close an inactive tab: nothing re-hosts, but it is gone. Focus goes
  // to the tab that took its place, not back to the selected one.
  await act(async () => { mocks.newTab?.(); });
  await act(async () => { pressOn(tabs()[0], "Backspace"); });
  expect(tabs()).toHaveLength(2);
  expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(tabs()[0]);
});

// #424: a hover-only × is invisible to touch and to anyone who hasn't found
// it. The active tab shows its × dimmed at rest; inactive tabs keep it for
// hover so the strip doesn't fill with ×s.
it("shows the active tab's close button without hover", async () => {
  await act(async () => { mocks.newTab?.(); });
  const closeBtns = closeButtons();
  expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
  expect(closeBtns[1].classList.contains("opacity-0")).toBe(false);
  expect(closeBtns[1].classList.contains("opacity-40")).toBe(true);
  expect(closeBtns[0].classList.contains("opacity-0")).toBe(true);
  // the hidden × must not catch a tap meant to switch to that tab
  expect(closeBtns[0].classList.contains("pointer-events-none")).toBe(true);
  expect(closeBtns[1].classList.contains("pointer-events-none")).toBe(false);
});

it("gives a × that takes taps a 44px box on touch, and leaves an inactive tab's × alone", async () => {
  await act(async () => { mocks.newTab?.(); });
  const [inactive, active] = closeButtons(); // the new tab is active
  expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
  expect(active.className).toContain("touch:size-tap");
  expect(active.className).toContain("touch:after:hidden");
  expect(inactive.className).not.toContain("touch:size-tap");
  expect(inactive.className).toContain("pointer-events-none opacity-0");
  expect(inactive.className).toContain("touch:pointer-events-none");
});

it("on touch, an inactive unsaved tab's • takes no taps; once active its control shows the × beside the •", async () => {
  await act(async () => { mocks.newTab?.(); });
  await act(async () => {
    mocks.onMeta?.({ title: "Draft", dirty: true, edited: true, masterUnsaved: false, filePath: null });
  });
  await act(async () => { mocks.newTab?.(); }); // the unsaved Draft is now inactive
  const draft = () => closeButtons()[1];
  expect(tabs()[1].getAttribute("aria-selected")).toBe("false");
  expect(draft().className).toContain("touch:pointer-events-none");
  expect(draft().className).not.toContain("touch:size-tap");
  expect(draft().querySelector("svg")!.getAttribute("class")).not.toContain("touch:block");
  // a tap on the chip's title switches to the tab
  await act(async () => { tabs()[1].click(); });
  expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
  expect(draft().className).toContain("touch:size-tap");
  expect(draft().className).not.toContain("touch:pointer-events-none");
  expect(draft().querySelector("svg")!.getAttribute("class")).toContain("touch:block");
  expect(draft().querySelector("span")!.className).not.toContain("touch:hidden");
});

// On touch an inactive tab's control takes no taps, so a tap on its spot
// (or the chip's padding) lands on the chip itself, which switches to it.
it("a tap on an inactive tab's chip, off its title, switches to it and closes nothing", async () => {
  await act(async () => { mocks.newTab?.(); });
  expect(tabs()[0].getAttribute("aria-selected")).toBe("false");
  await act(async () => { tabs()[0].parentElement!.click(); });
  expect(tabs()).toHaveLength(2);
  expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
});

it("names the platform's New Tab shortcut on the + button", () => {
  // happy-dom's user agent is not a Mac's.
  expect(document.querySelector('[aria-label="New tab"]')?.getAttribute("title")).toBe("New tab (Ctrl+N)");
});
