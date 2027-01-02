import { describe, expect, it } from "vitest";
import { affectedLabels, changedAssetKeys, type KnownLabel } from "../src/model/masterImpact";
import { applyPromotions, masterChanges } from "../src/model/edit";
import { parseLabel, type MasterAssets } from "../src/model/files";
import type { ImageLayer, LabelFile, Master, TextLayer } from "../src/model/layers";
import { foldLabelScale } from "../src/model/resolveLayers";
import { lolevMaster } from "./fixtures/lolevMaster";

const before = lolevMaster();
const label: LabelFile = { formatVersion: 3, masterId: before.id, enabledVariants: [], values: {} };
const known = (key: string, patch: Partial<LabelFile> = {}): KnownLabel => ({
  key, title: key, filePath: `/${key}.label`, source: "open", label: { ...label, ...patch },
});

function legacyScaleLabel(override: Record<string, unknown>, enabledVariants: string[] = []): LabelFile {
  const parsed = parseLabel({ ...label, enabledVariants, overrides: { background: override } });
  if (!("masterId" in parsed)) throw new Error("Expected a v3 label");
  return parsed;
}

const art = (byte: number, name = "art.png") => ({ name, bytes: new Uint8Array([byte, 2, 3]) });
const fontId = "imported:0123456789abcdef0123456789abcdef";
const importedFont = (byte: number, name = "font.ttf") => ({
  family: "Local font",
  faces: { regular: art(byte, name), semibold: art(2, name), bold: art(3, name) },
});
const onlyImage = (asset: string): Master => ({
  ...before, variants: [],
  layers: [{ ...before.layers.find((layer): layer is ImageLayer => layer.kind === "image")!, id: "picture", role: "art", asset }],
});
const onlyText = (): Master => ({
  ...before, fontFamily: fontId, variants: [],
  layers: [{
    ...before.layers.find((layer): layer is TextLayer => layer.kind === "text")!,
    id: "copy", fontFamily: undefined, lines: [{ text: "Visible", fill: "#ffffff", layer: "metallic" }],
  }],
});

describe("master binary impact", () => {
  it.each(["texture", "mask", "custom"])("detects replaced, added and removed %s bytes under stable IDs", (id) => {
    const master = onlyImage(id);
    const assets = (byte: number): MasterAssets => id === "custom"
      ? { customImages: { custom: art(byte) } } : { [id]: art(byte) };
    for (const [previous, next] of [[assets(1), assets(9)], [{}, assets(1)], [assets(1), {}]]) {
      expect(affectedLabels(master, master, [known("inherits")], previous, next).map((entry) => entry.key)).toEqual(["inherits"]);
    }
    expect(affectedLabels(master, master, [known("same")], assets(1), assets(1))).toEqual([]);
  });

  it.each([
    { role: "background" as const, slot: "texture" },
    { role: "mask" as const, slot: "mask" },
  ])("binds the $role page role to its slot even when its stored asset is empty", ({ role, slot }) => {
    const master = onlyImage("");
    master.layers = master.layers.map((layer) => ({ ...layer, role } as ImageLayer));
    const assets = { [slot]: art(1) };
    const owned = { ...known("owned"), assets };
    expect(affectedLabels(master, master, [known("inherits"), owned], {}, assets)
      .map((entry) => entry.key)).toEqual(["inherits"]);
    expect(affectedLabels(master, master, [known("inherits"), owned], assets, {})
      .map((entry) => entry.key)).toEqual(["inherits"]);
    expect(affectedLabels(master, master, [known("unused custom")], {},
      { customImages: { [slot]: art(1) } })).toEqual([]);
  });

  it("ignores filenames, unused IDs and inactive variants, while respecting label asset selection", () => {
    const master = onlyImage("base");
    const variant: Master = {
      ...master, variants: [{ id: "alternate", name: "Alternate", layers: { picture: { asset: "alternate" } } }],
    };
    const previous = { customImages: { base: art(1), alternate: art(2), unused: art(3) } };
    const next = { customImages: { base: art(1, "renamed.png"), alternate: art(9), unused: art(7) } };
    const entries = [
      known("base"), known("variant", { enabledVariants: ["alternate"] }),
      known("chosen", { values: { picture: "alternate" } }),
      known("disabled", { enabledVariants: ["alternate"], overrides: { picture: { enabled: false } } }),
    ];
    expect(affectedLabels(variant, variant, entries, previous, next).map((entry) => entry.key)).toEqual(["variant", "chosen"]);
  });

  it("honors label-owned bytes and prefers explicit assets to the lazy accessor", () => {
    const master = onlyImage("texture");
    const lazy = () => { throw new Error("Explicit assets must win"); };
    const shielded = { ...known("shielded"), assets: { texture: art(4) }, getAssets: lazy };
    const lazyShielded = { ...known("lazy"), getAssets: () => ({ texture: art(7) }) };
    expect(affectedLabels(master, master, [known("inherits"), shielded, lazyShielded],
      { texture: art(1) }, { texture: art(9) }).map((entry) => entry.key)).toEqual(["inherits"]);
    expect(affectedLabels(master, master, [{ ...known("unused accessor"), getAssets: lazy }])).toEqual([]);
  });

  it("detects changed, added and removed imported fonts but excludes owned and unused families", () => {
    const master = onlyText();
    const previous = { fonts: { [fontId]: importedFont(1) } };
    const next = { fonts: { [fontId]: importedFont(9) } };
    const entries = [
      known("inherits"),
      { ...known("owned"), assets: previous },
      known("other family", { overrides: { copy: { fontFamily: "poppins" } } }),
      known("disabled", { overrides: { copy: { enabled: false } } }),
    ];
    for (const [a, b] of [[previous, next], [{}, next], [previous, {}]])
      expect(affectedLabels(master, master, entries, a, b).map((entry) => entry.key)).toEqual(["inherits"]);
    const unused = { fonts: { [fontId]: { ...importedFont(1), faces: { ...importedFont(1).faces, bold: art(9) } } } };
    expect(affectedLabels(master, master, entries, previous, unused)).toEqual([]);
    expect(affectedLabels(master, master, entries, previous, { fonts: { [fontId]: importedFont(1, "renamed.ttf") } })).toEqual([]);
  });

  it("follows rich text, header, placeholder and explicit font face usage", () => {
    const master = onlyText();
    const previous = { fonts: { [fontId]: importedFont(1) } };
    const next = { fonts: { [fontId]: { ...importedFont(1), faces: { ...importedFont(1).faces, bold: art(8) } } } };
    const line = { text: "**Bold**", fill: "#ffffff", layer: "metallic" } as const;
    const entries = [
      known("plain"),
      known("rich", { overrides: { copy: { faces: { base: "regular", bold: "bold" }, lines: [line] } } }),
      known("header", { overrides: { copy: { faces: { base: "regular", bold: "bold" }, lines: [{ ...line, text: "Header", header: true }] } } }),
      known("placeholder", { overrides: { copy: { faces: { base: "bold", bold: "bold" }, lines: [], placeholder: "Empty" } } }),
    ];
    expect(affectedLabels(master, master, entries, previous, next).map((entry) => entry.key)).toEqual(["rich", "header", "placeholder"]);
  });

  it("compares raw asset contents without relying on wrapper identity or remembered byte results", () => {
    const original = { texture: art(1), fonts: { [fontId]: importedFont(2) } };
    const renamed = { texture: art(1, "new.png"), fonts: { [fontId]: { ...importedFont(2, "new.ttf"), family: "New display name" } } };
    expect(changedAssetKeys(original, renamed).size).toBe(0);
    renamed.texture.bytes[0] = 9;
    expect(changedAssetKeys(original, renamed)).toContain("page:texture");
    expect(changedAssetKeys({}, original)).toContain("page:texture");
    expect(changedAssetKeys(original, {})).toContain("page:texture");
    const changed = changedAssetKeys(
      { texture: art(1), customImages: { texture: art(2) } },
      { texture: art(1), customImages: { texture: art(9) } },
    );
    expect(changed).toContain("custom:texture");
    expect(changed).not.toContain("page:texture");
  });
});

describe("master save impact", () => {
  it("honors shielding overrides and excludes unrelated masters without revealing values", () => {
    const after = { ...before, layers: before.layers.map((l) => l.id === "name" ? { ...l, x: l.x + 40 } : l) };
    const entries = [known("changed"), known("shielded", { overrides: { name: { x: 42 } } }), known("unrelated", { masterId: "private-master" })];
    expect(affectedLabels(before, after, entries).map((entry) => entry.key)).toEqual(["changed"]);
  });

  it("counts only selected promotions and respects enabled versions", () => {
    const filled = { ...label, overrides: { name: { x: 345 } } };
    const rows = masterChanges(before, before, filled, "collab").filter((c) => c.kind === "promote");
    const entries = [known("base"), known("collab", { enabledVariants: ["collab"] }), known("shielded", { enabledVariants: ["collab"], overrides: { name: { x: 22 } } })];
    expect(affectedLabels(before, applyPromotions(before, filled, [], "collab").master, entries)).toEqual([]);
    expect(affectedLabels(before, applyPromotions(before, filled, rows, "collab").master, entries).map((entry) => entry.key)).toEqual(["collab"]);
  });

  it("includes a linked label when the proposal restores a benched variant", () => {
    const base = { ...before, variants: [] };
    const proposed = { ...before, variants: [{ id: "holiday", name: "Holiday", layers: { name: { x: 170 } } }] };
    const seasonal = known("seasonal", { dormant: { variants: ["holiday"], values: {} } });
    expect(affectedLabels(base, proposed, [known("plain"), seasonal])).toEqual([seasonal]);
    expect(seasonal.label.enabledVariants).toEqual([]);
  });

  it("does not report changed default content when the label fills it", () => {
    const after = { ...before, layers: before.layers.map((l) => l.id === "name" && l.kind === "text" ? { ...l, lines: [{ text: "New default", fill: l.style.fill, layer: l.style.layer }] } : l) };
    expect(affectedLabels(before, after, [known("empty"), known("filled", { values: { name: "Private release" } })]).map((entry) => entry.key)).toEqual(["empty"]);
  });

  it("includes unsaved tabs without treating them as saved files", () => {
    const after = { ...before, physical: { ...before.physical, labelWidthIn: before.physical.labelWidthIn + 1 } };
    const untitled = { ...known("Untitled"), filePath: null };
    expect(affectedLabels(before, after, [untitled])).toEqual([untitled]);
  });

  it.each([
    { title: "inherited width", override: { scale: 2 }, dimensions: { w: 700 } },
    { title: "inherited height", override: { scale: 2 }, dimensions: { h: 500 } },
    { title: "inherited height with an explicit width", override: { scale: 2, w: 100 }, dimensions: { h: 500 } },
  ])("rechecks saved scale against the new master: $title", ({ override, dimensions }) => {
    const saved = legacyScaleLabel(override);
    const after: Master = {
      ...before,
      layers: before.layers.map((layer) => layer.id === "background" ? { ...layer, ...dimensions } : layer),
    };
    const entries: KnownLabel[] = [
      { ...known("saved", saved), source: "recent" },
      known("open", foldLabelScale(saved, before)),
    ];
    expect(affectedLabels(before, after, entries).map((entry) => entry.key)).toEqual(["saved"]);
    // Estimating the new master must not migrate the saved source in place.
    expect(saved.overrides?.background).toEqual(override);
  });

  it("resolves saved scales against each enabled variant's dimensions", () => {
    const base: Master = {
      ...before,
      variants: [{ id: "size", name: "Size", layers: { background: { w: 100, h: 50 } } }],
    };
    const after: Master = {
      ...base,
      variants: [{ id: "size", name: "Size", layers: { background: { w: 150, h: 75 } } }],
    };
    const saved = legacyScaleLabel({ scale: 2 }, ["size"]);
    const entries: KnownLabel[] = [
      { ...known("saved enabled", saved), source: "recent" },
      known("open enabled", foldLabelScale(saved, base)),
      known("saved disabled", legacyScaleLabel({ scale: 2 })),
      known("unrelated", { ...saved, masterId: "other-master" }),
    ];
    expect(affectedLabels(base, after, entries).map((entry) => entry.key)).toEqual(["saved enabled"]);
  });

  it.each([
    { title: "explicit dimensions", override: { scale: 2, w: 100, h: 50 } },
    { title: "asset-derived height", override: { scale: 2, w: 100, h: null } },
    { title: "zero scale", override: { scale: 0 } },
  ])("honors legacy scale shielding: $title", ({ override }) => {
    const after: Master = {
      ...before,
      layers: before.layers.map((layer) => layer.id === "background" ? { ...layer, w: 700, h: 500 } : layer),
    };
    expect(affectedLabels(before, after, [known("shielded", legacyScaleLabel(override))])).toEqual([]);
  });
});
