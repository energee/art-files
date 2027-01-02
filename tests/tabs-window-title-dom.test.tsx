// tabs-window-title-dom.test.tsx — the desktop window title follows the active
// tab. A fresh tab starts with the UI language's "Untitled", and when its
// title changes twice in a row the set_title IPCs must apply in order: a
// slower first one must not land last and leave the stale title up.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { setLanguage } from "../src/i18n";

const ipc = vi.hoisted(() => ({
  applied: [] as string[],
  /** Hold the first set_title until the editor has reported its next title. */
  firstWrite: null as Promise<void> | null,
  started: false,
  report: (_title: string) => {},
}));

const { clearMocks, mockIPC, mockWindows } = await import("@tauri-apps/api/mocks");
mockWindows("main");
mockIPC(async (cmd, args) => {
  if (cmd !== "plugin:window|set_title") return null;
  const { value } = args as { value: string };
  const held = ipc.firstWrite;
  ipc.firstWrite = null;
  ipc.started = true;
  await held;
  ipc.applied.push(value);
  return null;
}, { shouldMockEvents: true });
(globalThis as { isTauri?: boolean }).isTauri = true; // what isTauri() reads
vi.mock("../src/components/DesktopUpdater", () => ({ DesktopUpdater: () => null }));
vi.mock("../src/App", async () => {
  const { createElement: h, useEffect } = await import("react");
  return {
    DocumentEditor: (props: { active: boolean; tabStripHost: (el: HTMLDivElement | null) => void; onMeta: (meta: object) => void }) => {
      useEffect(() => {
        ipc.report = (title: string) => props.onMeta({
          title, dirty: false, edited: false, masterUnsaved: false, filePath: null,
        });
      }, []); // eslint-disable-line react-hooks/exhaustive-deps -- report once, like the editor's first meta
      return props.active ? h("div", { ref: props.tabStripHost }) : null;
    },
  };
});

const { default: TabsShell } = await import("../src/TabsShell");

afterEach(async () => {
  ipc.applied.length = 0;
  ipc.firstWrite = null;
  ipc.started = false;
  await setLanguage("system");
});
afterAll(() => { clearMocks(); delete (globalThis as { isTauri?: boolean }).isTauri; });

/** Mount, report the editor's title, and await the applied desktop title. */
async function boot(title: string, beforeReport?: () => Promise<void>, afterReport?: () => void) {
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => { root.render(createElement(TabsShell)); });
    await beforeReport?.();
    await act(async () => { ipc.report(title); afterReport?.(); });
    await vi.waitFor(() => expect(ipc.applied.at(-1)).toBe(title));
  } finally {
    await act(async () => { root.unmount(); });
  }
}

it("applies window titles in the order the tab's title changed", async () => {
  let release!: () => void;
  ipc.firstWrite = new Promise<void>((resolve) => { release = resolve; });
  await boot("Sem título", () => vi.waitFor(() => expect(ipc.started).toBe(true)), () => {
    expect(ipc.applied).toEqual([]);
    release();
  });
  expect(ipc.applied).toEqual(["Untitled", "Sem título"]);
});

it("titles a fresh tab in the UI language from the start", async () => {
  await setLanguage("pt");
  await boot("Sem título");
  expect(ipc.applied).toEqual(["Sem título"]);
});
