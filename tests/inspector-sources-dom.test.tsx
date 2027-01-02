// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LayerInspector } from "../src/components/LayerInspector";
import { resetInspectorProperty } from "../src/components/inspectorProperties";
import { overrideBadges, type Doc } from "../src/model/edit";
import type { TextLayer } from "../src/model/layers";
import { resolveLayers } from "../src/model/resolveLayers";
import { useHistory } from "../src/history";
import { lolevMaster } from "./fixtures/lolevMaster";
import { setLanguage, t, type Language } from "../src/i18n";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  await setLanguage("en");
});

function initial(): Doc {
  const master = lolevMaster();
  master.variants = [
    { id: "first", name: "First", layers: { name: { style: { fill: "#112233", strokeWidth: 2 } } } },
    { id: "second", name: "Second", layers: { name: { style: { fill: "#445566" } } } },
  ];
  return { master, label: {
    formatVersion: 3, masterId: master.id, enabledVariants: ["second", "stale", "first"],
    values: { name: "Local beer" }, overrides: {
      name: { style: { fill: "#AABBCC" }, size: 42 }, abv: { size: 42 },
    },
  } };
}

async function click(el: Element) {
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}
const byLabel = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;

it("opens real inspector sources, resets only the selected property/source and supports undo", async () => {
  const start = initial();
  let latest = start;
  function Editor() {
    const history = useHistory(start);
    const doc = history.value;
    latest = doc;
    const layers = resolveLayers(doc.master, doc.label.enabledVariants, doc.label.values, doc.label.overrides,
      { keepDisabled: true }).layers;
    const layer = layers.find((l) => l.id === "name")!;
    return <>
      <button onClick={history.undo}>Undo reset</button>
      <LayerInspector layer={layer} layerNames={layers.map((l) => ({ id: l.id, name: l.name }))}
        inspection={doc} overridden={overrideBadges(doc.master, doc.label, layer.id)}
        others={[{ layer: layers.find((l) => l.id === "abv")!, raster: false }]}
        onChange={vi.fn()} onUnbind={vi.fn()}
        onReset={(path, source, variantId) => history.set((d) => resetInspectorProperty(d, layer.id, path, source, variantId), false)} />
    </>;
  }
  await act(async () => root.render(<Editor />));
  const trigger = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Property sources")!;
  expect(document.querySelector("dl")).toBeNull();
  await click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const property = [...document.querySelectorAll("dt")].find((dt) => dt.textContent === "Fill")!.parentElement!;
  expect(property.textContent).toContain("Base master");
  expect(property.textContent).toContain("Variant: Second");
  expect(property.textContent).toContain("Variant: First");
  expect(property.textContent).toContain("Label override (current)");
  expect(property.textContent).toContain("#445566");
  expect(property.textContent).toContain("#112233");
  expect(property.textContent).toContain("#AABBCC");
  expect(byLabel("Reset Fill from Variant: First").textContent).toBe("Reset in master");
  expect(byLabel("Reset Fill from Label override").textContent).toBe("Reset on label");
  expect(document.querySelector<HTMLDetailsElement>('[data-slot="popover-content"] details')?.open).toBe(false);
  expect(document.querySelector("dl")!.textContent).not.toContain("style.fill");
  expect(document.querySelector("dl")!.textContent).toContain("Label content (current)");
  expect(document.querySelector("dl")!.textContent).toContain("Local beer");
  await click(byLabel("Reset Fill from Label override"));
  expect(latest.master).toBe(start.master);
  expect(latest.label.overrides?.name).toEqual({ size: 42 });
  expect(latest.label.overrides?.abv).toBe(start.label.overrides?.abv);
  expect(latest.label.values).toBe(start.label.values);
  expect(property.textContent).toContain("Variant: First (current)");
  expect(document.activeElement?.textContent).toBe("Fill");
  await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Undo reset")!);
  expect(latest).toBe(start);
  // Undo is outside the popover and closes it; reopen through the same trigger.
  if (trigger.getAttribute("aria-expanded") !== "true") await click(trigger);
  await click(byLabel("Reset Fill from Variant: First"));
  expect(latest.master.variants[1]).toBe(start.master.variants[1]);
  expect(latest.master.variants[0].layers.name).toEqual({ style: { strokeWidth: 2 } });
  expect(latest.label).toBe(start.label);
  const beforeSizeReset = latest.master;
  await click(byLabel("Reset Size from Label override"));
  expect(latest.master).toBe(beforeSizeReset);
  expect(latest.label.overrides?.name).toEqual({ style: { fill: "#AABBCC" } });
  // Size now belongs to the inherited disclosure, not the changed list.
  const size = [...document.querySelectorAll("dt")].find((dt) => dt.textContent === "Size")!;
  expect(document.activeElement).toBe(size);
  expect(size.closest("details")?.open).toBe(true);
  expect(size.parentElement?.textContent).not.toContain("42 pt");
});

it("shows readable multiline content and physical stroke widths instead of stored pixel widths", async () => {
  const doc = initial();
  doc.label.overrides = { name: { style: { strokeWidth: 10 } } };
  const base = doc.master.layers.find((entry) => entry.id === "name") as TextLayer;
  doc.label.values.name = [{ ...base.style, text: "First line" }, { ...base.style, text: "Second line" }];
  const layers = resolveLayers(doc.master, doc.label.enabledVariants, doc.label.values, doc.label.overrides).layers;
  const layer = layers.find((entry) => entry.id === "name")!;
  await act(async () => root.render(<LayerInspector layer={layer} layerNames={layers}
    inspection={doc} overridden={overrideBadges(doc.master, doc.label, layer.id)}
    onChange={vi.fn()} onUnbind={vi.fn()} onReset={vi.fn()} />));
  await click([...container.querySelectorAll("button")].find((entry) => entry.textContent === "Property sources")!);
  const property = (name: string) => [...document.querySelectorAll("dt")].find((entry) => entry.textContent === name)!.parentElement!;
  expect(property("Text").textContent).toContain("First line\nSecond line");
  expect(property("Stroke Width").textContent).toContain("1.2 pt");
  expect(property("Stroke Width").textContent).not.toContain("10 pt");
});

it.each([
  ["en", "Reset on label", "Reset in master", "Inherited properties"],
  ["de", "Im Etikett zurücksetzen", "Im Master zurücksetzen", "Geerbte Eigenschaften"],
  ["es", "Restablecer en la etiqueta", "Restablecer en el maestro", "Propiedades heredadas"],
  ["fr", "Réinitialiser sur l’étiquette", "Réinitialiser dans le modèle", "Propriétés héritées"],
  ["pt", "Redefinir no rótulo", "Redefinir no modelo", "Propriedades herdadas"],
])("shows reset scope and inherited disclosure in %s", async (language, labelReset, sharedReset, inherited) => {
  await setLanguage(language as Language);
  const doc = initial();
  const layers = resolveLayers(doc.master, doc.label.enabledVariants, doc.label.values, doc.label.overrides).layers;
  const layer = layers.find((entry) => entry.id === "name")!;
  await act(async () => root.render(<LayerInspector layer={layer} layerNames={layers}
    inspection={doc} overridden={overrideBadges(doc.master, doc.label, layer.id)}
    onChange={vi.fn()} onUnbind={vi.fn()} onReset={vi.fn()} />));
  await click([...container.querySelectorAll("button")].find((entry) => entry.textContent === t("Property sources"))!);
  const text = document.querySelector("dl")!.textContent;
  expect(text).toContain(labelReset);
  expect(text).toContain(sharedReset);
  expect(text).toContain("#AABBCC");
  const disclosure = document.querySelector<HTMLDetailsElement>('[data-slot="popover-content"] details')!;
  expect(disclosure.querySelector("summary")?.textContent).toContain(inherited);
  await click(disclosure.querySelector("summary")!);
  expect(disclosure.open).toBe(true);
  expect(disclosure.textContent).toContain("Poppins");
});

it("names each inline variant reset's actual contributor instead of a different variant", async () => {
  const doc = initial();
  doc.label.enabledVariants = ["first", "second"];
  const layer = resolveLayers(doc.master, doc.label.enabledVariants, {}, undefined,
    { keepDisabled: true }).layers.find((l) => l.id === "name") as TextLayer;
  const onReset = vi.fn();
  await act(async () => root.render(<LayerInspector layer={layer} layerNames={[]}
    overridden={overrideBadges(doc.master, doc.label, "name")}
    onChange={vi.fn()} onUnbind={vi.fn()} onReset={onReset} />));
  const fill = byLabel("Reset Fill in Second");
  expect(fill.title).toContain("Second");
  await click(fill);
  expect(onReset).toHaveBeenLastCalledWith("style.fill", "variant", "second");
  const stroke = byLabel("Reset Stroke Width in First");
  expect(stroke.title).toContain("First");
  await click(stroke);
  expect(onReset).toHaveBeenLastCalledWith("style.strokeWidth", "variant", "first");
});
