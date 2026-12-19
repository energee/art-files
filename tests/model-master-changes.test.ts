// model-master-changes.test.ts — the itemised master diff behind the Save
// Master review (docs/plans/label-first-editing.md, Task 6). `masterChanges`
// answers "what is this save about to write?": the structural and fill-contract
// edits already sitting in the edited master, plus the label's own overrides
// offered for PROMOTION into the template. Pure — the dialog does the rendering.
import { describe, expect, it } from "vitest";
import { applyPromotions, bindingPatch, masterChanges, setValue, showVersion, addLayer, addVariant, removeVariant, renameVariant, setLayerIn, moveLayers, patchLayer, removeLayer, setLabelOverride } from "../src/model/edit";
import { lolevMaster } from "./fixtures/lolevMaster";
import { resolveLayers } from "../src/model/resolveLayers";
import { hAnchorOf, vAnchorOf, type LabelFile, type Layer, type Master } from "../src/model/layers";

const newLabel = (master: Master): LabelFile =>
  ({ formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} });

describe("masterChanges", () => {
  it("an untouched master with a clean label yields nothing", () => {
    const m = lolevMaster();
    expect(masterChanges(m, m, newLabel(m))).toEqual([]);
  });

  it("reports a rename and a property edit as two entries", () => {
    const base = lolevMaster();
    const was = base.layers.find((l) => l.id === "name") as { name: string };
    let edited = patchLayer(base, "name", { name: "Beer name" });
    edited = patchLayer(edited, "styleLine", { x: 42 });
    expect(masterChanges(base, edited, newLabel(base))).toEqual([
      { kind: "renamed", layerId: "name", layerName: "Beer name", from: was.name, to: "Beer name" },
      { kind: "property", layerId: "styleLine", layerName: "Style", path: "x",
        from: (base.layers.find((l) => l.id === "styleLine") as { x: number }).x, to: 42 },
    ]);
  });

  it("reports an added, a removed and a reordered layer", () => {
    const base = lolevMaster();
    const added = addLayer(base, "text");
    const edited = removeLayer(added.master, "styleLine");
    const kinds = masterChanges(base, edited, newLabel(base)).map((c) => `${c.kind}:${c.layerId}`);
    expect(kinds).toContain(`added:${added.id}`);
    expect(kinds).toContain("removed:styleLine");

    const moved = moveLayers(base, ["name"], "name", 1);
    expect(masterChanges(base, moved, newLabel(base)).some((c) => c.kind === "moved")).toBe(true);
  });

  it("reports only the layer that moved, not every layer it displaced (#99)", () => {
    const base = lolevMaster();
    const last = base.layers[base.layers.length - 1].id;
    const edited = moveLayers(base, [last], last, -base.layers.length);
    expect(edited.layers[0].id).toBe(last);
    expect(masterChanges(base, edited, newLabel(base)).filter((c) => c.kind === "moved")
      .map((c) => c.layerId)).toEqual([last]);
  });

  it("reports the smallest set of moved layers when two travel apart", () => {
    const base = lolevMaster();
    const ids = base.layers.map((l) => l.id);
    // Swap the first and last: two layers left their places, the rest kept theirs.
    const edited = { ...base, layers: [base.layers[ids.length - 1], ...base.layers.slice(1, -1), base.layers[0]] };
    expect(masterChanges(base, edited, newLabel(base)).filter((c) => c.kind === "moved")
      .map((c) => c.layerId).sort()).toEqual([ids[0], ids[ids.length - 1]].sort());
  });

  it("offers each label override as a promote entry, with the master's current value", () => {
    const base = lolevMaster();
    const label = setLabelOverride(newLabel(base), "name", { x: 300, style: { fill: "#FF0000" } });
    const cur = base.layers.find((l) => l.id === "name") as { name: string; x: number; style: { fill: string } };
    expect(masterChanges(base, base, label)).toEqual([
      { kind: "promote", layerId: "name", layerName: cur.name, path: "x", from: cur.x, to: 300 },
      { kind: "promote", layerId: "name", layerName: cur.name, path: "style.fill",
        from: cur.style.fill, to: "#FF0000" },
    ]);
  });

  it("skips an override that already matches the master", () => {
    const base = lolevMaster();
    const cur = base.layers.find((l) => l.id === "name") as { x: number };
    const label = setLabelOverride(newLabel(base), "name", { x: cur.x });
    expect(masterChanges(base, base, label)).toEqual([]);
  });

  it("ignores an override for a layer the master no longer has", () => {
    const base = lolevMaster();
    const label = setLabelOverride(newLabel(base), "ghost", { x: 1 });
    expect(masterChanges(base, base, label)).toEqual([]);
  });
});

describe("applyPromotions", () => {
  it("offers a filled value as a promote row on the layer's content path", () => {
    const base = lolevMaster();
    const label = setValue(newLabel(base), "description", []);
    const row = masterChanges(base, base, label)
      .find((c) => c.kind === "promote" && c.layerId === "description");
    expect(row).toMatchObject({ path: "lines", to: [], source: "value" });
  });

  it("does not offer a value that already equals the template", () => {
    const base = lolevMaster();
    const cur = base.layers.find((l) => l.id === "description")!;
    const label = setValue(newLabel(base), "description", structuredClone((cur as { lines: unknown }).lines) as never);
    expect(masterChanges(base, base, label).some((c) => c.layerId === "description")).toBe(false);
  });

  it("promotes a value into the master and drops it from the label", () => {
    const base = lolevMaster();
    const label = setValue(newLabel(base), "description", []);
    const promote = masterChanges(base, base, label).filter((c) => c.layerId === "description");
    const r = applyPromotions(base, label, promote);
    expect((r.master.layers.find((l) => l.id === "description") as { lines: unknown[] }).lines).toEqual([]);
    expect(r.label.values.description).toBeUndefined();
  });

  it("writes exactly the promoted paths into the master and drops them from the label", () => {
    const base = lolevMaster();
    const label = setLabelOverride(newLabel(base), "name", { x: 300, style: { fill: "#FF0000" } });
    const promote = masterChanges(base, base, label).filter((c) => c.path === "x");
    const r = applyPromotions(base, label, promote);
    expect((r.master.layers.find((l) => l.id === "name") as { x: number }).x).toBe(300);
    // The unpromoted one stays the label's own.
    expect(r.label.overrides?.name).toEqual({ style: { fill: "#FF0000" } });
  });

  it("drops the overrides key entirely once nothing is left", () => {
    const base = lolevMaster();
    const label = setLabelOverride(newLabel(base), "name", { x: 300 });
    const r = applyPromotions(base, label, masterChanges(base, base, label));
    expect(r.label.overrides).toBeUndefined();
  });

  it.each([undefined, "collab"])("promotes a target and its hidden dependent together into %s", (target) => {
    const base = patchLayer(lolevMaster(), "styleLine", { y: { below: "name", gap: 4 } });
    const label = setLabelOverride(
      setLabelOverride({ ...newLabel(base), enabledVariants: target ? [target] : [] }, "name", { enabled: false }),
      "styleLine", { enabled: false },
    );
    const result = applyPromotions(base, label, masterChanges(base, base, label, target), target);
    const resolved = resolveLayers(result.master, label.enabledVariants, {}, result.label.overrides);
    expect(resolved.layers.some((l) => l.id === "name" || l.id === "styleLine")).toBe(false);
    expect(result.label.overrides).toBeUndefined();
    expect(base.layers.find((l) => l.id === "name")!.enabled).toBe(true);
  });

  it("still refuses a promotion that leaves an enabled dependent without its target", () => {
    const base = patchLayer(lolevMaster(), "styleLine", { y: { below: "name", gap: 4 } });
    const label = setLabelOverride(newLabel(base), "name", { enabled: false });
    expect(() => applyPromotions(base, label, masterChanges(base, base, label))).toThrow(/disabled layer/);
    expect(base.layers.find((l) => l.id === "name")!.enabled).toBe(true);
    expect(label.overrides?.name).toEqual({ enabled: false });
  });

  it("promoting nothing changes nothing", () => {
    const base = lolevMaster();
    const label = setLabelOverride(newLabel(base), "name", { x: 300 });
    const r = applyPromotions(base, label, []);
    expect(r.master).toEqual(base);
    expect(r.label).toEqual(label);
  });
});

// --- Task 12: promotion targets the version you switched to ----------------
// Enabling a variant means "show me this version". CHANGING it means switching
// to it, which is a separate, explicit act — so promotion defaults to the base
// master and only writes a variant while that variant is the working version.
describe("a variant as the promotion target", () => {
  const collabOn = (base: Master): LabelFile =>
    ({ ...newLabel(base), enabledVariants: ["collab"] });

  it("compares a promote row against the version it targets, not the base", () => {
    // The shipped Collab variant only ADDS layers, so give it an override of
    // a master layer to have two baselines to tell apart.
    const base = setLayerIn(lolevMaster(), "collab", "name", { x: 222 });
    const label = setLabelOverride(collabOn(base), "name", { x: 999 });
    const from = (c: { from?: unknown }) => c.from;
    expect(masterChanges(base, base, label).map(from))
      .toEqual([(lolevMaster().layers.find((l) => l.id === "name") as { x: number }).x]);
    expect(masterChanges(base, base, label, "collab").map(from)).toEqual([222]);
  });

  it("writes a promotion into the variant's diff, leaving the base master alone", () => {
    const base = lolevMaster();
    const label = setLabelOverride(collabOn(base), "name", { x: 300 });
    const promote = masterChanges(base, base, label, "collab");
    const r = applyPromotions(base, label, promote, "collab");
    expect(r.master.layers).toEqual(base.layers);
    expect((r.master.variants.find((v) => v.id === "collab")!.layers.name as { x: number }).x).toBe(300);
    expect(r.label.overrides).toBeUndefined();
  });

  it("writes into the base master when no version is switched to", () => {
    const base = lolevMaster();
    const label = setLabelOverride(collabOn(base), "name", { x: 300 });
    const r = applyPromotions(base, label, masterChanges(base, base, label), undefined);
    expect((r.master.layers.find((l) => l.id === "name") as { x: number }).x).toBe(300);
    expect(r.master.variants).toEqual(base.variants);
  });
});

// The review is the ONLY thing between an edit and the template, and
// `masterDirty` is now its length — so a change it cannot see is a change that
// gets saved unannounced, or worse, cannot be saved at all because Save Master
// never lights up. Variants live in the same .master file and count.
describe("changes inside the variants", () => {
  it("reports a new variant", () => {
    const base = lolevMaster();
    const { master: edited, id } = addVariant(base, "Barrel-aged");
    expect(masterChanges(base, edited, newLabel(base)))
      .toEqual([{ kind: "added", layerId: id, layerName: "Barrel-aged" }]);
  });

  it("reports a removed and a renamed variant", () => {
    const base = lolevMaster();
    expect(masterChanges(base, removeVariant(base, "collab"), newLabel(base)))
      .toEqual([{ kind: "removed", layerId: "collab", layerName: "Collab" }]);
    expect(masterChanges(base, renameVariant(base, "collab", "Collaboration"), newLabel(base)))
      .toEqual([{ kind: "renamed", layerId: "collab", layerName: "Collaboration",
        from: "Collab", to: "Collaboration" }]);
  });

  it("reports a fill-contract edit made inside a variant", () => {
    const base = lolevMaster();
    // collabLead is a layer the variant ADDS, so patchLayer writes the variant.
    const edited = patchLayer(base, "collabLead", { placeholder: "Lead" });
    expect(masterChanges(base, edited, newLabel(base))).toEqual([
      { kind: "property", layerId: "collabLead", layerName: "Lead-in",
        path: "placeholder", from: undefined, to: "Lead" },
    ]);
  });

  it("reports reordering a variant's added layers (#198)", () => {
    const base = lolevMaster();
    const edited = moveLayers(base, ["collabLead"], "collabLead", 1);
    expect(masterChanges(base, edited, newLabel(base))).toEqual([
      { kind: "moved", layerId: "collabLead", layerName: "Lead-in" },
    ]);
  });

  it("reports a variant's override of a master layer", () => {
    const base = lolevMaster();
    const edited = setLayerIn(base, "collab", "name", { x: 222 });
    expect(masterChanges(base, edited, newLabel(base))).toEqual([
      { kind: "property", layerId: "name", layerName: "Name", path: "x",
        from: undefined, to: 222 },
    ]);
  });
});

// The master Select is a VERSION picker: what it names is what you see.
// Switching to Collab shows Collab; going back to the base hides it again.
// Leaving that to the chips meant switching back to the master still drew the
// variant's layers, which is not what "back to Lolev" says.
describe("showVersion", () => {
  const base = lolevMaster();
  const on = (ids: string[]): LabelFile => ({ ...newLabel(base), enabledVariants: ids });

  it("turns the version you switch to on", () => {
    expect(showVersion(on([]), null, "collab").enabledVariants).toEqual(["collab"]);
  });

  it("turns the version you switch away from off", () => {
    expect(showVersion(on(["collab"]), "collab", null).enabledVariants).toEqual([]);
  });

  it("swaps one version for another", () => {
    expect(showVersion(on(["collab"]), "collab", "barrel").enabledVariants).toEqual(["barrel"]);
  });

  it("leaves variants it was not switching between alone", () => {
    // A label can still show more than one version at once — the chips say so,
    // and this only moves the one being switched.
    expect(showVersion(on(["other", "collab"]), "collab", null).enabledVariants).toEqual(["other"]);
  });

  it("is a no-op when the version does not change", () => {
    const label = on(["collab"]);
    expect(showVersion(label, "collab", "collab")).toBe(label);
  });
});

// --- A promoted CLEAR keeps its tombstone in a variant -----------------------
// Deleting a key from a variant's diff means "inherit from the master", which
// is the opposite of what clearing an inherited property asked for. Only the
// base master, which owns the property outright, may clear by deletion.
describe("promoting an explicit unset", () => {
  const collabOn = (base: Master): LabelFile =>
    ({ ...newLabel(base), enabledVariants: ["collab"] });

  it("keeps a null tombstone when the target is a variant", () => {
    const base = lolevMaster();
    const had = (base.layers.find((l) => l.id === "warning") as { width: number }).width;
    expect(typeof had).toBe("number");
    const label = setLabelOverride(collabOn(base), "warning", { width: undefined });
    expect(label.overrides?.warning).toEqual({ width: null });

    const r = applyPromotions(base, label, masterChanges(base, base, label, "collab"), "collab");
    expect(r.master.variants.find((v) => v.id === "collab")!.layers.warning).toEqual({ width: null });
    expect((r.master.layers.find((l) => l.id === "warning") as { width: number }).width).toBe(had);
    const seen = resolveLayers(r.master, ["collab"], {}, r.label.overrides, { keepDisabled: true })
      .layers.find((l) => l.id === "warning") as { width?: number };
    expect(seen.width).toBeUndefined();
  });

  // A variant-ADDED layer's entry is the whole layer, not a diff: nothing
  // under it to inherit, so a null there is just a broken value that every
  // raw read of the entry (rowBoxes over a switched-off version) trips on.
  it("clears by deletion on a layer the target variant added", () => {
    const base = patchLayer(lolevMaster(), "collabLeft", { guideX: { line: "left", edge: "left" }, x: 0 });
    const label = setLabelOverride(collabOn(base), "collabLeft", { guideX: undefined });
    const r = applyPromotions(base, label, masterChanges(base, base, label, "collab"), "collab");
    const entry = r.master.variants.find((v) => v.id === "collab")!.layers.collabLeft as Layer;
    expect(entry).not.toHaveProperty("guideX");
    expect(hAnchorOf(entry)).toBe(entry.anchor);
  });

  it("reads a null guide as no guide", () => {
    expect(hAnchorOf({ guideX: null as never, anchor: "right" })).toBe("right");
    expect(vAnchorOf({ guideY: null as never, vAnchor: "bottom" })).toBe("bottom");
  });

  it("still clears by deletion when the target is the base master", () => {
    const base = lolevMaster();
    const label = setLabelOverride(newLabel(base), "warning", { width: undefined });
    const r = applyPromotions(base, label, masterChanges(base, base, label), undefined);
    expect(r.master.layers.find((l) => l.id === "warning")).not.toHaveProperty("width");
  });
});

// Issue #92: a binding is one value, not three. Splitting `{to, side, gap}`
// into three promote rows applied each through patchLayer → parseMaster, and
// the first wrote `{binding:{to}}` — "invalid binding", and Save Master threw.
describe("promoting a layer binding", () => {
  const styleLine = (m: Master) => m.layers.find((l) => l.id === "styleLine")!;

  it("offers an edge binding as ONE promote row and writes it whole", () => {
    const base = lolevMaster();
    const patch = bindingPatch(styleLine(base), "name", "bottom", { x: 100, y: 200, w: 50, h: 12 });
    const label = setLabelOverride(newLabel(base), "styleLine", { ...patch, binding: { to: "name", side: "bottom", gap: 4 } });
    const rows = masterChanges(base, base, label).filter((c) => c.kind === "promote");
    expect(rows.filter((c) => c.path?.startsWith("binding"))).toEqual([
      expect.objectContaining({ path: "binding", to: { to: "name", side: "bottom", gap: 4 } }),
    ]);
    const r = applyPromotions(base, label, rows);
    expect(styleLine(r.master).binding).toEqual({ to: "name", side: "bottom", gap: 4 });
    expect(r.label.overrides).toBeUndefined();
  });

  it.each([undefined, "collab"])("promotes a legacy binding's axis switch into %s", (target) => {
    const base = patchLayer(lolevMaster(), "styleLine", { y: { below: "name", gap: 3 } });
    const patch = bindingPatch(styleLine(base), "name", "right", { x: 100, y: 200, w: 50, h: 12 });
    const label = setLabelOverride(
      { ...newLabel(base), enabledVariants: target ? [target] : [] }, "styleLine", patch,
    );
    const result = applyPromotions(base, label, masterChanges(base, base, label, target), target);
    const layer = resolveLayers(result.master, label.enabledVariants, {}).layers.find((l) => l.id === "styleLine")!;
    expect(layer).toMatchObject({ y: 200, x: 100, binding: { to: "name", side: "right", gap: 3 } });
    expect(result.label.overrides).toBeUndefined();
  });

  it("treats a legacy `{below, gap}` y the same way", () => {
    const base = lolevMaster();
    const label = setLabelOverride(newLabel(base), "styleLine", { y: { below: "name", gap: 3 } });
    const rows = masterChanges(base, base, label).filter((c) => c.kind === "promote");
    expect(rows.map((c) => c.path)).toEqual(["y"]);
    const r = applyPromotions(base, label, rows);
    expect(styleLine(r.master).y).toEqual({ below: "name", gap: 3 });
  });
});

it("lists changed master settings before saving (#268)", () => {
  const base = lolevMaster();
  const edited = { ...base, guides: { ...base.guides, top: 30 }, physical: { ...base.physical, bleedIn: 0.1 } };
  expect(masterChanges(base, edited, newLabel(base))).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "property", path: "guides.top", to: 30 }),
    expect.objectContaining({ kind: "property", path: "physical.bleedIn", to: 0.1 }),
  ]));
});
it("reports a removed variant override as returning to the base value (#273)", () => {
  const base = lolevMaster();
  base.variants[0].layers.name = { x: 5 };
  const edited = structuredClone(base);
  delete edited.variants[0].layers.name;
  const changes = masterChanges(base, edited, newLabel(base));
  expect(changes).toEqual([expect.objectContaining({ kind: "property", layerId: "name", path: "x", from: 5,
    to: base.layers.find((l) => l.id === "name")!.x })]);
});

it("automatic variant names stay unique after deletion (#341)", () => {
  let m = lolevMaster();
  m = addVariant(m, "Variant 1").master;
  m = addVariant(m, "Variant 3").master;
  const added = addVariant(m);
  expect(added.master.variants.at(-1)?.name).toBe("Variant 2");
});
