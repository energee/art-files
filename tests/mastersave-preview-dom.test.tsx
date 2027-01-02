// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MasterSaveReview } from "../src/components/MasterSaveReview";
import { masterChanges } from "../src/model/edit";
import { packLabel, type MasterAssets } from "../src/model/files";
import { inspectLabelArchive } from "../src/model/masterAssetManifest";
import type { LabelFile, Master } from "../src/model/layers";
import { mergeMasterAssets } from "../src/model/mergeMasterAssets";
import { resolveLayers } from "../src/model/resolveLayers";
import type { KnownLabel } from "../src/model/masterImpact";
import { lolevMaster, LOGO_ASSET } from "./fixtures/lolevMaster";

const sources = vi.hoisted(() => ({
  known: [] as KnownLabel[], recent: [] as KnownLabel[], unavailable: 0, read: vi.fn(),
}));
vi.mock("../src/files", () => ({ readNativeFile: sources.read }));
vi.mock("../src/masterImpact", () => {
  const getKnownLabels = () => sources.known;
  return {
    useKnownLabels: () => getKnownLabels,
    readKnownRecentLabels: async () => ({ labels: sources.recent, unavailable: sources.unavailable }),
  };
});

// Keep the comparison's real layer resolution, but replace rasterization with
// readable output so template masking, variants and artwork can be checked
// without loading fonts or depending on canvas support in happy-dom.
vi.mock("../src/components/MasterPreview", () => {
  type Document = { master: Master; label?: LabelFile; assets?: MasterAssets };
  function preview(document: Document) {
    const label = document.label;
    return resolveLayers(document.master, label?.enabledVariants ?? [], label?.values ?? {}, label?.overrides).layers.map((layer) => {
      if (layer.kind === "text") return `${layer.id} at ${layer.x}: ${layer.lines.map((line) => line.text).join(" ")}`;
      if (layer.kind === "image") {
        const art = document.assets?.customImages?.[layer.asset];
        return `${layer.id}: ${art ? new TextDecoder().decode(art.bytes) : "missing artwork"}`;
      }
      return layer.id;
    }).join("\n");
  }
  return { MasterComparison: ({ before, after }: { before: Document; after: Document }) => <>
    <output aria-label="Before preview">{preview(before)}</output>
    <output aria-label="After preview">{preview(after)}</output>
  </> };
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  sources.known = [];
  sources.recent = [];
  sources.read.mockReset();
  sources.unavailable = 0;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

function fixture(): { master: Master; label: LabelFile } {
  const master = lolevMaster();
  master.layers = master.layers.filter((layer) => layer.id === "name" || layer.id === "logo").map((layer) =>
    layer.kind === "text" ? { ...layer, x: 100, lines: [{ ...layer.style, text: "Template" }] } : layer);
  master.variants = [];
  return { master, label: { formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} } };
}
const image = (text: string) => ({ name: "logo.svg", bytes: new TextEncoder().encode(text) });
const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
  .find((entry) => entry.textContent?.trim() === text)!;
const output = (side: "Before" | "After") => document.querySelector(`output[aria-label="${side} preview"]`)!.textContent;
async function click(text: string) { await act(async () => button(text).click()); }
async function tick(row: string) {
  await act(async () => document.querySelector(`[data-row="${row}"]`)!.closest("label")!.querySelector("input")!.click());
}
async function render(props: Omit<Parameters<typeof MasterSaveReview>[0], "open" | "onCancel" | "onConfirm">) {
  const onConfirm = vi.fn();
  await act(async () => root.render(createElement(MasterSaveReview, { open: true, onCancel: vi.fn(), onConfirm, ...props })));
  return onConfirm;
}
async function choosePreview(name: string) {
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Preview document"]')!.click());
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((entry) => entry.textContent === name)!;
  await act(async () => option.click());
}

describe("review artwork composition", () => {
  it("keeps inherited roles and per-id artwork while the open label's own images and fonts win", () => {
    const inherited = image("inherited");
    const owned = image("owned");
    const inheritedFont = { family: "Inherited", faces: { regular: inherited, semibold: inherited, bold: inherited } };
    const ownedFont = { family: "Owned", faces: { regular: owned, semibold: owned, bold: owned } };
    const base: MasterAssets = {
      texture: inherited, mask: inherited,
      customImages: { shared: inherited, untouched: inherited },
      fonts: { "imported:shared": inheritedFont, "imported:untouched": inheritedFont },
    };
    const merged = mergeMasterAssets(base, {
      texture: undefined, mask: owned,
      customImages: { shared: owned, private: owned },
      fonts: { "imported:shared": ownedFont, "imported:private": ownedFont },
    });
    expect(merged.texture).toBe(inherited);
    expect(merged.mask).toBe(owned);
    expect(merged.customImages).toEqual({ shared: owned, untouched: inherited, private: owned });
    expect(merged.fonts).toEqual({
      "imported:shared": ownedFont, "imported:untouched": inheritedFont, "imported:private": ownedFont,
    });
    expect(base.customImages?.shared).toBe(inherited);
    expect(base.fonts?.["imported:shared"]).toBe(inheritedFont);
  });
});

describe("Save Master visual review", () => {
  it("loads previews only on request and updates variant defaults for exactly the selected promotions", async () => {
    const { master, label } = fixture();
    master.variants = [{ id: "collab", name: "Collab", layers: { name: {
      x: 175, lines: [{ text: "Variant template", fill: "#F3CD80", layer: "metallic" }],
    } } }];
    const current = { ...label, values: { name: "Private label" }, overrides: { name: { x: 620 } } };
    const changes = masterChanges(master, master, current, "collab");
    const confirm = await render({ changes, target: "Collab", impact: { before: master, master, label: current, version: "collab" } });
    expect(document.querySelector("output")).toBeNull();
    const toggle = button("Show visual comparison");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click("Show visual comparison");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).not.toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(document.getElementById(toggle.getAttribute("aria-controls")!));
    expect(output("Before")).toContain("name at 175: Variant template");
    expect(output("After")).toContain("name at 175: Variant template");
    await tick("promote-name-x");
    expect(output("After")).toContain("name at 620: Variant template");
    expect(output("After")).not.toContain("Private label");
    await tick("promote-name-lines-value");
    await click("Visual comparison");
    expect(document.activeElement).toBe(document.getElementById(toggle.getAttribute("aria-controls")!));
    expect(output("Before")).toContain("name at 175: Variant template");
    expect(output("After")).toContain("name at 620: Private label");
    expect(button("Hide visual comparison").closest('section[aria-label="Visual comparison"]')).not.toBeNull();
    await click("Hide visual comparison");
    expect(document.activeElement).toBe(toggle);
    expect(document.querySelector("output")).toBeNull();
    await click("Show visual comparison");
    expect(output("After")).toContain("name at 620: Private label");
    expect(document.body.textContent).toContain("2 of 2 selected");
    await click("Save Master");
    expect(confirm).toHaveBeenCalledWith(changes, []);
  });

  it("previews and reports a same-ID replacement only after the file is selected", async () => {
    const { master, label } = fixture();
    const beforeAssets = { customImages: { [LOGO_ASSET]: image("old artwork") } };
    const afterAssets = { customImages: { [LOGO_ASSET]: image("new artwork") } };
    sources.known = [{ key: "saved", title: "Affected.label", filePath: "/affected.label", saved: true, source: "open", label }];
    const confirm = await render({ changes: [], impact: { before: master, master, label, beforeAssets, assetsFor: () => afterAssets } });
    const affected = () => document.querySelector('section[aria-label="Affected existing labels"]')!.textContent;
    expect(document.body.textContent).toContain("Replace logo.svg");
    expect(affected()).not.toContain("Affected.label");
    expect(button("Save Master").disabled).toBe(true);
    expect(document.body.textContent).toContain("Select changes to share, or cancel and save only this label.");
    await click("Show visual comparison");
    expect(output("After")).toContain("logo: old artwork");
    await tick(`custom:${LOGO_ASSET}`);
    expect(affected()).toContain("Affected.label");
    expect(button("Save Master").disabled).toBe(false);
    expect(document.body.textContent).not.toContain("Select changes to share, or cancel and save only this label.");
    expect(output("Before")).toContain("logo: old artwork");
    expect(output("After")).toContain("logo: new artwork");
    await click("Save Master");
    expect(confirm).toHaveBeenCalledWith([], [expect.objectContaining({ file: afterAssets.customImages[LOGO_ASSET] })]);
  });

  it("still prevents an empty overwrite when available template artwork has not changed", async () => {
    const { master, label } = fixture();
    const assets = { customImages: { [LOGO_ASSET]: image("unchanged artwork") } };
    const confirm = await render({ changes: [], impact: {
      before: master, master, label, beforeAssets: assets, assetsFor: () => assets,
    } });
    expect(button("Save Master").disabled).toBe(true);
    expect(document.body.textContent).toContain("No changes to save in the master.");
    expect(document.body.textContent).toContain("Cancel to return to this label.");
    await click("Show visual comparison");
    expect(output("Before")).toContain("logo: unchanged artwork");
    expect(output("After")).toContain("logo: unchanged artwork");
    await click("Save Master");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("removes a stale proposed preview while selected changes violate a dependent layer", async () => {
    const { master, label } = fixture();
    master.layers = master.layers.map((layer) => layer.id === "logo" ? { ...layer, y: { below: "name", gap: 4 } } : layer);
    const current = { ...label, overrides: { name: { enabled: false }, logo: { enabled: false } } };
    await render({ changes: masterChanges(master, master, current), impact: { before: master, master, label: current } });
    await click("Show visual comparison");
    expect(output("After")).toContain("name at 100: Template");
    await tick("promote-name-enabled");
    expect(document.querySelector("output")).toBeNull();
    expect(document.body.textContent).toContain("Select compatible changes to preview the proposed master.");
    expect(button("Save Master").disabled).toBe(true);
    await tick("promote-logo-enabled");
    expect(output("After")).not.toContain("Template");
    expect(button("Save Master").disabled).toBe(false);
  });

  it("previews affected open-tab edits with their own artwork and retains the selected document while changes are unticked", async () => {
    const { master, label } = fixture();
    const current = { ...label, overrides: { name: { x: 620 } } };
    const ownArt = vi.fn(() => ({ customImages: { [LOGO_ASSET]: image("open tab artwork") } }));
    const ownLabel = { ...label, values: { name: "Other label" } };
    sources.known = [{ key: "other", title: "Other.label", filePath: "/other.label", source: "open", label: ownLabel, getAssets: ownArt }];
    await render({ changes: masterChanges(master, master, current), impact: {
      before: master, master, label: current,
      beforeAssets: { customImages: { [LOGO_ASSET]: image("old template artwork") } },
      assetsFor: () => ({ customImages: { [LOGO_ASSET]: image("new template artwork") } }),
    } });
    await tick("promote-name-x");
    await tick(`custom:${LOGO_ASSET}`);
    await click("Show visual comparison");
    expect(output("After")).toContain("name at 620: Template");
    expect(output("After")).toContain("logo: new template artwork");
    await choosePreview("Open tab edits: Other.label");
    expect(output("Before")).toContain("name at 100: Other label");
    expect(output("After")).toContain("name at 620: Other label");
    expect(output("Before")).toContain("logo: open tab artwork");
    expect(output("After")).toContain("logo: open tab artwork");
    expect(document.body.textContent).toContain("current open tab edits and artwork, not the saved file");
    await tick("promote-name-x");
    expect(output("After")).toContain("name at 100: Other label");
    await click("Hide visual comparison");
    await click("Show visual comparison");
    expect(output("After")).toContain("name at 100: Other label");
    await choosePreview("Template defaults");
    expect(output("After")).toContain("name at 100: Template");
  });

  it("shows saved artwork and private values only on request, and rejects a replaced file on the next comparison", async () => {
    const { master, label } = fixture();
    const current = { ...label, overrides: { name: { x: 300 } } };
    const saved = { ...label, values: { name: "Private lager" } };
    const file = (art: string) => packLabel(saved, { customImages: { [LOGO_ASSET]: image(art) } });
    const bytes = file("saved logo");
    sources.recent = [{
      key: "recent:/beer.label", title: "beer.label", filePath: "/beer.label", source: "recent",
      label: saved, assetManifest: inspectLabelArchive(bytes).manifest,
    }];
    sources.read.mockResolvedValueOnce(bytes).mockResolvedValueOnce(file("other logo"));
    const confirm = await render({ changes: masterChanges(master, master, current), impact: { before: master, master, label: current } });
    await tick("promote-name-x");
    const compare = button("Compare");
    expect(document.body.textContent).not.toContain("Private lager");
    expect(sources.read).not.toHaveBeenCalled();
    await act(async () => compare.click());
    expect(output("Before")).toContain("name at 100: Private lager");
    expect(output("After")).toContain("name at 300: Private lager");
    for (const side of ["Before", "After"] as const) expect(output(side)).toContain("logo: saved logo");
    await click("Hide visual comparison");
    expect(document.activeElement).toBe(compare);
    await click("Compare");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("The saved label changed");
    expect(document.querySelector("output")).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("never replaces a newer comparison with a late saved-file read", async () => {
    const { master, label } = fixture();
    const changed = { ...master, layers: master.layers.map(layer => layer.id === "name" ? { ...layer, x: 300 } : layer) };
    const bytes = packLabel(label, {});
    sources.recent = [{ key: "recent:/slow.label", title: "slow.label", filePath: "/slow.label",
      source: "recent", label, assetManifest: inspectLabelArchive(bytes).manifest }];
    sources.known = [{ key: "live", title: "live.label", filePath: null, source: "open",
      label: { ...label, values: { name: "Live IPA" } }, assets: {} }];
    let finish!: (bytes: Uint8Array) => void;
    sources.read.mockReturnValue(new Promise<Uint8Array>(resolve => { finish = resolve; }));
    await render({ changes: masterChanges(master, changed, label), impact: { before: master, master: changed, label } });
    await click("Show visual comparison");
    await choosePreview("Saved label: slow.label");
    expect(document.querySelector("output")).toBeNull();
    await choosePreview("Open tab edits: live.label");
    expect(output("Before")).toContain("name at 100: Live IPA");
    await act(async () => finish(bytes));
    expect(output("After")).toContain("name at 300: Live IPA");
  });

  it("does not offer unchecked files or unknown artwork as trustworthy visual previews", async () => {
    const { master, label } = fixture();
    const changed = { ...master, layers: master.layers.map((layer) => layer.id === "name" ? { ...layer, x: 300 } : layer) };
    sources.known = [{ key: "no-art", title: "Open without artwork", filePath: null, source: "open", label }];
    sources.recent = [{ key: "recent", title: "Saved secret.label", filePath: "/saved.label", source: "recent", label }];
    sources.unavailable = 1;
    await render({ changes: masterChanges(master, changed, label), impact: { before: master, master: changed, label } });
    expect(document.querySelector('section[aria-label="Affected existing labels"]')!.textContent).toContain("Saved secret.label");
    expect(document.body.textContent).toContain("1 recent file could not be checked");
    await click("Show visual comparison");
    expect(document.querySelector('[aria-label="Preview document"]')).toBeNull();
    expect(button("Compare")).toBeUndefined();
    expect(output("After")).toContain("name at 300: Template");
  });
});
