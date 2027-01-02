// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { strToU8 } from "fflate";
import { ArtworkComparison } from "../src/components/ArtworkComparison";
import { proofArchive } from "../src/artworkApproval";
import type { BatchDocumentHandle, BatchExportJob } from "../src/batchExport";
import type { PrintApproval } from "../src/model/layers";
import { compareProofPixels, type ProofPlate, type ProofRaster } from "../src/artworkComparison";

const { renderPdf, pick, nativeInfo, readTarget } = vi.hoisted(() => ({ renderPdf: vi.fn(), pick: vi.fn(), nativeInfo: vi.fn(), readTarget: vi.fn() }));
// Worker rendering belongs to the browser journey; this suite exercises real
// archive validation, file boundaries, job leases and visible lifecycle state.
vi.mock("../src/approvalPdf", () => ({ renderProofComparison: renderPdf }));
vi.mock("../src/files", () => ({ openThrough: pick, nativeLinkInfo: nativeInfo, readTarget }));

const approval: PrintApproval = { approvedAt: 1712123400000, artwork: "a".repeat(64), dpi: 300, bleedIn: 0.125, cmyk: false, pair: false };
const bytes = strToU8("%PDF-1.7\nproof\n%%EOF");
const settings = { dpi: 600, bleedIn: 0.1, cmykPdf: false, twoFilePdfExport: false };
let root: Root;
let container: HTMLDivElement;
let release: Mock<() => void>;
let createJob: Mock<BatchDocumentHandle["createBatchJob"]>;
let onBusy: Mock<(busy: boolean) => void>;
let job: BatchExportJob;
let source: object;
let painted: WeakMap<HTMLCanvasElement, Uint8ClampedArray>;

beforeEach(() => {
  source = {};
  painted = new WeakMap();
  vi.stubGlobal("ImageData", class {
    constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return { putImageData: (image: ImageData) => { painted.set(this, image.data); } } as never;
  });
  release = vi.fn<() => void>();
  onBusy = vi.fn<(busy: boolean) => void>();
  job = { name: "Label", release, inspect: async () => ["Artwork changed"], async *build() { yield { suffix: ".pdf", bytes }; } };
  createJob = vi.fn<BatchDocumentHandle["createBatchJob"]>(() => job);
  renderPdf.mockReset().mockResolvedValue([]);
  pick.mockReset().mockResolvedValue(undefined);
  nativeInfo.mockReset();
  readTarget.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function mount() {
  act(() => root.render(<ArtworkComparison approval={approval} settings={settings} source={source}
    createJob={createJob} blocked="" disabled={false} onBusy={onBusy} />));
}
const savedZip = () => proofArchive({ art: bytes }, approval,
  { title: "Label", recommendations: [], verified: [] }, new AbortController().signal);
async function proofFile() {
  const zip = await savedZip();
  const file = new File([zip as Uint8Array<ArrayBuffer>], "label-approved.zip");
  Object.defineProperty(file, "arrayBuffer", { value: async () => zip.buffer });
  return file;
}
async function select(file: File) {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Saved approved proof ZIP"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}
async function settle(check: () => void) {
  await vi.waitFor(async () => {
    await act(async () => {});
    check();
  }, { timeout: 1000, interval: 5 });
}
function button(name: string) {
  return [...container.querySelectorAll("button")].find(button => button.textContent === name)!;
}

function inspectionPlate(kind: "art" | "mask" = "art"): ProofPlate {
  const raster: ProofRaster = { width: 4, height: 2, data: new Uint8ClampedArray(32).fill(255) };
  const ink: ProofRaster = { ...raster, data: raster.data.slice() };
  ink.data.set([255, 0, 255, 255], 4);
  const before = { raster, widthPt: 144, heightPt: 72 };
  return {
    kind, before, after: before, difference: compareProofPixels(raster, raster, { before: raster.data, after: ink.data }),
    ...(kind === "art" && { whiteInk: {
      before, after: { ...before, raster: ink }, difference: compareProofPixels(raster, ink),
    } }),
  };
}

describe("read-only operator proof comparison", () => {
  it("freezes before reading, surfaces current settings/warnings and releases without an approval action", async () => {
    mount();
    const zip = await savedZip();
    const file = new File([], "label-approved.zip");
    const read = vi.fn(async () => {
      expect(createJob).toHaveBeenCalledWith({ pair: false });
      return zip.buffer;
    });
    Object.defineProperty(file, "arrayBuffer", { value: read });
    await select(file);
    await settle(() => expect(container.textContent).toContain("label-approved.zip"));
    expect(container.textContent).toContain("Current settings: 600 dpi, 0.1 in bleed");
    expect(container.textContent).toContain("Approved settings: 300 dpi, 0.125 in bleed");
    expect(container.textContent).toContain("Artwork changed");
    expect(container.textContent).toContain("not color accuracy, overprint");
    expect(release).toHaveBeenCalledTimes(1);
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  it("synchronizes bounded keyboard, wheel and button navigation across art, mask and changed-area previews", async () => {
    renderPdf.mockResolvedValue([inspectionPlate(), inspectionPlate("mask")]);
    mount();
    await select(await proofFile());
    await settle(() => expect(container.querySelectorAll("canvas")).toHaveLength(6));
    const viewport = container.querySelector<HTMLElement>('[role="region"][aria-label="Art PDF: Approved proof"]')!;
    const transforms = () => [...container.querySelectorAll("canvas")].map(canvas => canvas.parentElement!.style.transform);
    await act(async () => { viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true })); });
    expect(transforms()).toEqual(Array(6).fill("translate(0%, 0%) scale(1.25)"));
    await act(async () => { viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    expect(transforms()).toEqual(Array(6).fill("translate(-10%, 0%) scale(1.25)"));
    await act(async () => { viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    expect(transforms()).toEqual(Array(6).fill("translate(-12.5%, 0%) scale(1.25)"));
    const wheel = new WheelEvent("wheel", { deltaY: -1000, bubbles: true, cancelable: true });
    // happy-dom's WheelEvent extends UIEvent and does not initialize modifiers.
    Object.defineProperty(wheel, "ctrlKey", { value: true });
    await act(async () => { viewport.dispatchEvent(wheel); });
    expect(transforms().every(value => value.endsWith("scale(8)"))).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.disabled).toBe(true);
    await act(async () => { button("Fit comparison").click(); });
    expect(transforms()).toEqual(Array(6).fill("translate(0%, 0%) scale(1)"));
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Zoom out"]')!.disabled).toBe(true);
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click(); });
    expect(transforms()).toEqual(Array(6).fill("translate(0%, 0%) scale(1.5)"));
    expect([...container.querySelectorAll("canvas")].map(canvas => [canvas.width, canvas.height])).toEqual(Array(6).fill([4, 2]));
    expect(renderPdf).toHaveBeenCalledOnce();
  });

  it("inspects isolated ink without losing the ink-only changed region or retaining a retired canvas", async () => {
    const plate = inspectionPlate();
    renderPdf.mockResolvedValue([plate]);
    mount();
    await select(await proofFile());
    await settle(() => expect(container.querySelector('canvas[aria-label="Art PDF: Current output"]')).not.toBeNull());
    expect(container.textContent).toContain("1 changed preview pixels");
    const artCanvas = container.querySelector<HTMLCanvasElement>('canvas[aria-label="Art PDF: Current output"]')!;
    expect(painted.get(artCanvas)).toBe(plate.after!.raster.data);
    await act(async () => { button("White Ink content").click(); });
    const inkCanvas = container.querySelector<HTMLCanvasElement>('canvas[aria-label="White Ink content: Current output"]')!;
    expect(painted.get(inkCanvas)).toBe(plate.whiteInk!.after!.raster.data);
    expect(container.textContent).toContain("Changed region: x 1–2, y 0–1");
    await act(async () => { button("Process artwork").click(); });
    expect(container.querySelector('canvas[aria-label="Art PDF: Current output"]')).not.toBeNull();
    const displayed = [...container.querySelectorAll("canvas")];
    source = {};
    mount();
    expect(container.querySelector("canvas")).toBeNull();
    expect(displayed.every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true);
  });

  it("wipes both physical-scale frames and exposes the position to keyboard and compact layouts", async () => {
    renderPdf.mockResolvedValue([inspectionPlate()]);
    mount();
    await select(await proofFile());
    await settle(() => expect(container.querySelectorAll("canvas")).toHaveLength(3));
    await act(async () => { button("Wipe").click(); });
    const slider = container.querySelector<HTMLInputElement>('input[aria-label="Art PDF: Wipe position"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(slider, "25");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(slider.getAttribute("aria-valuetext")).toBe("Approved proof 25% / Current output 75%");
    const current = container.querySelector<HTMLCanvasElement>('canvas[aria-label="Art PDF: Current output"]')!;
    expect(current.parentElement!.parentElement!.style.clipPath).toBe("inset(0 0 0 25%)");
    const approved = container.querySelector<HTMLCanvasElement>('canvas[aria-label="Art PDF: Approved proof"]')!;
    expect(approved.closest('[role="region"]')!.getAttribute("tabindex")).toBe("-1");
    const key = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    await act(async () => { slider.dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(false);
    await act(async () => { button("Highlighted differences").click(); });
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    expect(container.querySelector('canvas[aria-label="Art PDF: Highlighted differences"]')).not.toBeNull();
    expect(container.textContent).toContain("Changed region: x 1–2, y 0–1");
    expect(renderPdf).toHaveBeenCalledOnce();
  });

  it("retires superseded high-resolution regions and ignores late work after cancellation or source change", async () => {
    const plate = inspectionPlate();
    const requests: { signal: AbortSignal; resolve: (value: ProofPlate) => void }[] = [];
    plate.inspect = vi.fn((_inspection, _region, signal) => {
      return new Promise<ProofPlate>(resolve => { requests.push({ signal, resolve }); });
    });
    renderPdf.mockResolvedValue([plate]);
    mount();
    await select(await proofFile());
    await settle(() => expect(container.querySelectorAll("canvas")).toHaveLength(3));
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click(); });
    await settle(() => expect(requests).toHaveLength(1));
    const viewport = container.querySelector<HTMLElement>('[role="region"][aria-label="Art PDF: Approved proof"]')!;
    await act(async () => { viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    expect(requests[0].signal.aborted).toBe(true);
    await settle(() => expect(requests).toHaveLength(2));
    await act(async () => { requests[0].resolve(plate); });
    expect(container.querySelector("svg[aria-label$='High-resolution region']")).toBeNull();
    await act(async () => { requests[1].resolve(plate); });
    expect(container.querySelectorAll("svg[aria-label$='High-resolution region']")).toHaveLength(3);
    const retired = [...container.querySelectorAll("svg canvas")];
    await act(async () => { button("Cancel high-resolution inspection").click(); });
    expect(requests[1].signal.aborted).toBe(true);
    expect(retired.every(canvas => (canvas as HTMLCanvasElement).width === 0)).toBe(true);
    await act(async () => { button("Resume high-resolution inspection").click(); });
    await settle(() => expect(requests).toHaveLength(3));
    source = {};
    mount();
    expect(requests[2].signal.aborted).toBe(true);
    await act(async () => { requests[2].resolve(plate); });
    expect(container.querySelector("canvas")).toBeNull();
  });

  it("does not present an unavailable RGB source as a blank CMYK plate or as an ink change", async () => {
    const plate = inspectionPlate();
    plate.process = { Cyan: { after: plate.after, difference: plate.difference } };
    plate.unavailable = { before: "rgb" };
    renderPdf.mockResolvedValue([plate]);
    mount();
    await select(await proofFile());
    await settle(() => expect(button("Cyan")).toBeDefined());
    await act(async () => { button("Cyan").click(); });
    expect(container.textContent).toContain("Approved proof: no CMYK plate source");
    expect(container.textContent).toContain("Process plates cannot be compared because one source is unavailable.");
    expect(container.querySelector('canvas[aria-label="Cyan: Highlighted differences"]')).toBeNull();
    expect(container.querySelector('canvas[aria-label="Cyan: Current output"]')).not.toBeNull();
    expect(container.textContent).toContain("Process plate source unavailable.");
  });

  it("refuses oversized browser files before reading and retires the frozen job", async () => {
    mount();
    const file = new File([], "huge.zip");
    const read = vi.fn();
    Object.defineProperties(file, { size: { value: 256 * 1024 * 1024 + 1 }, arrayBuffer: { value: read } });
    await select(file);
    await settle(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("up to 256 MiB"));
    expect(read).not.toHaveBeenCalled();
    expect(renderPdf).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("bounds a native pick before reading its bytes", async () => {
    pick.mockResolvedValue({ path: "/picked/too-large.zip" });
    nativeInfo.mockResolvedValue({ size: 256 * 1024 * 1024 + 1 });
    mount();
    await act(async () => { button("Compare saved proof…").click(); });
    await settle(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("up to 256 MiB"));
    expect(readTarget).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("surfaces renderer errors and releases the job so another comparison can run", async () => {
    renderPdf.mockRejectedValueOnce(new Error("PDF could not be decoded"));
    mount();
    await select(await proofFile());
    await settle(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("PDF could not be decoded"));
    expect(release).toHaveBeenCalledTimes(1);
    expect(button("Compare saved proof…").disabled).toBe(false);
  });

  it("shows a bad archive error and allows choosing again", async () => {
    mount();
    const file = new File([], "wrong.zip");
    Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(0) });
    await select(file);
    await settle(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("malformed or unsafe"));
    expect(button("Compare saved proof…").disabled).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
    await select(await proofFile());
    await settle(() => expect(container.textContent).toContain("label-approved.zip"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("cancels a pending build and does not leave stale comparison results", async () => {
    const file = await proofFile();
    let continueBuild!: () => void;
    const pending = new Promise<void>(resolve => { continueBuild = resolve; });
    job.build = async function* (signal) {
      await pending;
      signal.throwIfAborted();
      yield { suffix: ".pdf", bytes };
    };
    mount();
    await select(file);
    await settle(() => expect(button("Cancel comparison")).toBeTruthy());
    await act(async () => { button("Cancel comparison").click(); });
    await settle(() => expect(release).toHaveBeenCalledTimes(1));
    await act(async () => { continueBuild(); });
    expect(container.textContent).not.toContain("label-approved.zip");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(renderPdf).not.toHaveBeenCalled();
    expect(button("Compare saved proof…").disabled).toBe(false);
  });

  it("aborts stale work on input changes and releases on unmount", async () => {
    let finishRead!: (value: ArrayBuffer) => void;
    const file = new File([], "pending.zip");
    Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>(resolve => { finishRead = resolve; }) });
    mount();
    await select(file);
    source = {};
    mount();
    await act(async () => { finishRead(new ArrayBuffer(0)); });
    await settle(() => expect(release).toHaveBeenCalledTimes(1));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(renderPdf).not.toHaveBeenCalled();

    await select(file);
    act(() => { root.render(null); });
    await act(async () => { finishRead(new ArrayBuffer(0)); });
    await settle(() => expect(release).toHaveBeenCalledTimes(2));
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  it("clears a completed comparison when live print inputs change", async () => {
    mount();
    await select(await proofFile());
    await settle(() => expect(container.textContent).toContain("label-approved.zip"));
    source = {};
    mount();
    expect(container.textContent).not.toContain("label-approved.zip");
    expect(container.textContent).not.toContain("Artwork changed");
  });
});
