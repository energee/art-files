// app-edit-routing.test.ts — the master/label split (docs/plans/
// label-first-editing.md, Phase A). Every property edit lands in the LABEL as
// an override and the master stays identical to the template; content lands in
// label.values for ANY layer, with no `fillable` gate. The routing is a pure
// model function (edit.ts's patchLayers / setContentIn) so it can be tested
// without mounting App — App's `patch` / `patchMany` / `setContent` are thin
// wrappers over it.
import { describe, expect, it, vi } from "vitest";
import {
  adoptMaster, addVariant, applyPromotions, pinPromoted, removeLayerIn, checkLabelBindings, clearLabelOverride, overrideBadges, patchLayers, setContentIn, setLabelOverride,
  setLayerIn, showVersion, type Doc,
} from "../src/model/edit";
import { lolevMaster } from "./fixtures/lolevMaster";
import { resolveLayers } from "../src/model/resolveLayers";

// Pass-through spy on resolveLayers, so a test can prove checkLabelBindings
// skipped its resolve (values-only edits) without changing any other result.
vi.mock("../src/model/resolveLayers", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/model/resolveLayers")>();
  return { ...real, resolveLayers: vi.fn(real.resolveLayers) };
});
import type { LabelFile, Layer, Master, TextLayer } from "../src/model/layers";
import type { DeepPartial } from "../src/model/merge";
import { GOLD } from "../src/layout";

const line = (text: string) => ({ text, fill: GOLD, layer: "metallic" } as const);
const newLabel = (master: Master): LabelFile =>
  ({ formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} });
const doc = (): Doc => { const m = lolevMaster(); return { master: m, label: newLabel(m) }; };
const byId = <T = unknown>(d: Doc, id: string) =>
  resolveLayers(d.master, d.label.enabledVariants, d.label.values, d.label.overrides,
    { keepDisabled: true }).layers.find((l) => l.id === id) as T;

describe("property patches route to the label", () => {
  it("renames matching placeholders together without changing the master or custom examples", () => {
    const start = doc();
    const d = patchLayers(start, [["name", { name: "Beer" }], ["abv", { name: "Strength" }]]);
    expect(d.master).toBe(start.master);
    expect(d.label.overrides?.name).toEqual({ name: "Beer" });
    expect(byId<TextLayer>(d, "name").placeholder).toBe("Beer");
    expect(byId<TextLayer>(d, "abv").placeholder).toBe("#");
    const promoted = applyPromotions(d.master, d.label, [
      { kind: "promote", layerId: "name", layerName: "Beer", path: "name", from: "Name", to: "Beer" },
    ]);
    expect(byId<TextLayer>(promoted, "name")).toMatchObject({ name: "Beer", placeholder: "Beer" });
  });

  it("reselecting the current font leaves the previous edit next in undo history", () => {
    const d = patchLayers(doc(), [["name", { fontFamily: "barlow-condensed" }]]);
    expect(patchLayers(d, [["name", { fontFamily: "barlow-condensed" }]])).toBe(d);
  });

  it("a position patch leaves the master identical to the template", () => {
    const d = patchLayers(doc(), [["name", { x: 300 }]]);
    expect(d.master).toEqual(lolevMaster());
    expect(d.label.overrides?.name).toEqual({ x: 300 });
    expect(byId<TextLayer>(d, "name").x).toBe(300);
  });

  it("patches several layers in one edit and merges into an existing override", () => {
    let d = patchLayers(doc(), [["name", { x: 300 }], ["styleLine", { size: 20 }]]);
    d = patchLayers(d, [["name", { y: 12 }]]);
    expect(d.master).toEqual(lolevMaster());
    expect(d.label.overrides?.name).toEqual({ x: 300, y: 12 });
    expect(d.label.overrides?.styleLine).toEqual({ size: 20 });
  });

  it("a nested style patch merges without dropping the master's other style keys", () => {
    const d = patchLayers(doc(), [["name", { style: { fill: "#FF0000" } }]]);
    const master = lolevMaster().layers.find((l) => l.id === "name") as TextLayer;
    expect(d.master).toEqual(lolevMaster());
    expect(byId<TextLayer>(d, "name").style)
      .toEqual({ ...master.style, fill: "#FF0000" });
  });

  it("clears an optional field the master set — the inspector's `undefined` rule", () => {
    // The master gives the description a wrap width; the label sets it back to
    // "none". `undefined` cannot survive JSON, so the override stores null and
    // the resolver treats null as "unset this key".
    const base = doc();
    base.master = {
      ...base.master,
      layers: base.master.layers.map((l) => (l.id === "description" ? { ...l, width: 200 } : l)),
    };
    const d = patchLayers(base, [["description", { width: undefined }]]);
    expect(d.label.overrides?.description).toEqual({ width: null });
    expect(byId<TextLayer>(d, "description").width).toBeUndefined();
    expect(JSON.parse(JSON.stringify(d.label)).overrides.description).toEqual({ width: null });
  });

  it("drops an override that returns to the master's value (#624)", () => {
    const masterName = lolevMaster().layers.find((l) => l.id === "name") as TextLayer;
    let d = patchLayers(doc(), [["name", { x: 300, y: 12, style: { fill: "#FF0000" } }]]);
    d = patchLayers(d, [["name", { x: masterName.x, style: { fill: masterName.style.fill } }]]);
    expect(d.label.overrides?.name).toEqual({ y: 12 });
    d = patchLayers(d, [["name", { y: masterName.y }]]);
    expect(d.label.overrides).toBeUndefined();
    // Unsetting a key the master never set is no override either.
    expect(patchLayers(doc(), [["name", { width: undefined }]]).label.overrides).toBeUndefined();
  });

  it("compares against the enabled variants' value, not the bare master's (#624)", () => {
    const m = setLayerIn(lolevMaster(), "collab", "name", { x: 222 });
    const on: Doc = { master: m, label: { ...newLabel(m), enabledVariants: ["collab"] } };
    expect(patchLayers(on, [["name", { x: 222 }]]).label.overrides).toBeUndefined();
    const masterX = (lolevMaster().layers.find((l) => l.id === "name") as TextLayer).x;
    expect(patchLayers(on, [["name", { x: masterX }]]).label.overrides?.name).toEqual({ x: masterX });
  });

  it("enabling a variant-owned layer switches its variant on, in the label", () => {
    const d = patchLayers(doc(), [["collabLeft", { enabled: true }]]);
    expect(d.label.enabledVariants).toContain("collab");
    expect(d.master).toEqual(lolevMaster());
  });

  // The working version is the LAST enabled variant (App reads it off the
  // label), so appending here silently retargeted the master Select and the
  // next save's promotions at a variant the user only switched a layer on in.
  it("enables that variant BENEATH the working version, leaving the target put", () => {
    const { master: m, id: winter } = addVariant(lolevMaster(), "Winter");
    const d = patchLayers(
      { master: m, label: { ...newLabel(m), enabledVariants: [winter] } },
      [["collabLeft", { enabled: true }]]);
    expect(d.label.enabledVariants).toEqual(["collab", winter]);
    expect(d.label.enabledVariants.at(-1)).toBe(winter);
  });

  it("ignores a design patch on a layer only a DISABLED variant adds", () => {
    const before = doc();
    const after = patchLayers(before, [["collabLeft", { locked: true }]]);
    expect(after).toBe(before);
  });

  // Issue #93: the label path wrote `enabled: false` with no binding check, so
  // switching off a layer another one is bound to (Collab's lead-in hangs
  // below Description) left placeLayers throwing on preview and export. The
  // master path refuses this in parseMaster; App's `edit` now runs
  // checkLabelBindings over every result, whichever label path made it.
  const collabDoc = (): Doc => ({ ...doc(), label: { ...newLabel(lolevMaster()), enabledVariants: ["collab"] } });
  const disable = (...ids: string[]): [string, DeepPartial<Layer>][] => ids.map((id) => [id, { enabled: false }]);
  const CHAIN = ["description", "collabLead", "collabLeft"];

  it("refuses disabling a layer an enabled layer is bound to", () => {
    expect(() => checkLabelBindings(patchLayers(collabDoc(), disable("description"))))
      .toThrow(/"collabLead" is bound to disabled layer "description"/);
  });

  it("allows disabling a bound-to layer together with everything bound to it", () => {
    const d = patchLayers(collabDoc(), disable(...CHAIN));
    expect(checkLabelBindings(d)).toBe(d);
    expect(d.label.overrides?.description).toEqual({ enabled: false });
  });

  it("refuses a version switch onto a disabled bound-to layer", () => {
    const off = patchLayers(doc(), disable("description"));
    const switched = { ...off, label: showVersion(off.label, null, "collab") };
    expect(() => checkLabelBindings(switched)).toThrow(/bound to disabled layer "description"/);
  });

  it("skips the resolve when only values changed since the previous doc (typing)", () => {
    const before = collabDoc();
    const typed = setContentIn(before, "name", "Hazy Thing");
    vi.mocked(resolveLayers).mockClear();
    expect(checkLabelBindings(typed, before)).toBe(typed);
    expect(resolveLayers).not.toHaveBeenCalled();
    // A binding-relevant change against the same previous doc still resolves.
    expect(() => checkLabelBindings(patchLayers(before, disable("description")), before))
      .toThrow(/"collabLead" is bound to disabled layer "description"/);
    expect(resolveLayers).toHaveBeenCalled();
  });

  it("refuses resetting a dependent back on while its target stays off", () => {
    const off = patchLayers(collabDoc(), disable(...CHAIN));
    const reset = { ...off, label: clearLabelOverride(off.label, "collabLead", "enabled") };
    expect(() => checkLabelBindings(reset)).toThrow(/"collabLead" is bound to disabled layer "description"/);
  });

  it("still overrides that layer once its variant is on", () => {
    const on = patchLayers(doc(), [["collabLeft", { enabled: true }]]);
    const d = patchLayers(on, [["collabLeft", { locked: true }]]);
    expect(d.label.overrides?.collabLeft).toMatchObject({ locked: true });
  });
});

describe("the fill contract routes to the master", () => {
  it("a placeholder edit writes the master, not an override", () => {
    const d = patchLayers(doc(), [["name", { placeholder: "Beer name" }]]);
    expect(d.label.overrides).toBeUndefined();
    expect((d.master.layers.find((l) => l.id === "name") as TextLayer).placeholder)
      .toBe("Beer name");
  });

  it("every fill-contract field takes the master path", () => {
    let d = doc();
    for (const p of [{ input: "number" as const }, { min: 1 }, { max: 9 },
      { suffix: "% abv" }, { symbology: "ean-13" as const }, { placeholder: "x" }]) {
      d = patchLayers(d, [["abv", p]]);
    }
    expect(d.label.overrides).toBeUndefined();
    const abv = d.master.layers.find((l) => l.id === "abv") as TextLayer;
    expect([abv.input, abv.min, abv.max, abv.suffix, abv.symbology, abv.placeholder])
      .toEqual(["number", 1, 9, "% abv", "ean-13", "x"]);
  });

  it("splits a mixed patch: contract to the master, the rest to the label", () => {
    const d = patchLayers(doc(), [["name", { placeholder: "Beer name", x: 300 }]]);
    expect((d.master.layers.find((l) => l.id === "name") as TextLayer).placeholder)
      .toBe("Beer name");
    expect(d.label.overrides?.name).toEqual({ x: 300 });
  });
});

describe("content routes to the label for any layer", () => {
  it("fills a layer the master never marked fillable", () => {
    const d = setContentIn(doc(), "warning", [line("Drink responsibly")]);
    expect(d.master).toEqual(lolevMaster());
    expect(d.label.values.warning).toEqual([line("Drink responsibly")]);
    expect(byId<TextLayer>(d, "warning").lines).toEqual([line("Drink responsibly")]);
  });

  it("fills a code layer's value into the label, and teaches the master the code", () => {
    // The barcode ships a tier vocabulary, so a UPC nobody listed joins it —
    // the ONE thing a content edit writes to the master, and the Save Master
    // review is what stands between it and the file (Task 4 of
    // docs/plans/choice-input.md). Everything else about the master is
    // untouched, which is what this file is really guarding.
    const d = setContentIn(doc(), "barcode", "036000291452");
    expect(d.label.values.barcode).toBe("036000291452");
    const before = lolevMaster();
    const learned = (id: string, m: Master) =>
      (m.layers.find((l) => l.id === id) as { choices?: unknown[] }).choices;
    expect(learned("barcode", d.master)).toEqual([
      ...(learned("barcode", before) as unknown[]), { value: "036000291452" },
    ]);
    expect(d.master).toEqual({
      ...before,
      layers: before.layers.map((layer) => layer.id === "barcode"
        ? { ...layer, choices: [...(learned("barcode", before) as unknown[]), { value: "036000291452" }] }
        : layer),
    });
  });

  it("stores a UPC typed with its printed spaces as bare digits", () => {
    const d = setContentIn(doc(), "barcode", "0 36000 29145-2");
    expect(d.label.values.barcode).toBe("036000291452");
    expect(byId<{ value: string }>(d, "barcode").value).toBe("036000291452");
  });
});

// docs/plans/choice-input.md, Task 3. The vocabulary and the caption declare
// what a filler may put in a layer, which is the fill contract's own
// definition — so they route to the master like placeholder and symbology,
// not into this label's overrides.
describe("the vocabulary is part of the fill contract", () => {
  const choices = [{ value: "Ultra Hopped Ale" }, { title: "Tier 1", value: "8500" }];

  it("routes choices and title to the master", () => {
    const d = patchLayers(doc(), [["styleLine", { choices, title: "Style" }]]);
    expect(d.label.overrides).toBeUndefined();
    const layer = d.master.layers.find((l) => l.id === "styleLine") as
      { choices?: unknown; title?: string };
    expect(layer.choices).toEqual(choices);
    expect(layer.title).toBe("Style");
  });

  it("splits a patch that carries a vocabulary and a nudge", () => {
    const d = patchLayers(doc(), [["styleLine", { choices, x: 300 }]]);
    expect(d.label.overrides?.styleLine).toEqual({ x: 300 });
    expect((d.master.layers.find((l) => l.id === "styleLine") as { choices?: unknown }).choices)
      .toEqual(choices);
  });
});

// --- Reset badges, split by source ------------------------------------------
// The inspector shows two kinds of badge and they must stay apart: a `variant`
// path lives in the master file and belongs to every label with that variant
// on; a `label` path is this label's alone. A variant-ADDED layer has no
// variant-vs-master baseline to diff, but a label can still override it, and
// that override needs its reset badge like any other.
describe("overrideBadges", () => {
  const collabOn = (m: Master): LabelFile => ({ ...newLabel(m), enabledVariants: ["collab"] });

  it("reports the label's own overrides on a variant-added layer", () => {
    const m = lolevMaster();
    const label = setLabelOverride(collabOn(m), "collabCenter", { x: 120 });
    const b = overrideBadges(m, label, "collabCenter");
    expect([...b.label]).toEqual(["x"]);
    expect([...b.variant]).toEqual([]);
    expect(b.variantName).toBeUndefined();
  });

  it("still splits variant and label paths on a master layer", () => {
    const m = setLayerIn(lolevMaster(), "collab", "name", { x: 222 });
    const label = setLabelOverride(collabOn(m), "name", { y: 9 });
    const b = overrideBadges(m, label, "name");
    expect([...b.variant]).toEqual(["x"]);
    expect([...b.label]).toEqual(["y"]);
    expect(b.variantName).toBe("Collab");
  });

  // A label-only legacy layer's override IS its only definition — there is
  // no master value to reset to, so a badge would delete a required field.
  it("reports no resettable paths on a label-only legacy layer", () => {
    const m = lolevMaster();
    const own = { ...m.layers.find((l) => l.kind === "text")!, id: "legacy", name: "Stamp" };
    const label = { ...newLabel(m), overrides: { legacy: own } } as LabelFile;
    const b = overrideBadges(m, label, "legacy");
    expect([...b.label]).toEqual([]);
    expect([...b.variant]).toEqual([]);
  });

  it("ignores a variant that is not switched on", () => {
    const m = setLayerIn(lolevMaster(), "collab", "name", { x: 222 });
    const b = overrideBadges(m, newLabel(m), "name");
    expect([...b.variant]).toEqual([]);
  });
});

// --- Save Master As forks, and the document must follow ---------------------
describe("adoptMaster", () => {
  it("rebinds the label onto a forked master's new id", () => {
    const m = lolevMaster();
    const forked = { ...m, id: "master-fork1" };
    expect(adoptMaster(newLabel(m), forked).masterId).toBe("master-fork1");
  });

  it("returns the same label object when the id already matches", () => {
    const m = lolevMaster();
    const label = newLabel(m);
    expect(adoptMaster(label, m)).toBe(label);
  });
});

it("inspects, moves, edits and removes label-only legacy layers (#264)", () => {
  const d = doc();
  const own = { ...d.master.layers.find((l) => l.kind === "text")!, id: "legacy", name: "Stamp" };
  d.label.overrides = { legacy: own };
  expect(() => overrideBadges(d.master, d.label, "legacy")).not.toThrow();
  const moved = patchLayers(d, [["legacy", { x: 50, placeholder: "Stamp text" }]]);
  expect(byId<TextLayer>(moved, "legacy")).toMatchObject({ x: 50, placeholder: "Stamp text" });
  expect(moved.master).toBe(d.master);
  const removed = removeLayerIn(moved, "legacy");
  expect(byId(removed, "legacy")).toBeUndefined();
  expect(removed.master).toBe(d.master);
});

// Override paths come from parsed .label/.master JSON, where JSON.parse keeps
// "__proto__" as an own key: no path walk may reach Object.prototype.
it("a __proto__ override path never writes Object.prototype", () => {
  const m = lolevMaster();
  const label: LabelFile = { ...newLabel(m), overrides: JSON.parse('{"name":{"__proto__":{"polluted":1}}}') };
  const promote = [{ kind: "promote", layerId: "name", layerName: "Name", path: "__proto__.polluted", from: undefined, to: 1 } as const];
  const clean = () => expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  try { applyPromotions(m, label, promote); } catch { /* a refusal is fine; a write is not */ }
  clean();
  pinPromoted(newLabel(m), promote);
  clean();
  // A walk that DELETES through __proto__ would strip Object.prototype.
  (Object.prototype as Record<string, unknown>).polluted = "builtin";
  try {
    patchLayers({ master: m, label }, [["name", { x: 1 }]]);
    expect(({} as Record<string, unknown>).polluted).toBe("builtin");
  } finally { delete (Object.prototype as Record<string, unknown>).polluted; }
});
