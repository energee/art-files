// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAdaptivePreviewPreparation } from "../src/useAdaptivePreviewPreparation";

type Options = Parameters<typeof useAdaptivePreviewPreparation>[0];
const KEY = "lolev-preview-usage";
const WEEK = 7 * 24 * 60 * 60 * 1000;
const GAP = 30 * 60 * 1000;
let root: Root;
let container: HTMLDivElement;
let options: Options;
let focused: boolean;
let visibility: DocumentVisibilityState;
let idleCallbacks: Map<number, IdleRequestCallback>;
let idleId: number;
let stopIdle: () => void;

function Harness(props: Options) {
  stopIdle = useAdaptivePreviewPreparation(props);
  return null;
}

async function render(patch: Partial<Options> = {}) {
  options = { ...options, ...patch };
  await act(async () => { root.render(createElement(Harness, options)); });
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function runIdle() {
  const callbacks = [...idleCallbacks.values()];
  idleCallbacks.clear();
  await act(async () => {
    for (const callback of callbacks) callback({ didTimeout: false, timeRemaining: () => 50 });
  });
}

function seed(mode: "flat" | "can" | "pack" = "pack", visits = 3, age = 0) {
  const lastUsed = Date.now() - age;
  localStorage.setItem(KEY, JSON.stringify({ mode, visits, lastUsed, lastCounted: lastUsed }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
  localStorage.clear();
  focused = true;
  visibility = "visible";
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  idleCallbacks = new Map();
  idleId = 0;
  vi.stubGlobal("requestIdleCallback", vi.fn((callback: IdleRequestCallback) => {
    idleCallbacks.set(++idleId, callback);
    return idleId;
  }));
  vi.stubGlobal("cancelIdleCallback", vi.fn((id: number) => idleCallbacks.delete(id)));
  options = { active: true, ready: true, mode: null, revision: {}, prepare: vi.fn(), cancel: vi.fn() };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([0, 1])("leaves an operator with %i visits cold without rereading on later input", async (visits) => {
  if (visits) seed("can", visits);
  const read = vi.spyOn(localStorage, "getItem");
  await render();
  await advance(1500);
  await runIdle();
  expect(options.prepare).not.toHaveBeenCalled();
  expect(read.mock.calls.filter(([key]) => key === KEY)).toHaveLength(1);
  await act(async () => { document.dispatchEvent(new Event("input", { bubbles: true })); });
  await render({ revision: {} });
  await advance(5000);
  await runIdle();
  expect(options.prepare).not.toHaveBeenCalled();
  expect(read.mock.calls.filter(([key]) => key === KEY)).toHaveLength(1);
});

it("does not prepare again after an explicit entry has already parked the scene", async () => {
  seed();
  await render();
  await advance(1500);
  const stale = [...idleCallbacks.values()][0];
  await render({ mode: "can" });
  await render({ mode: null });
  await act(async () => { stale({ didTimeout: false, timeRemaining: () => 50 }); });
  await advance(5000);
  await runIdle();
  expect(options.prepare).not.toHaveBeenCalled();
});

it.each(["flat", "can", "pack"] as const)("prepares the last preferred %s once, only after readiness and idle", async (mode) => {
  seed(mode);
  await render({ ready: false });
  await advance(5000);
  expect(idleCallbacks.size).toBe(0);
  await render({ ready: true });
  await advance(1499);
  expect(idleCallbacks.size).toBe(0);
  await advance(1);
  expect(options.prepare).not.toHaveBeenCalled();
  await runIdle();
  expect(options.prepare).toHaveBeenCalledExactlyOnceWith(mode);
  await render({ revision: {} });
  await advance(5000);
  await runIdle();
  expect(options.prepare).toHaveBeenCalledTimes(1);
});

it("waits for the browser document to finish loading", async () => {
  seed();
  const ready = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
  await render();
  await advance(1500);
  await runIdle();
  expect(options.prepare).not.toHaveBeenCalled();
  ready.mockReturnValue("complete");
  await act(async () => { document.dispatchEvent(new Event("readystatechange")); });
  await advance(1500);
  await runIdle();
  expect(options.prepare).toHaveBeenCalledExactlyOnceWith("pack");
});

it("uses a later task on WebKit without requestIdleCallback", async () => {
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.stubGlobal("cancelIdleCallback", undefined);
  seed("flat");
  await render();
  await advance(1749);
  expect(options.prepare).not.toHaveBeenCalled();
  await advance(1);
  expect(options.prepare).toHaveBeenCalledExactlyOnceWith("flat");
});

it.each(["hidden", "background", "inactive", "blocked/loading"])("does not start in a %s document", async (state) => {
  seed();
  if (state === "hidden") visibility = "hidden";
  if (state === "background") focused = false;
  await render({ active: state !== "inactive", ready: state !== "blocked/loading" });
  await advance(5000);
  await runIdle();
  expect(options.prepare).not.toHaveBeenCalled();
});

it("discards queued idle work on input, document edits and explicit hover/focus", async () => {
  seed();
  await render();
  await advance(1500);
  const stale = [...idleCallbacks.values()][0];
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })); });
  expect(idleCallbacks.size).toBe(0);
  await act(async () => { stale({ didTimeout: false, timeRemaining: () => 50 }); });
  expect(options.prepare).not.toHaveBeenCalled();
  await advance(1500);
  await render({ revision: {} });
  expect(idleCallbacks.size).toBe(0);
  await advance(1500);
  stopIdle();
  await runIdle();
  expect(options.prepare).not.toHaveBeenCalled();
});

it.each(["input", "visibility", "blur", "tab", "edit"])("cancels active speculative preparation on %s", async (event) => {
  seed();
  await render();
  await advance(1500);
  await runIdle();
  expect(options.prepare).toHaveBeenCalledTimes(1);
  vi.mocked(options.cancel).mockClear();
  if (event === "input") {
    await act(async () => { document.dispatchEvent(new Event("input", { bubbles: true })); });
  } else if (event === "visibility") {
    visibility = "hidden";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  } else if (event === "blur") {
    focused = false;
    await act(async () => { window.dispatchEvent(new Event("blur")); });
  } else await render(event === "tab" ? { active: false } : { revision: {} });
  expect(options.cancel).toHaveBeenCalled();
  await advance(5000);
  await runIdle();
  expect(options.prepare).toHaveBeenCalledTimes(1);
});

it("does not prepare underneath an editor field or a dialog", async () => {
  seed();
  const input = document.createElement("input");
  document.body.appendChild(input);
  input.focus();
  try {
    await render();
    await advance(1500);
    await runIdle();
    expect(options.prepare).not.toHaveBeenCalled();
  } finally { input.remove(); }
  const dialog = document.createElement("div");
  dialog.dataset.slot = "dialog-content";
  document.body.appendChild(dialog);
  try {
    await render({ revision: {} });
    await advance(1500);
    await runIdle();
    expect(options.prepare).not.toHaveBeenCalled();
  } finally { dialog.remove(); }
});

it("learns only sustained, separated visits and remembers the last 3D subject", async () => {
  await render({ mode: "flat" });
  await advance(9999);
  await render({ mode: null });
  expect(localStorage.getItem(KEY)).toBeNull();
  await render({ mode: "flat" });
  await advance(10_000);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ visits: 1, mode: "flat" });
  await render({ mode: "can" });
  await advance(10_000);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ visits: 1, mode: "can" });
  await render({ mode: null });
  await advance(GAP);
  await render({ mode: "can" });
  await advance(10_000);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ visits: 2, mode: "can" });
  await render({ mode: null });
  await advance(GAP);
  await render({ mode: "pack" });
  await advance(10_000);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ visits: 3, mode: "pack" });
});

it("does not learn background dwell time", async () => {
  await render({ mode: "can" });
  await advance(5000);
  visibility = "hidden";
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await advance(20_000);
  expect(localStorage.getItem(KEY)).toBeNull();
  visibility = "visible";
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await advance(9999);
  expect(localStorage.getItem(KEY)).toBeNull();
  await advance(1);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ visits: 1 });
});

it.each(["decayed", "corrupt", "future", "unavailable"])("keeps explicit entry cold when the hint is %s", async (state) => {
  seed("pack", 3, state === "decayed" ? WEEK : 0);
  if (state === "corrupt") localStorage.setItem(KEY, "not json");
  if (state === "future") seed("can", 3, -WEEK);
  if (state === "unavailable") vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  await render();
  await advance(1500);
  await runIdle();
  expect(options.prepare).not.toHaveBeenCalled();
});
