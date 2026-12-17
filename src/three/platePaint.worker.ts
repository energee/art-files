import { drawPlate } from "../canvas/draw";
import { setBleed } from "../layout";
import type { PlateWorkerRequest, PlateWorkerResponse } from "./plateWorker";

// Keep the shared DOM tsconfig: these are the worker-only members of self.
const scope = self as unknown as {
  fonts: FontFaceSet;
  onmessage: (event: MessageEvent<PlateWorkerRequest>) => void;
  postMessage(message: PlateWorkerResponse, transfer: Transferable[]): void;
  close(): void;
};

scope.onmessage = async ({ data }) => {
  let art: ImageBitmap | undefined;
  let mask: ImageBitmap | null = null;
  try {
    if (data.fonts.length && (typeof FontFace === "undefined" || !scope.fonts))
      throw new Error("Worker fonts are unavailable.");
    await Promise.all(data.fonts.map(async ({ css, bytes, weight }) => {
      const face = new FontFace(css, bytes as Uint8Array<ArrayBuffer>, { weight });
      scope.fonts.add(await face.load());
    }));
    setBleed(data.bleedIn);
    const paint = (mode: "art" | "mask"): ImageBitmap => {
      const canvas = new OffscreenCanvas(data.width, data.height);
      const ctx = canvas.getContext("2d");
      // WebKit omits fontKerning on both canvases; drawPlate uses the same
      // native default there. Only fall back if the two engines disagree.
      if (!ctx || ("fontKerning" in ctx) !== data.kerning) throw new Error("Worker text rendering is unavailable.");
      drawPlate(ctx, data.plan, { images: data.images }, mode, data.fontCss);
      return canvas.transferToImageBitmap();
    };
    art = paint("art");
    if (data.mask) mask = paint("mask");
    scope.postMessage({ art, mask }, mask ? [art, mask] : [art]);
  } catch {
    scope.postMessage(null, []);
  } finally {
    art?.close();
    mask?.close();
    for (const bitmap of Object.values(data.images)) bitmap.close();
    scope.close();
  }
};
