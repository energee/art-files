// @vitest-environment happy-dom
// colorfield-modes-dom.test.tsx — ColorField's HEX and CMYK entry: format
// switches, percentage drafts, paste, picker and focus.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

const eyedropper = vi.hoisted(() => {
  const open = vi.fn<() => Promise<{ sRGBHex: string }>>();
  vi.stubGlobal("EyeDropper", class { open = open; });
  return { open };
});

import { ColorField } from "../src/components/ColorField";
import { cssFill, normalizeFill, parseFill } from "../src/layout";
import { setSwatches } from "../src/settings";
import type { Fill } from "../src/types";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setSwatches(() => []);
  eyedropper.open.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setSwatches(() => []);
});
afterAll(() => vi.unstubAllGlobals());

function mount(initial: Fill, compact = true) {
  let current = initial;
  let reset!: (value: Fill) => void;
  const change = vi.fn();
  function Harness() {
    const [value, setValue] = useState(initial);
    current = value;
    reset = setValue;
    return <ColorField value={value} label="Fill" id="fill" compact={compact ? "fill" : undefined}
      onChange={(next) => { change(next); setValue(next); }} />;
  }
  act(() => root.render(<Harness />));
  return { change, value: () => current, reset: (value: Fill) => act(() => reset(value)) };
}

const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const channel = (ink: string) => byLabel(`Fill ${ink} (%)`) as HTMLInputElement;
const click = (element: HTMLElement) => act(() => element.click());
async function open(label = "Pick fill color") {
  const trigger = byLabel(label);
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
      trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    trigger.click();
  });
}
async function select(mode: "HEX" | "CMYK") {
  await open("Fill color format");
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((item) => item.textContent === mode)!;
  await act(async () => {
    option.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    option.click();
  });
}
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function paste(input: HTMLInputElement, text: string) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text", text);
  const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
  act(() => { input.dispatchEvent(event); });
  if (!event.defaultPrevented) type(input, text);
}

it.each([true, false])("converts formats and exposes four percentage inputs in compact=%s", async (compact) => {
  const field = mount("#336699", compact);
  if (compact) await open();
  await select("CMYK");
  expect(field.value()).toMatch(/^cmyk\(/);
  // Independent RGB-to-CMYK reference: K=40%, C=2/3, M=1/3, Y=0.
  // Checking only cssFill would let paired conversion mistakes cancel out.
  expect(Number(channel("cyan").value)).toBeCloseTo(200 / 3);
  expect(Number(channel("magenta").value)).toBeCloseTo(100 / 3);
  expect(channel("yellow").value).toBe("0");
  expect(channel("black").value).toBe("40");
  type(channel("black"), "25.125");
  expect(parseFill(field.value()).cmyk?.[3]).toBe(25.125);
  await select("HEX");
  // With K=25.125%, RGB is round(255 * .74875 * [1/3, 2/3, 1]).
  expect(field.value()).toBe("#407fbf");
  expect((byLabel("Fill color") as HTMLInputElement).value).toBe("#407fbf");
});

it.each([
  ["#000000", "cmyk(0,0,0,100)"],
  ["#ffffff", "cmyk(0,0,0,0)"],
] as const)("converts %s without introducing invalid channel percentages", async (hex, cmyk) => {
  const field = mount(hex, false);
  await select("CMYK");
  expect(field.value()).toBe(cmyk);
  expect(normalizeFill(field.value())).toBe(cmyk);
});

it("edits one percentage without rounding the other inks or clobbering partial numbers", async () => {
  const field = mount("cmyk(12.3456789,34.5678912,56.7891234,7.1234567)");
  await open();
  const cyan = channel("cyan");
  act(() => { cyan.focus(); cyan.blur(); });
  expect(field.change).not.toHaveBeenCalled();
  type(cyan, "");
  expect(cyan.getAttribute("aria-invalid")).toBe("true");
  expect(field.change).not.toHaveBeenCalled();
  type(cyan, "101");
  expect(field.change).not.toHaveBeenCalled();
  type(cyan, "-1");
  expect(field.change).not.toHaveBeenCalled();
  type(cyan, "0.");
  expect(cyan.value).toBe("0.");
  type(cyan, "0.0000001");
  expect(field.value()).toBe("cmyk(0.0000001,34.5678912,56.7891234,7.1234567)");
  expect(normalizeFill(field.value())).toBe(field.value());
  expect(parseFill(field.value()).cmyk).toEqual([0.0000001, 34.5678912, 56.7891234, 7.1234567]);
});

it("keeps text hex and CMYK entry, including full-color paste into a percentage", async () => {
  const field = mount("#336699");
  await open();
  type(byLabel("Fill color") as HTMLInputElement, "#abc");
  expect(field.change).not.toHaveBeenCalled();
  act(() => byLabel("Fill color").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(field.value()).toBe("#aabbcc");
  type(byLabel("Fill color") as HTMLInputElement, "cmyk(12.3456,34,56,7)");
  expect(field.value()).toBe("cmyk(12.3456,34,56,7)");
  expect(channel("cyan").value).toBe("12.3456");
  paste(channel("magenta"), "100");
  expect(field.value()).toBe("cmyk(12.3456,100,56,7)");
  paste(channel("magenta"), "#123456");
  expect(field.value()).toMatch(/^cmyk\(/);
  expect(cssFill(field.value())).toBe("#123456");
  paste(channel("yellow"), "cmyk(11.12345,22.34567,33.45678,44.56789)");
  expect(field.value()).toBe("cmyk(11.12345,22.34567,33.45678,44.56789)");
});

it("keeps picker and screen-eyedropper updates in CMYK until HEX is selected", async () => {
  const field = mount("cmyk(60,40,0,25)");
  await open();
  const hue = byLabel("Hue");
  act(() => hue.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", keyCode: 39, bubbles: true })));
  expect(field.value()).not.toBe("cmyk(60,40,0,25)");
  expect(field.value()).toMatch(/^cmyk\(/);
  eyedropper.open.mockResolvedValueOnce({ sRGBHex: "#123456" });
  await act(async () => { byLabel("Pick from screen").click(); });
  expect(field.value()).toMatch(/^cmyk\(/);
  expect(cssFill(field.value())).toBe("#123456");
  await select("HEX");
  eyedropper.open.mockResolvedValueOnce({ sRGBHex: "#abcdef" });
  await act(async () => { byLabel("Pick from screen").click(); });
  expect(field.value()).toBe("#abcdef");
});

it("preserves saved CMYK exactly, recovers no ink, and follows external resets", async () => {
  const saved = "cmyk(12.3456789,34.5678912,56.7891234,7.1234567)" as const;
  const field = mount(saved);
  await open();
  const save = [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent === "Save")!;
  click(save);
  await select("HEX");
  click(byLabel(`Saved color ${saved}`));
  expect(field.value()).toBe(saved);
  expect(channel("cyan").value).toBe("12.3456789");
  click(byLabel("Use no fill ink"));
  expect(field.value()).toBe("none");
  expect(channel("cyan").disabled).toBe(true);
  click(byLabel(`Saved color ${saved}`));
  expect(field.value()).toBe(saved);
  click(byLabel("Use no fill ink"));
  click(byLabel("Use no fill ink"));
  expect(field.value()).toMatch(/^cmyk\(/);
  type(channel("cyan"), "invalid");
  field.reset("cmyk(10,20,30,40)");
  expect(channel("cyan").value).toBe("10");
  field.reset("#abcdef");
  expect(byLabel("Fill color format").textContent).toContain("HEX");
  expect((byLabel("Fill color") as HTMLInputElement).value).toBe("#abcdef");
  type(byLabel("Fill color") as HTMLInputElement, "invalid");
  field.reset("#112233");
  expect((byLabel("Fill color") as HTMLInputElement).value).toBe("#112233");
});

it.each([true, false])("keeps focus in the field when a typed cmyk(...) switches to CMYK in compact=%s", async (compact) => {
  const field = mount("#336699", compact);
  if (compact) await open();
  const input = byLabel("Fill color") as HTMLInputElement;
  act(() => input.focus());
  type(input, "cmyk(0,0,0,100");
  expect(document.activeElement).toBe(input);
  type(input, "cmyk(0,0,0,100)");
  expect(field.value()).toBe("cmyk(0,0,0,100)");
  expect(document.activeElement).toBe(channel("cyan"));
});

it("does not take focus when a CMYK value arrives from outside", () => {
  const field = mount("#336699", false);
  field.reset("cmyk(10,20,30,40)");
  expect(document.activeElement).toBe(document.body);
});

// Review #855/#858 (ColorField.tsx:76): inputMode="decimal" gives comma
// locales a "," key, so a percentage typed with it must be accepted.
it("accepts a decimal comma in a percentage", async () => {
  const field = mount("cmyk(10,20,30,40)");
  await open();
  type(channel("cyan"), "12,5");
  expect(channel("cyan").getAttribute("aria-invalid")).toBeNull();
  expect(parseFill(field.value()).cmyk?.[0]).toBe(12.5);
});

// Review #858 (ColorField.tsx:67): an invalid draft must not come back when
// the colour it was typed over returns.
it("drops an invalid percentage draft once the value changes", async () => {
  const field = mount("cmyk(10,20,30,40)");
  await open();
  type(channel("cyan"), "abc");
  act(() => channel("cyan").blur());
  field.reset("cmyk(50,20,30,40)");
  field.reset("cmyk(10,20,30,40)");
  expect(channel("cyan").value).toBe("10");
});
