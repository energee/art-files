// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { CanvasRenderSource } from "../src/canvas/draw";
import type { PrinterProfile } from "../src/icc";
import { PAGE_ART_ID } from "../src/model/layers";
import { notify } from "../src/notify";
import { loadPrinterProfile } from "../src/printerProfiles";
import { useSoftProof, type ProofPreview } from "../src/useSoftProof";
import { measure } from "./fixtures";

vi.mock("../src/printerProfiles", () => ({ loadPrinterProfile: vi.fn() }));
vi.mock("../src/notify", () => ({ notify: { error: vi.fn() } }));
vi.mock("../src/softProof", () => ({
  createSoftProof: ({ bytes }: { bytes: Uint8Array }) => ({
    color: () => bytes[0] === 1 ? "#113355" : "#224466",
    rgba: (pixels: Uint8ClampedArray) => { pixels[0] = bytes[0]; },
  }),
}));

const profile = { id: "one", name: "Press.icc" };
const original: CanvasRenderSource = {
  m: measure, planAssets: {}, drawAssets: {}, skip: new Set(), fontCss: "sans-serif",
};
let root: Root;
let result: ProofPreview;
function mount(source = original) {
  root = createRoot(document.createElement("div"));
  function Probe({ id }: { id: string }) {
    result = useSoftProof(source, true, id ? { ...profile, id } : undefined);
    return null;
  }
  const select = (id: string) => act(() => { root.render(createElement(Probe, { id })); });
  select(profile.id);
  return select;
}
async function toggle() {
  await act(async () => { result.toggle(); });
  await act(async () => { await vi.dynamicImportSettled(); });
}
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("keeps the decoded originals and mask untouched and reuses converted artwork when comparing", async () => {
  const texture = { width: 1, height: 1 } as ImageBitmap;
  const mask = { width: 1, height: 1 } as ImageBitmap;
  const images = { [PAGE_ART_ID.background]: texture, [PAGE_ART_ID.mask]: mask };
  const source = { ...original, drawAssets: { images } };
  const drawImage = vi.fn();
  const pixel = new Uint8ClampedArray([250, 21, 13, 99]);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage, getImageData: () => ({ data: pixel }), putImageData: vi.fn(),
  } as never);
  vi.mocked(loadPrinterProfile).mockResolvedValue({ name: profile.name, bytes: new Uint8Array([1]) });
  const select = mount(source);
  expect(loadPrinterProfile).not.toHaveBeenCalled();
  await toggle();
  const assets = result.canvasSource!.drawAssets;
  expect(assets.images).toBe(images);
  expect(assets.proofImages?.[PAGE_ART_ID.background]).toBeInstanceOf(HTMLCanvasElement);
  expect(assets.proofImages?.[PAGE_ART_ID.mask]).toBeUndefined();
  expect([...pixel]).toEqual([1, 21, 13, 99]);
  await toggle();
  expect(result.canvasSource).toBe(source);
  await toggle();
  expect(drawImage).toHaveBeenCalledTimes(1);
  select("");
  expect(result.enabled).toBe(false);
  expect(result.canvasSource).toBe(source);
});

it("cannot apply a late profile after replacing it with a different file of the same name", async () => {
  let finish!: (value: PrinterProfile) => void;
  vi.mocked(loadPrinterProfile).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce({ name: profile.name, bytes: new Uint8Array([2]) });
  const select = mount();
  await toggle();
  expect(result.pending).toBe(true);
  expect(result.canvasSource).toBe(original);
  await select("two");
  await act(async () => { await vi.dynamicImportSettled(); });
  const color = () => result.canvasSource?.drawAssets.proof?.color("#00ff00");
  expect(color()).toBe("#224466");
  await act(async () => { finish({ name: profile.name, bytes: new Uint8Array([1]) }); });
  expect(color()).toBe("#224466");
  expect(result.pending).toBe(false);
});

it("returns to original colors on a missing profile and retries on the next click", async () => {
  vi.mocked(loadPrinterProfile).mockRejectedValueOnce(new Error("missing"))
    .mockResolvedValueOnce({ name: profile.name, bytes: new Uint8Array([1]) });
  mount();
  await toggle();
  expect(result.enabled).toBe(false);
  expect(result.canvasSource).toBe(original);
  expect(notify.error).toHaveBeenCalledWith(expect.stringContaining("Showing original colors"));
  await toggle();
  expect(result.canvasSource?.drawAssets.proof?.color("#00ff00")).toBe("#113355");
});
