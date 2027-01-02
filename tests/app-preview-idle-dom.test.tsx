// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_RENDER } from "../src/settings";
import type * as Masters from "../src/masters";
import { starterMaster } from "../src/model/starterLayers";

const scene = vi.hoisted(() => ({ created: vi.fn(), pause: vi.fn(() => true), dispose: vi.fn() }));
const textures = vi.hoisted(() => vi.fn(() => ({})));
vi.mock("../src/three/canScene", () => ({
  preloadCanAssets: async () => {},
  CanScene: class {
    constructor() { scene.created(); }
    pause = scene.pause;
    dispose = scene.dispose;
    applyTextures() {} beginArtwork() {} setZoom() {} setPan() {} resize() {} setMode() {}
    setCurve() {} setLight() {} setLabelOptions() {}
  },
}));
vi.mock("../src/three/labelTextures", () => ({ buildLabelTextures: textures, releaseLabelTextures: vi.fn() }));
vi.mock("../src/three/previewAssets", () => ({ startPreviewAssets: vi.fn() }));
vi.mock("../src/components/PreviewCompare", () => ({
  SNAP_PT: 6, PreviewCompare: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("../src/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("../src/masters", async (importOriginal) => {
  const original = await importOriginal<typeof Masters>();
  return { ...original, resolveDefaultMaster: async () => ({ master: starterMaster(), assets: {} }) };
});
vi.mock("../src/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));
import { DocumentEditor } from "../src/App";

it("prepares behind 2D, promotes the same scene on keyboard entry and cancels on input", async () => {
  // Exercise the scene lifecycle without depending on the test runner's
  // dynamic-module transform completing between fake-timer tasks.
  await import("../src/components/CanView");
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const now = Date.now();
  localStorage.setItem("lolev-preview-usage", JSON.stringify({ mode: "pack", visits: 3, lastUsed: now, lastCounted: now }));
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(createElement(DocumentEditor, {
        active: true, fileToOpen: null, onOpenSettled: vi.fn(), onMeta: vi.fn(),
        saveSlot: { current: null }, render: { ...DEFAULT_RENDER }, onRenderChange: vi.fn(),
        onOpenProject: vi.fn(), onNewTab: vi.fn(), onCloseTab: vi.fn(),
        onCheckForUpdates: vi.fn(), tabStripHost: vi.fn(),
      }));
    });
    expect(scene.created).not.toHaveBeenCalled();
    // Resolve source assembly first; adaptive work must wait for that commit.
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1750); });
    // Dynamic import and sustained-intent delay are separate from readiness.
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(scene.created).toHaveBeenCalledTimes(1);
    expect(textures).toHaveBeenCalledTimes(1);
    const region = container.querySelector('[role="region"]');
    expect(region).not.toBeNull();
    expect(region!.closest("[inert]")).not.toBeNull();
    await act(async () => { document.body.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(scene.pause).toHaveBeenCalledTimes(1);
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "4", bubbles: true }));
    });
    expect(container.querySelector('[role="region"]')).toBe(region);
    expect(region!.closest("[inert]")).toBeNull();
    expect(scene.created).toHaveBeenCalledTimes(1);
    expect(textures).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    localStorage.removeItem("lolev-preview-usage");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
