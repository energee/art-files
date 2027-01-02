// tabs-close-draft-dom.test.tsx — closing the window (red button, ⌘Q) commits
// a focused field's draft before the shell decides whether anything is
// unsaved, so typing in a ChoiceBox can't vanish with no prompt (#684). The
// sweep after a quit's export wait commits it too (#777).
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { Window } from "@tauri-apps/api/window";
import { notify } from "../src/notify";

const ipc = vi.hoisted(() => ({ destroyed: 0 }));
const { clearMocks, mockIPC, mockWindows } = await import("@tauri-apps/api/mocks");
mockWindows("main");
mockIPC(async (cmd) => {
  if (cmd === "plugin:window|destroy") ipc.destroyed++;
  return null;
}, { shouldMockEvents: true });
(globalThis as { isTauri?: boolean }).isTauri = true; // what isTauri() reads
vi.mock("../src/components/DesktopUpdater", () => ({ DesktopUpdater: () => null }));
vi.mock("../src/App", async () => {
  const { createElement: h } = await import("react");
  return {
    DocumentEditor: (props: { active: boolean; tabStripHost: (el: HTMLDivElement | null) => void; onMeta: (meta: object) => void }) =>
      props.active ? h("div", { ref: props.tabStripHost }, h("input", {
        "data-draft": "",
        onBlur: () => props.onMeta({ title: "Beer", dirty: true, edited: true, masterUnsaved: false, filePath: null }),
      })) : null,
  };
});
const { emit } = await import("@tauri-apps/api/event");
const { default: TabsShell } = await import("../src/TabsShell");
const { exportBegan, exportEnded } = await import("../src/exportsRunning");

let root: Root;
let host: HTMLDivElement;
let closeListener: Promise<UnlistenFn> | undefined;
const subscribe = Window.prototype.onCloseRequested;
vi.spyOn(Window.prototype, "onCloseRequested").mockImplementation(function (this: Window, handler) {
  closeListener = subscribe.call(this, handler);
  return closeListener;
});
beforeEach(async () => {
  closeListener = undefined;
  ipc.destroyed = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(TabsShell)); });
  await vi.waitFor(() => expect(closeListener).toBeDefined());
  await closeListener;
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});
afterAll(() => {
  vi.restoreAllMocks();
  clearMocks();
  delete (globalThis as { isTauri?: boolean }).isTauri;
});

it("a window close commits the focused draft, then prompts rather than closing", async () => {
  (host.querySelector("input[data-draft]") as HTMLInputElement).focus();
  await act(async () => { await emit("tauri://close-requested"); });
  await vi.waitFor(() => expect(document.body.textContent).toContain("will be lost"));
  expect(ipc.destroyed).toBe(0);
});

it("a draft typed while a quit waits on an export is committed and prompted for when it ends (#777)", async () => {
  const waiting = vi.spyOn(notify, "warning");
  await act(async () => { exportBegan(); });
  await act(async () => { await emit("tauri://close-requested"); });
  await vi.waitFor(() => expect(waiting).toHaveBeenCalledWith(
    "Closing when the export finishes", expect.any(Object),
  ));
  (host.querySelector("input[data-draft]") as HTMLInputElement).focus();
  await act(async () => { exportEnded(false); });
  await vi.waitFor(() => expect(document.body.textContent).toContain("will be lost"));
  expect(ipc.destroyed).toBe(0);
});
