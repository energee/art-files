// @vitest-environment happy-dom
// picker-gamut-dom.test.tsx — the HEX picker's gamut row (PickerGamut.tsx)
// inside a real ColorField: status, the suggested swatch, and focus after
// applying it (review #860 PickerGamut.tsx:69).
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../src/profileGamut", () => ({
  gamutFor: vi.fn(async () => ({
    outside: (hex: string) => hex === "#00ff00",
    suggest: () => "#11cc22",
    paintMask: () => {},
    highlight: () => ({ color: () => "", rgba: () => {} }),
  })),
}));

import { ColorField } from "../src/components/ColorField";
import { PickerProfile } from "../src/components/PickerGamut";
import type { Fill } from "../src/types";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  // happy-dom has no 2D canvas; the stripe mask only needs these calls.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: () => {},
  } as unknown as CanvasRenderingContext2D);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  vi.restoreAllMocks();
  act(() => root.unmount());
  host.remove();
});

function Harness() {
  const [value, setValue] = useState<Fill>("#00ff00");
  return <PickerProfile.Provider value={{ id: "p", name: "Press.icc" }}>
    <ColorField value={value} label="Fill" id="fill" compact="fill" onChange={setValue} />
  </PickerProfile.Provider>;
}

it("keeps focus in the picker after applying the suggested colour", async () => {
  act(() => root.render(<Harness />));
  const trigger = document.querySelector<HTMLElement>('[aria-label="Pick fill color"]')!;
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
      trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    trigger.click();
  });
  const suggestion = await vi.waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('[aria-label="Use suggested in-gamut color #11cc22"]');
    if (!button) throw new Error("no suggestion yet");
    return button;
  });
  act(() => suggestion.focus());
  await act(async () => suggestion.click());
  expect(document.querySelector('[role="status"]')!.textContent).toContain("In gamut");
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement!.closest('[aria-label="Fill"]')).not.toBeNull();
});
