import { describe, expect, it } from "vitest";
import { inspectorProperties, resetInspectorProperty } from "../src/components/inspectorProperties";
import { addLabelLayer, overrideBadges, patchLayers, type Doc } from "../src/model/edit";
import { getPath } from "../src/model/merge";
import { packLabel, unpackLabel } from "../src/model/files";
import type { Layer, TextLayer } from "../src/model/layers";
import { resolveLayers } from "../src/model/resolveLayers";
import { pushed, redone, resetTo, undone } from "../src/history";
import { lolevMaster } from "./fixtures/lolevMaster";

function document(): Doc {
  const master = lolevMaster();
  master.variants = [
    { id: "first", name: "First", layers: { name: { size: 24, style: { fill: "#112233", strokeWidth: 3 } } } },
    { id: "second", name: "Second", layers: { name: { size: 32, style: { fill: "#445566" } } } },
  ];
  return { master, label: { formatVersion: 3, masterId: master.id, enabledVariants: ["second", "missing", "first"], values: {} } };
}
function layer(doc: Doc, id = "name"): Layer {
  return resolveLayers(doc.master, doc.label.enabledVariants, doc.label.values, doc.label.overrides,
    { keepDisabled: true }).layers.find((l) => l.id === id)!;
}
function properties(doc: Doc, id = "name") {
  return inspectorProperties(doc.master, doc.label, layer(doc, id));
}

describe("inspector property provenance", () => {
  it("reports inherited base values and winning variants per property in enable order", () => {
    const doc = document();
    const sources = properties(doc).find((p) => p.path === "style.fill")!;
    expect(sources.label).toBe("Fill");
    expect(sources.sources.map((s) => [s.kind, s.variantId])).toEqual([
      ["master", undefined], ["variant", "second"], ["variant", "first"],
    ]);
    expect(getPath(layer(doc), "style.fill")).toBe("#112233");
    const badges = overrideBadges(doc.master, doc.label, "name");
    expect(badges.variantSources?.["style.fill"]).toEqual({ id: "first", name: "First" });
    expect(badges.variantSources?.["style.strokeWidth"]).toEqual({ id: "first", name: "First" });
    expect(sources.sources.map((s) => s.value)).toEqual([
      getPath(doc.master.layers.find((l) => l.id === "name"), "style.fill"), "#445566", "#112233",
    ]);
    expect(properties(doc).find((p) => p.path === "align")?.sources).toMatchObject([{ kind: "master", resettable: false }]);
  });

  it("shows the master font before a layer's variant font override", () => {
    const doc = document();
    doc.master.fontFamily = "barlow-condensed";
    doc.master.variants[0].layers.name = { fontFamily: "poppins" };
    expect(properties(doc).find((p) => p.path === "fontFamily")?.sources.map((s) => [s.kind, s.value]))
      .toEqual([["master", "barlow-condensed"], ["variant", "poppins"]]);
  });

  it("reports label styling above variants without confusing filled content with block fill", () => {
    let doc = patchLayers(document(), [["name", { style: { fill: "#AABBCC", uppercase: false } }]]);
    doc = { ...doc, label: { ...doc.label, values: { name: "Filled beer" } } };
    expect(properties(doc).find((p) => p.path === "style.fill")?.sources.at(-1)?.kind).toBe("label");
    expect(properties(doc).find((p) => p.path === "lines")?.sources.at(-1)?.kind).toBe("value");
    expect(properties(doc).find((p) => p.path === "style.uppercase")?.sources.at(-1)?.kind).toBe("label");
  });

  it("attributes a name-following placeholder to the rename without offering a destructive reset", () => {
    const doc = document();
    const base = doc.master.layers.find((l) => l.id === "name") as TextLayer;
    base.placeholder = base.name;
    doc.label.overrides = { name: { name: "Beer title" } };
    expect((layer(doc) as TextLayer).placeholder).toBe("Beer title");
    expect(properties(doc).find((p) => p.path === "placeholder")?.sources.at(-1)).toEqual({
      kind: "label", resettable: false, value: "Beer title",
    });
  });

  it("keeps explicit unset values attributed to the label until their own reset", () => {
    const doc = document();
    const base = doc.master.layers.find((l) => l.id === "name") as TextLayer;
    base.width = 180;
    const edited = patchLayers(doc, [["name", { width: undefined }]]);
    expect((layer(edited) as TextLayer).width).toBeUndefined();
    expect(properties(edited).find((p) => p.path === "width")?.sources.at(-1)).toEqual({
      kind: "label", resettable: true, value: null,
    });
    const reset = resetInspectorProperty(edited, "name", "width", "label");
    expect((layer(reset) as TextLayer).width).toBe(180);
    expect(reset.master).toBe(edited.master);
  });

  it("names a different contributing variant for each badge, not the last variant with any edit", () => {
    const doc = document();
    doc.label.enabledVariants = ["first", "second"];
    const badges = overrideBadges(doc.master, doc.label, "name");
    expect(badges.variantSources?.size.name).toBe("Second");
    expect(badges.variantSources?.["style.strokeWidth"].name).toBe("First");
  });

  it("keeps attachments atomic but nested styling individually resettable", () => {
    const doc = patchLayers(document(), [["name", {
      guideX: { line: "left", edge: "right" }, style: { fill: "#ABCDEF", strokeWidth: 8 },
    }]]);
    const paths = properties(doc).map((p) => p.path);
    expect(paths).toContain("guideX");
    expect(paths).not.toContain("guideX.edge");
    const reset = resetInspectorProperty(doc, "name", "style.strokeWidth", "label");
    expect(reset.label.overrides?.name).toEqual({ guideX: { line: "left", edge: "right" }, style: { fill: "#ABCDEF" } });
    expect(getPath(layer(reset), "style.strokeWidth")).toBe(3);
  });
});

describe("isolated inspector property reset", () => {
  it("resets a label property without changing variants, other properties, content or peer layers", () => {
    const edited = patchLayers(document(), [
      ["name", { size: 45, style: { fill: "#AABBCC" } }], ["abv", { size: 45 }],
    ]);
    const doc = { ...edited, label: { ...edited.label, values: { name: "Beer" } } };
    const reset = resetInspectorProperty(doc, "name", "size", "label");
    expect(reset.master).toBe(doc.master);
    expect(reset.label.values).toBe(doc.label.values);
    expect(reset.label.overrides?.abv).toBe(doc.label.overrides?.abv);
    expect(reset.label.overrides?.name).toEqual({ style: { fill: "#AABBCC" } });
    expect((layer(reset) as TextLayer).size).toBe(24);
    expect((layer(doc) as TextLayer).size).toBe(45);
  });

  it("clears only the winning variant for a badge reset and reveals the preceding variant", () => {
    const doc = document();
    const reset = resetInspectorProperty(doc, "name", "style.fill", "variant");
    expect(getPath(layer(reset), "style.fill")).toBe("#445566");
    expect(reset.master.variants[1]).toBe(doc.master.variants[1]);
    expect(reset.master.variants[0].layers.name).toEqual({ size: 24, style: { strokeWidth: 3 } });
    expect(reset.label).toBe(doc.label);
    expect(getPath(layer(doc), "style.fill")).toBe("#112233");
  });

  it("resets an explicitly named lower variant without changing the current label value", () => {
    const doc = patchLayers(document(), [["name", { style: { fill: "#AABBCC" } }]]);
    const reset = resetInspectorProperty(doc, "name", "style.fill", "variant", "second");
    expect(reset.master.variants[0]).toBe(doc.master.variants[0]);
    expect(reset.master.variants[1].layers.name).toEqual({ size: 32 });
    expect(reset.label).toBe(doc.label);
    expect(getPath(layer(reset), "style.fill")).toBe("#AABBCC");
  });

  it("opens a distinct undo step that restores exactly the edited state, including variants", () => {
    const start = document();
    const edited = patchLayers(start, [["name", { size: 45 }]]);
    let history = pushed(resetTo(start), edited, false);
    const reset = resetInspectorProperty(edited, "name", "size", "label");
    history = pushed(history, reset, false);
    history = undone(history);
    expect(history.present).toBe(edited);
    expect((layer(history.present) as TextLayer).size).toBe(45);
    expect(redone(history).present).toBe(reset);
    const variantReset = resetInspectorProperty(edited, "name", "style.fill", "variant", "first");
    expect(undone(pushed(history, variantReset, false)).present).toBe(edited);
  });

  it("does not delete required fields from label-local or variant-local definitions", () => {
    const added = addLabelLayer(document(), "text");
    const own = layer(added.doc, added.id);
    expect(inspectorProperties(added.doc.master, added.doc.label, own).flatMap((p) => p.sources)
      .filter((s) => s.kind === "label").every((s) => !s.resettable)).toBe(true);
    expect(resetInspectorProperty(added.doc, added.id, "x", "label")).toBe(added.doc);
    const doc = document();
    doc.master.variants[0].layers.local = { ...own, id: "local" };
    expect(resetInspectorProperty(doc, "local", "x", "variant", "first")).toBe(doc);
    const edited = patchLayers(doc, [["local", { x: 123 }]]);
    const reset = resetInspectorProperty(edited, "local", "x", "label");
    expect(layer(reset, "local").x).toBe(own.x);
    expect(reset.master).toBe(doc.master);
  });

  it("can reset a property in a complete label override when a real inherited baseline exists", () => {
    const doc = document();
    const original = doc.master.layers.find((l) => l.id === "name")!;
    doc.label.overrides = { name: { ...original, x: 123 } };
    expect(properties(doc).find((p) => p.path === "x")?.sources.at(-1)?.resettable).toBe(true);
    const reset = resetInspectorProperty(doc, "name", "x", "label");
    expect(layer(reset).x).toBe(original.x);
    expect(reset.label.overrides?.name.kind).toBe(original.kind);
    expect(reset.master).toBe(doc.master);
    expect(overrideBadges(reset.master, reset.label, "name").label.has("x")).toBe(false);
    const restored = resetInspectorProperty(reset, "name", "style.fill", "label");
    const reopened = { master: restored.master, label: unpackLabel(packLabel(restored.label, {})).label! };
    expect(getPath(layer(reopened), "style.fill")).toBe("#112233");
    expect(layer(reopened).x).toBe(original.x);
    expect(properties(reopened).find(p => p.path === "style.fill")?.sources.at(-1)?.resettable).toBe(false);
    expect(resolveLayers(reopened.master, reopened.label.enabledVariants, {}, reopened.label.overrides).layers.at(-1)?.id).toBe("name");
    expect(layer(doc).x).toBe(123);
  });

  it("ignores stale, disabled and unsafe reset targets without falling back to another source", () => {
    const doc = document();
    expect(resetInspectorProperty(doc, "name", "style.fill", "variant", "missing")).toBe(doc);
    const disabled = { ...doc, label: { ...doc.label, enabledVariants: ["second"] } };
    expect(resetInspectorProperty(disabled, "name", "style.fill", "variant", "first")).toBe(disabled);
    expect(resetInspectorProperty(doc, "name", "style.__proto__.fill", "label")).toBe(doc);
    expect(resetInspectorProperty(doc, "missing", "size", "label")).toBe(doc);
    const owner = { ...doc.master.layers.find((l) => l.id === "name")!, id: "local" };
    doc.master.variants[0].layers.local = owner;
    const local = { ...doc, label: { ...doc.label, enabledVariants: ["second"], overrides: { local: owner } } };
    expect(resetInspectorProperty(local, "local", "x", "label")).toBe(local);
  });

  it("resets filled content independently of styling and keeps local layer definitions", () => {
    const added = addLabelLayer(document(), "text");
    const doc = { ...added.doc, label: { ...added.doc.label, values: { [added.id]: "Local beer", name: "Other" } } };
    const reset = resetInspectorProperty(doc, added.id, "lines", "value");
    expect(reset.label.values).toEqual({ name: "Other" });
    expect(reset.label.overrides).toBe(doc.label.overrides);
    expect(reset.master).toBe(doc.master);
    expect(layer(reset, added.id).kind).toBe("text");
  });
});
