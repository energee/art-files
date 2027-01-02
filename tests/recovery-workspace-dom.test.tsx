// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { packLabel, packMaster, unpackLabel } from "@/model/files";
import { lolevMaster } from "./fixtures/lolevMaster";
import { mountToaster, shown, unmountToaster } from "./real-timer-toaster";
import TabsShell from "@/TabsShell";
import { recoveryWritten, LAUNCH_ID } from "@/recovery";

const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/masterCache", () => ({
  RECOVERY_STORE: "recovery",
  cacheMaster: async () => {}, cachedMaster: async () => null,
  run: async (_mode: string, operation: (s: unknown) => { result: unknown }) => operation({
    put: (value: unknown, key: string) => ({ result: (store.set(key, value), key) }),
    delete: (key: string) => ({ result: (store.delete(key), undefined) }),
    getAllKeys: () => ({ result: [...store.keys()] }),
    get: (key: string) => ({ result: store.get(key) }),
  }).result ?? null,
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
// The mock factory runs before static imports initialize the fixture.
vi.mock("@/model/starterLayers", async () => ({ starterMaster: (await import("./fixtures/lolevMaster")).lolevMaster }));
vi.mock("@/components/PreviewCompare", () => ({ PreviewCompare: () => null }));
vi.mock("@/components/CanView", () => ({ CanView: () => null }));
vi.mock("@/components/Rulers", () => ({ Rulers: () => null }));
vi.mock("@/components/DesktopUpdater", () => ({ DesktopUpdater: () => null }));
vi.mock("@/fonts", () => ({
  importedFamilies: () => new Map(), registerImportedFonts: async () => {}, importedFontBundle: () => undefined,
  loadLabelFaces: async () => (text: string, size: number) => text.length * size * 0.55,
  labelFontCss: () => "sans-serif",
}));
afterEach(() => { localStorage.clear(); store.clear(); });

it("restores every unsaved document independently through two crashes, including a deleted master beside a damaged recovery copy", async () => {
  const base = { ...lolevMaster(), id: "deleted-master" };
  const edited = { ...base, layers: base.layers.filter(layer => layer.id !== "volume") };
  for (const [index, name] of ["Alpha", "Beta", "Gamma"].entries()) {
    const bytes = packLabel({
      formatVersion: 3, masterId: index === 2 ? base.id : "lolev", enabledVariants: [],
      values: { name: [{ text: name, fill: "#F3CD80", layer: "metallic" }] },
    }, {});
    store.set(`crashed:${index}`, {
      name: `${name}.label`, bytes, savedAt: index,
      ...(index === 2 && { master: { base: packMaster(base, {}), edited: packMaster(edited, {}) } }),
    });
  }
  const broken = { name: "damaged.label", bytes: new Uint8Array([1]), savedAt: 4, splitArt: true };
  store.set("crashed:broken", broken);
  store.set("crashed:broken:art", new Uint8Array([2]));
  await mountToaster();
  const container = document.body.appendChild(document.createElement("div"));
  let root = createRoot(container);
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(element => element.textContent === name)!;
  const tabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  async function restoreAll() {
    await act(async () => { root.render(createElement(TabsShell)); });
    await vi.waitFor(() => expect(button("Restore All")).toBeDefined());
    await act(async () => { button("Restore All").click(); });
    await vi.waitFor(() => expect(tabs().map(tab => tab.getAttribute("aria-label"))).toEqual([
      "Alpha (unsaved changes)", "Beta (unsaved changes)", "Gamma (unsaved changes)",
    ]), { timeout: 5000 });
    await recoveryWritten();
    for (const name of ["Alpha", "Beta", "Gamma"]) {
      await act(async () => { tabs().find(tab => tab.textContent === name)!.click(); });
      const panel = container.querySelector('[role="tabpanel"]:not(.hidden)')!;
      if (name === "Gamma") expect(panel.querySelector('[data-layer-id="volume"]')).toBeNull();
      await act(async () => {
        tabs().find(tab => tab.textContent === name)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
      });
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Your changes will be lost");
      await act(async () => { button("Cancel").click(); });
    }
  }
  try {
    await restoreAll();
    await shown("Could not restore damaged.label. Its recovery copy has been kept.");
    expect(store.get("crashed:broken")).toBe(broken);
    expect(store.has("crashed:broken:art")).toBe(true);
    expect(["crashed:0", "crashed:1", "crashed:2"].some(key => store.has(key))).toBe(false);
    await act(async () => { root.unmount(); });
    await recoveryWritten();
    const recovered = [...store].filter(([key]) => key.startsWith(`${LAUNCH_ID}:`) && !key.endsWith(":art"));
    expect(recovered.map(([, value]) => {
      const snapshot = value as { bytes: Uint8Array };
      return unpackLabel(snapshot.bytes).label?.values.name;
    })).toEqual(["Alpha", "Beta", "Gamma"].map(text => [{ text, fill: "#F3CD80", layer: "metallic" }]));
    for (const [key, value] of [...store]) if (key.startsWith(`${LAUNCH_ID}:`)) {
      store.delete(key);
      store.set(key.replace(LAUNCH_ID, "crashed-again"), value);
    }
    root = createRoot(container);
    await restoreAll();
    expect(store.get("crashed:broken")).toBe(broken);
  } finally {
    await act(async () => { root.unmount(); });
    await recoveryWritten();
    container.remove();
    await unmountToaster();
  }
}, 15_000);
