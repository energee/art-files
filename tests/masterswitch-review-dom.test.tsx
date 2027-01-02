// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MasterSwitchReview } from "../src/components/MasterSwitchReview";
import type { Doc } from "../src/model/edit";
import { planMasterSwitch } from "../src/model/masterSwitch";
import { lolevMaster, LOGO_ASSET } from "./fixtures/lolevMaster";

vi.mock("../src/components/MasterPreview", () => ({ MasterComparison: () => null }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

function render(props: Partial<Parameters<typeof MasterSwitchReview>[0]> = {}) {
  const master = lolevMaster();
  const current: Doc = { master, label: {
    formatVersion: 3, masterId: master.id, enabledVariants: [], values: { logo: LOGO_ASSET },
  } };
  const target = { ...master, name: "Replacement", layers: master.layers.filter((layer) => layer.id !== "logo") };
  const before = { customImages: { [LOGO_ASSET]: { name: "brewery-logo.svg", bytes: new Uint8Array([1]) } } };
  const full = {
    current, plan: planMasterSwitch(current, target, {}, before, {}),
    update: false, dirty: false, busy: false, onCancel: vi.fn(), onApply: vi.fn(), ...props,
  };
  act(() => root.render(createElement(MasterSwitchReview, full)));
  return full;
}
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find((entry) => entry.textContent?.trim() === text)!;

it("names displaced fields and artwork before an explicit switch, and cancellation changes nothing", () => {
  const props = render();
  const review = document.querySelector('[role="region"][aria-label="Changes to review"]')!;
  expect(review.textContent).toContain("Fields set asideLogo");
  expect(review.textContent).toContain("Artwork changing or hiddenbrewery-logo.svg");
  expect(review.textContent).toContain("Undo restores this label and its artwork.");
  expect(props.onApply).not.toHaveBeenCalled();
  act(() => button("Cancel").click());
  expect(props.onCancel).toHaveBeenCalledOnce();
  expect(props.onApply).not.toHaveBeenCalled();
});

it("cannot apply an external update over unsaved shared master edits", () => {
  const props = render({ dirty: true, update: true });
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Undo them or save a separate master");
  expect(button("Apply update").disabled).toBe(true);
  act(() => button("Apply update").click());
  expect(props.onApply).not.toHaveBeenCalled();
  expect(button("Cancel").disabled).toBe(false);
});

it("warns before replacing unsaved master edits and disables both actions during adoption", () => {
  const props = render({ dirty: true });
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("This will replace unsaved master edits in this tab.");
  act(() => button("Switch master").click());
  expect(props.onApply).toHaveBeenCalledOnce();
  render({ ...props, busy: true });
  expect(button("Switch master").disabled).toBe(true);
  expect(button("Cancel").disabled).toBe(true);
  act(() => { button("Switch master").click(); button("Cancel").click(); });
  expect(props.onApply).toHaveBeenCalledOnce();
  expect(props.onCancel).not.toHaveBeenCalled();
});
