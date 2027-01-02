// history.test.ts — the undo/redo stack transitions behind useHistory, and
// the hook's step grouping (mounted through react-dom/client + act).
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jumped, pushed, redone, resetTo, undone, useHistory, type Stacks } from "../src/history";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("history stacks", () => {
  it("undo returns the previous value and redo puts it back", () => {
    let s = pushed(resetTo("a"), "b", false);
    s = pushed(s, "c", false);
    s = undone(s);
    expect(s.present).toBe("b");
    s = undone(s);
    expect(s.present).toBe("a");
    expect(undone(s).present).toBe("a"); // nothing left to undo
    s = redone(redone(s));
    expect(s.present).toBe("c");
    expect(redone(s).present).toBe("c"); // nothing left to redo
  });

  it("coalesced edits collapse into one undo step", () => {
    let s: Stacks<number> = resetTo(0);
    for (let i = 1; i <= 20; i++) s = pushed(s, i, i > 1);
    expect(s.present).toBe(20);
    expect(undone(s).present).toBe(0);
  });

  it("a new edit clears the redo stack", () => {
    let s = undone(pushed(resetTo("a"), "b", false));
    s = pushed(s, "c", false);
    expect(s.future).toEqual([]);
    expect(undone(s).present).toBe("a");
  });

  it("jumps backward and forward without losing intermediate redo states or object identities", () => {
    const values = ["a", "b", "c", "d", "e"].map(name => ({ name }));
    let s = resetTo(values[0]);
    for (const value of values.slice(1)) s = pushed(s, value, false);
    s = jumped(s, 1);
    expect(s.present).toBe(values[1]);
    expect(s.future).toEqual(values.slice(2));
    s = redone(s);
    expect(s.present).toBe(values[2]);
    s = jumped(s, 4);
    expect(s.present).toBe(values[4]);
    expect(undone(s).present).toBe(values[3]);
    expect(jumped(s, 0).present).toBe(values[0]);
  });

  it("retains only bounded reachable entries through jumps and a new branch", () => {
    let s = resetTo(0);
    for (let i = 1; i <= 150; i++) s = pushed(s, i, false);
    expect(s.past[0]).toBe(50);
    expect(s.past).toHaveLength(100);
    s = jumped(s, 10);
    expect(s.present).toBe(60);
    s = pushed(s, 200, false);
    expect(s.future).toEqual([]);
    expect(undone(s).present).toBe(60);
    expect(jumped(s, 0).present).toBe(50);
  });

  it("leaves invalid and already selected indices untouched", () => {
    const s = pushed(resetTo("a"), "b", false);
    for (const index of [-1, 2, 0.5, NaN, Infinity, 1]) expect(jumped(s, index)).toBe(s);
  });

  it("ignores a no-op set", () => {
    const s = resetTo("a");
    expect(pushed(s, "a", false)).toBe(s);
  });

  it("resets both stacks at a new project boundary", () => {
    expect(resetTo("new")).toEqual({ past: [], present: "new", future: [] });
  });
});

describe("useHistory step grouping", () => {
  // Pin the clock so every edit lands inside the 500 ms window; without the
  // fix the first case folds, so it fails rather than passing on slow runs.
  beforeEach(() => {
    let clock = 10_000;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 10));
  });
  afterEach(() => vi.restoreAllMocks());

  // Mounts the hook and hands back a live handle to its latest render.
  function mount() {
    const h: { current: ReturnType<typeof useHistory<string>> | null } = { current: null };
    function Probe() {
      h.current = useHistory("a");
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    return { h, unmount: () => act(() => root.unmount()) };
  }

  it("an unkeyed edit right after a field session opens its own step", () => {
    const { h, unmount } = mount();
    act(() => h.current!.set("b", "field-name")); // field commit
    act(() => h.current!.set("c")); // unrelated click, inside the 500 ms window
    act(() => h.current!.undo());
    expect(h.current!.value).toBe("b"); // only the click is undone
    act(() => h.current!.undo());
    expect(h.current!.value).toBe("a");
    unmount();
  });

  it("a jump ends a keyed group, so a new edit cannot overwrite the selected state", () => {
    const { h, unmount } = mount();
    act(() => h.current!.set("b", "field"));
    act(() => h.current!.set("bb", "field"));
    act(() => h.current!.set("c", false));
    act(() => h.current!.jump(1));
    expect(h.current!.value).toBe("bb");
    expect(h.current!.ownsStep("field")).toBe(false);
    act(() => h.current!.set("branch", "field"));
    expect(h.current!.canRedo).toBe(false);
    act(() => h.current!.undo());
    expect(h.current!.value).toBe("bb");
    act(() => h.current!.redo());
    expect(h.current!.value).toBe("branch");
    unmount();
  });

  it("unkeyed edits inside the window still coalesce", () => {
    const { h, unmount } = mount();
    act(() => h.current!.set("b"));
    act(() => h.current!.set("c"));
    act(() => h.current!.undo());
    expect(h.current!.value).toBe("a");
    unmount();
  });
});
