// mastersave-review-dom.test.tsx — DOM behavior of MasterSaveReview
// (src/components/MasterSaveReview.tsx): the dialog standing between an edit
// and the template (docs/plans/label-first-editing.md, Task 7). It renders
// masterChanges() grouped by layer — structural rows as plain text (they
// are ALREADY in the master; undoing one is ⌘Z's job, not a save option),
// promote rows with a checkbox, off by default — and hands back exactly the
// promote rows that were ticked. Same react-dom/client + act harness as
// masterpicker-dom.test.tsx; no @testing-library/react in this repo.
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MasterSaveReview } from "../src/components/MasterSaveReview";
import { applyPromotions, masterChanges, patchLayers, type MasterChange } from "../src/model/edit";
import type { ImageLayer, LabelFile, Master } from "../src/model/layers";
import { lolevMaster } from "./fixtures/lolevMaster";
import { ART, BLEED_SHIFT } from "../src/layout";
import { setLanguage, type Language } from "../src/i18n";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => { root.unmount(); });
  container.remove();
  await setLanguage("en");
});

const changes: MasterChange[] = [
  { kind: "renamed", layerId: "name", layerName: "Beer name", from: "Name", to: "Beer name" },
  { kind: "property", layerId: "styleLine", layerName: "Style", path: "placeholder", from: "Style", to: "Sub-style" },
  { kind: "promote", layerId: "name", layerName: "Beer name", path: "x", from: 100, to: 300 },
  { kind: "promote", layerId: "name", layerName: "Beer name", path: "style.fill", from: "#F3CD80", to: "#FF0000" },
];

function render(props: Partial<Parameters<typeof MasterSaveReview>[0]> = {}) {
  const full: Parameters<typeof MasterSaveReview>[0] = {
    open: true, changes, onCancel: vi.fn(), onConfirm: vi.fn(), ...props,
  };
  act(() => { root.render(createElement(MasterSaveReview, full)); });
  return full;
}

// Rows are found by `data-row`, not `id`: base-ui's Checkbox mints its own
// id, and a dotted path like `style.fill` would parse as id-plus-class anyway.
const box = (row: string) => document.querySelector<HTMLElement>(`[data-row="${row}"]`)!;
/** base-ui backs each Checkbox with a hidden native input and listens there;
 *  a click on the visible span is not a real pointer interaction in happy-dom. */
const tick = (row: string) =>
  act(() => {
    const disclosure = box(row).closest("details");
    if (disclosure && !disclosure.open) disclosure.querySelector("summary")!.click();
    box(row).closest("label")!.querySelector("input")!.click();
  });
const button = (text: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.textContent?.trim() === text)!;

describe("MasterSaveReview", () => {
  it.each([
    ["en", "Shared master changes", "Label-only unless selected", "Included in this save. Cancel and undo an edit to leave it out."],
    ["de", "Gemeinsame Master-Änderungen", "Ohne Auswahl nur für dieses Etikett", "Wird mitgespeichert. Zum Ausschließen abbrechen und die Änderung rückgängig machen."],
    ["es", "Cambios del maestro compartido", "Solo en esta etiqueta salvo selección", "Se incluyen al guardar. Para excluir un cambio, cancela y deshazlo."],
    ["fr", "Modifications du modèle partagé", "Propres à cette étiquette sauf sélection", "Incluses dans cet enregistrement. Pour exclure une modification, annulez puis défaites-la."],
    ["pt", "Alterações do modelo compartilhado", "Apenas neste rótulo, salvo seleção", "Incluídas ao salvar. Para excluir uma alteração, cancele e desfaça-a."],
  ])("distinguishes shared and label-only scope in %s without selecting private changes", async (language, shared, privateScope, explanation) => {
    await setLanguage(language as Language);
    render();
    expect([...document.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual([shared]);
    expect(document.querySelector("details > summary")?.textContent).toContain(privateScope);
    expect(document.body.textContent).toContain(explanation);
    expect(box("promote-name-x").getAttribute("aria-checked")).toBe("false");
    expect(box("promote-name-style.fill").getAttribute("aria-checked")).toBe("false");
  });

  it("keeps a renamed layer private until its name is explicitly promoted", () => {
    const master = lolevMaster();
    const label: LabelFile = { formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} };
    const renamed = patchLayers({ master, label }, [["name", { name: "Batch-only name" }]]);
    expect(renamed.master).toBe(master);
    const originalName = master.layers.find((layer) => layer.id === "name")!.name;
    const changes = masterChanges(master, renamed.master, renamed.label);
    const props = render({ as: true, changes, impact: { before: master, ...renamed } });
    expect(box("promote-name-name").closest("label")?.textContent)
      .toContain(`Layer name: ${originalName} → Batch-only name`);
    expect(box("promote-name-name").getAttribute("aria-checked")).toBe("false");
    act(() => button("Save Master As").click());
    expect(props.onConfirm).toHaveBeenLastCalledWith([], []);
    expect(master.layers.find((layer) => layer.id === "name")!.name).toBe(originalName);
    tick("promote-name-name");
    act(() => button("Save Master As").click());
    const [selected] = vi.mocked(props.onConfirm).mock.calls.at(-1)!;
    const promoted = applyPromotions(renamed.master, renamed.label, selected);
    expect(promoted.master.layers.find((layer) => layer.id === "name")!.name).toBe("Batch-only name");
    expect(promoted.label.overrides?.name?.name).toBeUndefined();
  });

  it("requires fresh consent when a reviewed property changes again under the same row", () => {
    const props = render({ changes: changes.slice(2) });
    tick("promote-name-x");
    expect(box("promote-name-x").getAttribute("aria-checked")).toBe("true");
    const revised = { ...changes[2], to: 450 };
    render({ changes: [revised, changes[3]], onConfirm: props.onConfirm });
    expect(box("promote-name-x").getAttribute("aria-checked")).toBe("false");
    expect(button("Save Master").disabled).toBe(true);
    act(() => button("Save Master").click());
    expect(props.onConfirm).not.toHaveBeenCalled();
    tick("promote-name-x");
    act(() => button("Save Master").click());
    expect(props.onConfirm).toHaveBeenCalledExactlyOnceWith([revised], []);
  });

  it("keeps promotions selected when their disclosure closes during a shared save", () => {
    const props = render();
    const disclosure = box("promote-name-x").closest("details")!;
    expect(disclosure.open).toBe(false);
    tick("promote-name-x");
    expect(disclosure.open).toBe(true);
    act(() => disclosure.querySelector("summary")!.click());
    expect(disclosure.open).toBe(false);
    expect(disclosure.querySelector("summary")?.textContent).toContain("1 of 2 selected");
    act(() => button("Save Master").click());
    expect(props.onConfirm).toHaveBeenCalledWith([changes[2]], []);
  });

  it("keeps the count of private label edits separate from required shared file choices", () => {
    const master = lolevMaster();
    const image = { ...master.layers.find((layer) => layer.id === "logo"), asset: "" } as ImageLayer;
    master.layers = [image];
    master.variants = [];
    const label: LabelFile = { formatVersion: 3, masterId: master.id, enabledVariants: [], values: { logo: "new" } };
    const file = { name: "new.svg", bytes: new Uint8Array([1]) };
    const props = render({ as: true, changes: masterChanges(master, master, label),
      impact: { before: master, master, label, assetsFor: () => ({ customImages: { new: file } }) } });
    expect(document.body.textContent).toContain("Label-only changes kept on this label: 1");
    tick("custom:new");
    expect(document.body.textContent).toContain("Label-only changes kept on this label: 1");
    tick("promote-logo-asset-value");
    expect(document.body.textContent).toContain("Label-only changes kept on this label: 0");
    tick("promote-logo-asset-value");
    expect(document.body.textContent).toContain("Label-only changes kept on this label: 1");
    act(() => button("Save Master As").click());
    expect(props.onConfirm).toHaveBeenCalledWith([], [expect.objectContaining({ key: "custom:new" })]);
  });

  it("promotes all label properties without sharing the label's artwork", () => {
    const master = lolevMaster();
    master.layers = master.layers.filter((layer) => layer.id === "name" || layer.id === "description");
    master.variants = [];
    const label: LabelFile = {
      formatVersion: 3, masterId: master.id, enabledVariants: [], values: {},
      overrides: { name: { x: 300 }, description: { x: 350 } },
    };
    const changes = masterChanges(master, master, label);
    const texture = { name: "private.png", bytes: new Uint8Array([1]) };
    const props = render({ as: true, changes,
      impact: { before: master, master, label, assetsFor: () => ({ texture }) } });
    tick("all");
    expect(box("page:texture").getAttribute("aria-checked")).toBe("false");
    expect(box("all").getAttribute("aria-checked")).toBe("true");
    act(() => button("Save Master As").click());
    expect(props.onConfirm).toHaveBeenCalledWith(changes, []);
  });

  it("offers whole additions unchecked and submits only the selected addition", () => {
    const additions: MasterChange[] = [
      { kind: "promote", source: "layer", layerId: "paste-one", layerName: "Pasted logo", to: { kind: "image" } },
      { kind: "promote", source: "layer", layerId: "paste-two", layerName: "Private logo", to: { kind: "image" } },
    ];
    const props = render({ changes: additions, target: "Collab" });
    expect(document.body.textContent).toContain("Include whole layer in master");
    expect(document.body.textContent).toContain("Collab variant");
    expect(button("Save Master").disabled).toBe(true);
    expect(box("promote-paste-one-layer").getAttribute("aria-checked")).toBe("false");
    expect(box("promote-paste-two-layer").getAttribute("aria-checked")).toBe("false");
    tick("promote-paste-one-layer");
    act(() => { button("Save Master").click(); });
    expect(props.onConfirm).toHaveBeenCalledWith([additions[0]], []);
  });
  it("lists every change under its layer", () => {
    render();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Placeholder: Style → Sub-style");
    expect(box("promote-name-style.fill").closest("fieldset")?.textContent).toContain("Beer name");
    expect(box("promote-name-style.fill").closest("label")?.textContent).toContain("Fill: #F3CD80 → #FF0000");
    expect(box("all").closest("label")?.textContent).toContain("Select all label changes");
  });

  // A layer can hold BOTH an override and a fill value on the same path
  // ("lines" for text), and the two promote rows collided on one key — so one
  // checkbox drove both and React warned about duplicate children.
  it("keeps an override and a fill value on the same path apart", () => {
    const same: MasterChange[] = [
      { kind: "promote", layerId: "name", layerName: "Beer name", path: "lines",
        from: [{ text: "Ale" }], to: [{ text: "Ale", bold: true }] },
      { kind: "promote", layerId: "name", layerName: "Beer name", path: "lines",
        from: [{ text: "Ale" }], to: [{ text: "Juniper" }], source: "value" },
    ];
    const props = render({ changes: same });
    expect(box("promote-name-lines-value").closest("label")?.textContent).toContain('Filled value: "Ale" → "Juniper"');
    expect(box("promote-name-lines").closest("label")?.textContent).toContain("Text formatting changed");
    tick("promote-name-lines-value");
    act(() => { button("Save Master").click(); });
    expect(props.onConfirm).toHaveBeenCalledWith([same[1]], []);
  });

  // #130: an edited line is one removed and one added entry at the same
  // count, which fell back to the bare counts — "lines: 1 → 1" says nothing.
  it("names the line an edit replaced instead of printing 1 → 1 (#130)", () => {
    render({ changes: [{ kind: "property", layerId: "name", layerName: "Beer name", path: "lines",
      from: [{ text: "Labradorite" }], to: [{ text: "Moonstone" }] }] });
    expect(document.body.textContent).toContain('Text: "Labradorite" → "Moonstone"');
  });

  it("shows the new order when a filled description moves repeated lines without changing the count", () => {
    const hops = { text: "Hops" }, malt = { text: "Malt" };
    render({ changes: [{ kind: "promote", layerId: "desc", layerName: "Description", path: "lines",
      source: "value", from: [hops, malt, hops], to: [hops, hops, malt] }] });
    expect(box("promote-desc-lines-value").closest("label")?.textContent)
      .toContain('"Hops\nMalt\nHops" → "Hops\nHops\nMalt"');
  });

  // A structural row offers no choice, so it shows none: no disabled,
  // pre-checked box that looks like a control that doesn't work.
  // A guide reads as the inspector's guide row does, not as JSON carrying
  // the custom line's random id.
  it("names a promoted guide the way the inspector does", () => {
    render({ unit: "pt", changes: [{ kind: "promote", layerId: "name", layerName: "Beer name", path: "guideX",
      from: "left", to: { line: { id: 3940512, point: 100 + ART.x - BLEED_SHIFT }, edge: "center" } }] });
    const text = document.body.textContent ?? "";
    expect(text).toContain("X: Left edge to Left guide");
    expect(text).toContain("X: Horizontal center to Vertical guide at 100.00 pt");
    expect(text).not.toContain("3940512");
  });

  it("lists structural rows as plain text, and leaves promotions off", () => {
    render();
    expect(box("renamed-name").getAttribute("role")).toBeNull();
    expect(box("renamed-name").querySelector("[role=checkbox]")).toBeNull();
    expect(box("renamed-name").textContent).toContain('Renamed from "Name"');
    expect(box("property-styleLine-placeholder").querySelector("[role=checkbox]")).toBeNull();
    const shared = document.querySelector('section[aria-label="Shared master changes"]')!;
    expect(shared.contains(box("renamed-name"))).toBe(true);
    expect(shared.querySelector("[role=checkbox]")).toBeNull();
    expect(shared.contains(box("promote-name-x"))).toBe(false);
    expect(box("promote-name-x").getAttribute("aria-disabled")).toBeNull();
    expect(box("promote-name-x").getAttribute("aria-checked")).toBe("false");
    expect(box("promote-name-style.fill").getAttribute("aria-checked")).toBe("false");
  });

  // Reviewing a long delta one tick at a time is the common case for a
  // wholesale "make the label the template" save.
  it("shows a mixed selection, then selects all and prevents an empty overwrite when cleared", () => {
    const props = render({ changes: changes.slice(2) });
    const save = button("Save Master");
    const hint = "Select changes to share, or cancel and save only this label.";
    expect(document.body.textContent).toContain(hint);
    tick("promote-name-x");
    expect(document.body.textContent).not.toContain(hint);
    expect(box("all").getAttribute("aria-checked")).toBe("mixed");
    expect(document.body.textContent).toContain("1 of 2 selected");
    expect(save.disabled).toBe(false);
    tick("all");
    expect(document.body.textContent).toContain("2 of 2 selected");
    tick("all");
    act(() => save.click());
    expect(save.disabled).toBe(true);
    expect(document.body.textContent).toContain(hint);
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it("allows a new master without including any label changes or naming the original as its destination", () => {
    const props = render({ as: true, file: "/work/original.master", changes: changes.slice(2) });
    expect(document.body.textContent).not.toContain("original.master");
    act(() => button("Save Master As").click());
    expect(props.onConfirm).toHaveBeenCalledWith([], []);
  });

  it("ticks and unticks every promotion at once", () => {
    const p = render();
    tick("all");
    expect(box("promote-name-x").getAttribute("aria-checked")).toBe("true");
    expect(box("promote-name-style.fill").getAttribute("aria-checked")).toBe("true");
    tick("all");
    expect(box("promote-name-x").getAttribute("aria-checked")).toBe("false");
    act(() => { button("Save Master").click(); });
    expect(p.onConfirm).toHaveBeenCalledWith([], []);
  });

  it("offers no all-tick when there is nothing to promote", () => {
    render({ changes: changes.slice(0, 2) });
    expect(document.querySelector("[data-row=all]")).toBeNull();
  });

  it("cancelling confirms nothing", () => {
    const p = render();
    act(() => { button("Cancel").click(); });
    expect(p.onCancel).toHaveBeenCalled();
    expect(p.onConfirm).not.toHaveBeenCalled();
  });

  it("confirms with exactly the promotions that were ticked", () => {
    const p = render();
    tick("promote-name-style.fill");
    act(() => { button("Save Master").click(); });
    expect(p.onConfirm).toHaveBeenCalledWith([changes[3]], []);
  });

  it("a structural-only save confirms with no promotions", () => {
    const p = render({ changes: changes.slice(0, 2) });
    act(() => { button("Save Master").click(); });
    expect(p.onConfirm).toHaveBeenCalledWith([], []);
  });

  it.each([
    { file: "/designs/Original.master", expected: "Save destination: /designs/Original.master" },
    { as: true, file: "/designs/Original.master", expected: "Save an independent master to a new destination or download a copy." },
    { expected: "No original file is connected. Saving opens a file picker or downloads a copy." },
  ])("identifies the actual save destination without implying an unbound overwrite ($expected)", (props) => {
    render(props);
    expect(document.body.textContent).toContain(props.expected);
    if (props.as) expect(document.body.textContent).not.toContain("Save destination: /designs/Original.master");
  });
});

describe("MasterSaveReview proposal validation", () => {
  function fixture() {
    const master = lolevMaster();
    const image = { ...master.layers.find((layer) => layer.id === "logo"), asset: "" } as ImageLayer;
    master.layers = [image];
    master.variants = [];
    const label: LabelFile = { formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} };
    return { master, image, label };
  }

  it.each([false, true])("blocks missing image promotion before confirmation (Save As: %s)", (as) => {
    const { master, label } = fixture();
    label.values.logo = "ghost";
    const props = render({ as, changes: masterChanges(master, master, label),
      impact: { before: master, master, label } });
    tick("promote-logo-asset-value");
    const save = button(as ? "Save Master As" : "Save Master");
    expect(save.disabled).toBe(true);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Image ghost used by Logo has no file");
    act(() => save.click());
    expect(props.onConfirm).not.toHaveBeenCalled();
    tick("promote-logo-asset-value");
    expect(document.body.textContent).not.toContain("Image ghost used by");
  });

  it("blocks a newly added whole image layer until its file is individually approved", () => {
    const { master, image, label } = fixture();
    label.overrides = { added: { ...image, id: "added", name: "Added logo", asset: "new" } };
    const file = { name: "new.svg", bytes: new TextEncoder().encode("image") };
    const props = render({ as: true, changes: masterChanges(master, master, label),
      impact: { before: master, master, label, assetsFor: () => ({ customImages: { new: file } }) } });
    expect(box("custom:new").getAttribute("aria-checked")).toBe("false");
    tick("promote-added-layer");
    expect(button("Save Master As").disabled).toBe(true);
    expect(box("custom:new").closest("label")?.textContent).toContain("Required");
    tick("custom:new");
    expect(button("Save Master As").disabled).toBe(false);
    act(() => button("Save Master As").click());
    expect(props.onConfirm).toHaveBeenCalledWith(
      [expect.objectContaining({ source: "layer", layerId: "added" })],
      [expect.objectContaining({ key: "custom:new", file })],
    );
  });

  it("keeps consent for an identical repacked image but not replacement bytes under the same ID", () => {
    const { master, label } = fixture();
    label.values.logo = "shared";
    const first = { name: "logo.svg", bytes: new Uint8Array([1]) };
    const second = { name: "logo.svg", bytes: new Uint8Array([2]) };
    const props = render({ as: true, changes: masterChanges(master, master, label),
      impact: { before: master, master, label, assetsFor: () => ({ customImages: { shared: first } }) } });
    tick("promote-logo-asset-value");
    tick("custom:shared");
    expect(button("Save Master As").disabled).toBe(false);
    const repacked = { ...first, bytes: first.bytes.slice() };
    render({ ...props, impact: { ...props.impact!, assetsFor: () => ({ customImages: { shared: repacked } }) } });
    expect(box("custom:shared").getAttribute("aria-checked")).toBe("true");
    expect(button("Save Master As").disabled).toBe(false);
    render({ ...props, impact: { ...props.impact!, assetsFor: () => ({ customImages: { shared: second } }) } });
    expect(box("custom:shared").getAttribute("aria-checked")).toBe("false");
    expect(button("Save Master As").disabled).toBe(true);
    tick("custom:shared");
    act(() => button("Save Master As").click());
    expect(props.onConfirm).toHaveBeenLastCalledWith(
      [expect.objectContaining({ layerId: "logo" })],
      [expect.objectContaining({ file: second })],
    );
  });

  it("blocks a structurally edited imported family even when there are no promotion rows", () => {
    const master = lolevMaster();
    master.layers = master.layers.filter((layer) => layer.id === "name");
    master.variants = [];
    const id = "imported:0123456789abcdef0123456789abcdef";
    const changed: Master = { ...master, fontFamily: id };
    const label: LabelFile = { formatVersion: 3, masterId: master.id, enabledVariants: [], values: {} };
    const props = render({ as: true, changes: masterChanges(master, changed, label),
      impact: { before: master, master: changed, label, importedFonts: new Set([id]) } });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(`Font ${id} has no files`);
    expect(button("Save Master As").disabled).toBe(true);
    act(() => button("Save Master As").click());
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it("blocks broken structural layer references without any selected promotion", () => {
    const { master, label } = fixture();
    const broken: Master = { ...master, layers: master.layers.map((layer) => ({ ...layer, y: { below: "deleted", gap: 0 } })) };
    const props = render({ as: true, changes: masterChanges(master, broken, label),
      impact: { before: master, master: broken, label } });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('bound to missing layer "deleted"');
    expect(button("Save Master As").disabled).toBe(true);
    act(() => button("Save Master As").click());
    expect(props.onConfirm).not.toHaveBeenCalled();
  });
});

// docs/plans/choice-input.md, Task 7. A vocabulary is one leaf to leafPaths,
// so it arrives as ONE row whose from/to are whole arrays. Stringifying eight
// tier objects into a review row is unreadable, and the review is the only
// thing standing between a learned value and the template — so the row has to
// say what actually changed.
describe("MasterSaveReview list rows", () => {
  const tiers = [{ title: "Tier 1", value: "8500" }, { title: "Tier 2", value: "8600" }];
  const row = (from: unknown, to: unknown): MasterChange =>
    ({ kind: "property", layerId: "barcode", layerName: "Barcode", path: "choices", from, to });
  const text = (from: unknown, to: unknown) => {
    render({ changes: [row(from, to)] });
    return document.body.textContent ?? "";
  };

  it("names what one edit added", () => {
    expect(text(tiers, [...tiers, { value: "036000291452" }]))
      .toContain('Choices: 2 → 3 (+ "036000291452")');
  });

  it("names an entry by its title when it has one", () => {
    expect(text(tiers, [...tiers, { title: "Tier 3", value: "8700" }]))
      .toContain('(+ "Tier 3")');
  });

  it("names what was removed", () => {
    expect(text(tiers, [tiers[0]])).toContain('Choices: 2 → 1 (− "Tier 2")');
  });

  it("falls back to the counts when several things moved at once", () => {
    const shuffled = [{ title: "Tier 9", value: "9" }, { title: "Tier 8", value: "8" }];
    const out = text(tiers, shuffled);
    expect(out).toContain("Choices: 2 → 2");
    expect(out).not.toContain("+");
  });

  it("reads a list of plain strings too", () => {
    expect(text(["a"], ["a", "b"])).toContain('(+ "b")');
  });

  it("still spells out a value that is not a list", () => {
    render({ changes: [{ kind: "property", layerId: "name", layerName: "Name",
      path: "x", from: 148, to: 162 }] });
    expect(document.body.textContent).toContain("X: 148 pt → 162 pt");
  });
});
