import { afterEach, expect, it, vi } from "vitest";
import { liveGeometry, setBleed } from "../src/layout";
import type { PlateWorkerRequest, PlateWorkerResponse } from "../src/three/plateWorker";

afterEach(() => vi.unstubAllGlobals());

it("loads the requested TTF weight before drawing tracked text without native letterSpacing", async () => {
  const fonts: { family: string; bytes: Uint8Array; weight: string }[] = [];
  const events: string[] = [];
  // The project's ES2022 library does not include Promise.withResolvers.
  let releaseFont!: () => void;
  const loaded = new Promise<void>((resolve) => { releaseFont = resolve; });
  vi.stubGlobal("FontFace", class {
    constructor(public family: string, public bytes: Uint8Array, public options: { weight: string }) {}
    async load() {
      await loaded;
      fonts.push({ family: this.family, bytes: this.bytes, weight: this.options.weight });
      events.push("font loaded");
      return this;
    }
  });
  const contexts: { font: string; text: unknown[][]; translate: unknown[][] }[] = [];
  vi.stubGlobal("OffscreenCanvas", class {
    context: Record<string, unknown>;
    constructor(public width: number, public height: number) {
      const calls = { font: "", text: [] as unknown[][], translate: [] as unknown[][] };
      contexts.push(calls);
      // No letterSpacing member: assigning one must not make the capability
      // probe claim that this engine implements native tracking.
      this.context = {
        canvas: this, fontKerning: "auto", font: "",
        setTransform() {}, fillRect() {}, save() {}, restore() {},
        translate: (...args: unknown[]) => calls.translate.push(args),
        measureText: () => ({ width: 3 }),
        fillText: (...args: unknown[]) => {
          events.push("paint");
          calls.font = String(this.context.font);
          calls.text.push(args);
        },
      };
    }
    getContext() { return this.context; }
    transferToImageBitmap() { return { close: vi.fn() }; }
  });
  const scope = {
    fonts: { add: vi.fn(() => { events.push("font registered"); }) }, close: vi.fn(),
    postMessage: vi.fn<(result: PlateWorkerResponse, transfers: Transferable[]) => void>(),
    onmessage: null as unknown as (event: MessageEvent<PlateWorkerRequest>) => Promise<void>,
  };
  vi.stubGlobal("self", scope);
  vi.stubGlobal("document", undefined);
  const bleed = liveGeometry().bleedIn;
  try {
    // The worker module probes platform globals on load, after these stubs exist.
    await import("../src/three/platePaint.worker");
    const bytes = new Uint8Array([0, 1, 2]);
    const painting = scope.onmessage(new MessageEvent<PlateWorkerRequest>("message", { data: {
      plan: [{ kind: "text", id: "name", text: "AV", x: 10, y: 20, w: 8, size: 12,
        face: "semibold", tracking: 2, fill: "#000000", layer: "white", stroke: null, rotated: false }],
      images: {}, fonts: [{ css: "LabelFont-poppins", weight: "600", bytes }],
      fontCss: "LabelFont-poppins", bleedIn: 0.2, width: 800, height: 500, mask: false, kerning: true,
    } }));
    await Promise.resolve();
    expect(scope.fonts.add).not.toHaveBeenCalled();
    expect(contexts.flatMap((context) => context.text)).toEqual([]);
    expect(scope.postMessage).not.toHaveBeenCalled();
    releaseFont();
    await painting;
    expect(fonts).toEqual([{ family: "LabelFont-poppins", bytes, weight: "600" }]);
    expect(scope.fonts.add).toHaveBeenCalledOnce();
    expect(events).toEqual(["font loaded", "font registered", "paint", "paint"]);
    const paint = contexts.at(-1)!;
    expect(paint.font).toBe("600 12px LabelFont-poppins");
    expect(paint.text).toEqual([["A", 0, 0], ["V", 5, 0]]);
    expect(paint.translate[0][0]).toBeCloseTo(0.2 * 72 - 4.56);
    expect(scope.postMessage).toHaveBeenCalledOnce();
    const [result, transfers] = scope.postMessage.mock.calls[0];
    expect(result).toMatchObject({ art: { close: expect.any(Function) }, mask: null });
    expect(transfers).toEqual([result!.art]);
    expect(scope.close).toHaveBeenCalledOnce();
  } finally {
    setBleed(bleed);
  }
});
