// tabs-browser-open-dom.test.tsx — File → Open Label… in the browser, where a
// picked file is a handle with no path. Picking a file a tab already holds
// focuses that tab: two tabs on one file would overwrite each other unasked,
// since the browser has no changed-on-disk check (#695). The editor is stubbed
// and reports each tab's bound handle through its slot.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentMeta, FileToOpen } from "../src/App";

type Handle = { name: string; isSameEntry: (other: Handle) => Promise<boolean> };
const mocks = vi.hoisted(() => ({
  /** Latest props each stub editor rendered with, by mount order. */
  editors: [] as Array<{
    active: boolean; fileToOpen: FileToOpen | null; onOpenProject: () => void; onOpenPackage: () => void; onNewTab: () => void;
    onMeta: (meta: DocumentMeta) => void;
    fileHandleSlot: { current: (() => Handle) | null };
  }>,
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));
vi.mock("../src/components/DesktopUpdater", () => ({ DesktopUpdater: () => null }));
vi.mock("../src/App", async () => {
  const { useRef } = await import("react");
  return {
    DocumentEditor: (props: (typeof mocks.editors)[number]) => {
      const slot = useRef(-1);
      if (slot.current < 0) slot.current = mocks.editors.push(props) - 1;
      else mocks.editors[slot.current] = props;
      return null;
    },
  };
});
const { default: TabsShell } = await import("../src/TabsShell");

const entries = new WeakMap<Handle, string>();
const handle = (name: string, entry = name): Handle => {
  const self: Handle = { name, isSameEntry: async (other) => entries.get(other) === entry };
  entries.set(self, entry);
  return self;
};
const touched: DocumentMeta = { title: "A", dirty: false, edited: true, masterUnsaved: false, filePath: null };

let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  mocks.editors.length = 0;
  localStorage.clear();
  container = document.createElement("div");
  root = createRoot(container);
  await act(async () => { root.render(createElement(TabsShell)); });
  // Tab one holds a.label; tab two is a fresh tab in front of it.
  mocks.editors[0].fileHandleSlot.current = () => handle("a.label");
  await act(async () => { mocks.editors[0].onMeta(touched); });
  await act(async () => { mocks.editors[0].onNewTab(); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pick = (name: string, entry = name) => act(async () => {
  vi.stubGlobal("showOpenFilePicker", async () => [handle(name, entry)]);
  mocks.editors[1].onOpenProject();
});

it("picking a file a tab already holds focuses that tab", async () => {
  await pick("a.label");
  await vi.waitFor(() => expect(mocks.editors.map((e) => e.active)).toEqual([true, false]));
  expect(mocks.editors.map((e) => e.fileToOpen)).toEqual([null, null]);
});

it("picking a file again while it loads focuses the pending tab", async () => {
  await pick("b.label");
  await vi.waitFor(() => expect(mocks.editors[1].fileToOpen).toMatchObject({ handle: { name: "b.label" } }));
  await act(async () => { mocks.editors[1].onNewTab(); });
  await pick("b.label");
  await vi.waitFor(() => expect(mocks.editors.map((e) => e.active)).toEqual([false, true, false]));
  expect(mocks.editors[2].fileToOpen).toBeNull();
});

it("opens a distinct file with the same basename rather than focusing the old file", async () => {
  await pick("a.label", "/another-folder/a.label");
  expect(mocks.editors.map((e) => e.active)).toEqual([false, true]);
  await vi.waitFor(() => expect(mocks.editors[1].fileToOpen).toMatchObject({ handle: { name: "a.label" } }));
});

it("picking any other file opens it", async () => {
  await pick("b.label");
  await vi.waitFor(() => expect(mocks.editors[1].fileToOpen).toMatchObject({ handle: { name: "b.label" } }));
});

it("opens a portable ZIP with its dedicated browser picker and never deduplicates against a writable label handle", async () => {
  const packageHandle = handle("portable.zip", "a.label");
  const picker = vi.fn().mockResolvedValue([packageHandle]);
  vi.stubGlobal("showOpenFilePicker", picker);
  await act(async () => mocks.editors[1].onOpenPackage());
  expect(picker).toHaveBeenCalledWith({ types: [{ description: "Portable project ZIP", accept: { "application/zip": [".zip"] } }] });
  expect(mocks.editors[1].fileToOpen).toMatchObject({ handle: packageHandle, portable: true });
  expect(mocks.editors[0].active).toBe(false);
});

it("uses the ZIP input fallback, retaining explicit package validation even for an unfiltered file", async () => {
  const click = vi.spyOn(HTMLInputElement.prototype, "click");
  await act(async () => mocks.editors[1].onOpenPackage());
  const input = container.querySelector('input[accept=".zip"]') as HTMLInputElement;
  expect(click).toHaveBeenCalled();
  expect(click.mock.instances.at(-1)).toBe(input);
  const file = new File(["not a portable ZIP"], "wrong.label");
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(mocks.editors[1].fileToOpen).toMatchObject({ file, portable: true });
});

it("routes dropped portable ZIPs through document opening instead of treating them as artwork", async () => {
  const file = new File(["portable bytes"], "Portable.ZIP");
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [file] } });
  await act(async () => window.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(mocks.editors[1].fileToOpen).toMatchObject({ file });
});

const realMatchMedia = window.matchMedia.bind(window);
/** A finger is the primary pointer: (pointer: coarse) matches. */
const coarse = () => vi.spyOn(window, "matchMedia").mockImplementation(
  (q: string) => realMatchMedia(q === "(pointer: coarse)" ? "(min-width: 0px)" : q));
const fallback = () => container.querySelector('input[type="file"]') as HTMLInputElement;

it("with a mouse the Open Label fallback asks for a .label", () => {
  expect(fallback().getAttribute("accept")).toBe(".label");
});

it("on a touch screen the Open Label fallback lists every file", async () => {
  coarse();
  await act(async () => { root.render(createElement(TabsShell)); });
  expect(fallback().hasAttribute("accept")).toBe(false);
});
