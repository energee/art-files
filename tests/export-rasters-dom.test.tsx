// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { PNG } from "pngjs";
import { tintRgba } from "../src/collab";
import type { ImageLayer } from "../src/model/layers";
import type { Fill } from "../src/types";
import { notify } from "../src/notify";
import { useExport } from "../src/useExport";
import type * as AssetIo from "../src/assets/io";
import { assets, contentStreamText } from "./fixtures";

const saved = vi.hoisted(() => [] as Uint8Array[]);
vi.mock("../src/files", () => ({
  saveThrough: async (bytes: Uint8Array, options: { name: string }) => {
    saved.push(bytes);
    return { name: options.name, bytes };
  },
  nativeExists: async () => false,
}));
vi.mock("../src/fonts", () => ({
  loadFonts: async () => assets.fonts,
}));
// happy-dom has no image codec. Substitute the Node codec at the same
// decode/tint/encode boundary, leaving the real planner, exporter and PDF intact.
vi.mock("../src/assets/io", async (real) => ({
  ...await real<typeof AssetIo>(),
  tintedPng: async (bytes: Uint8Array, fill: Fill) => {
    const png = PNG.sync.read(Buffer.from(bytes));
    tintRgba(png.data, fill);
    return new Uint8Array(PNG.sync.write(png));
  },
}));

function png(rgb: number[]) {
  const image = new PNG({ width: 1, height: 1 });
  image.data.set([...rgb, 127]);
  return new Uint8Array(PNG.sync.write(image));
}
const original = png([10, 100, 30]);
const collision = png([255, 255, 0]);
const image = (id: string, asset: string, fill?: Fill): ImageLayer => ({
  id, name: id, kind: "image", enabled: true, anchor: "left", x: 10, y: 10, w: 10, asset,
  style: { fill: fill ?? "none", layer: "white" }, tintRaster: !!fill,
});
const layers = [
  image("original", "shared"), image("red", "shared", "#ff0000"),
  image("blue", "shared", "#0000ff"), image("red-again", "shared", "#ff0000"),
  image("collision", "shared:tint"),
];
let exportArt: () => Promise<void>;
function Probe() {
  const api = useExport({
    drawLayers: layers, family: "poppins", liveImages: {
      shared: { name: "shared.png", previewUrl: "", aspect: 1, image: { kind: "png", bytes: original } },
      "shared:tint": { name: "collision.png", previewUrl: "", aspect: 1, image: { kind: "png", bytes: collision } },
    },
    planAssets: () => ({ custom: { shared: { aspect: 1 }, "shared:tint": { aspect: 1 } } }),
    pageArt: () => ({}), title: "Shared art", exportBase: "Shared art", exportAgain: () => {},
  });
  exportArt = () => api.exportPdfPlate("art");
  return null;
}

const root = createRoot(document.createElement("div"));
afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks(); });

it("exports each use of a shared upload in its own colour without recolouring the original or colliding with another asset", async () => {
  const failed = vi.spyOn(notify, "error");
  await act(async () => { root.render(createElement(Probe)); });
  await act(async () => { await exportArt(); });
  expect(failed).not.toHaveBeenCalled();
  expect(saved).toHaveLength(1);
  const doc = await PDFDocument.load(saved[0]);
  const xobjects = doc.getPage(0).node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
  const colors = [...(await contentStreamText(saved[0])).matchAll(/\/([^\s/]+) Do/g)].map((match) => {
    const stream = xobjects.lookup(PDFName.of(match[1]));
    if (!(stream instanceof PDFRawStream)) throw new Error("Expected a raster image stream");
    return [...decodePDFRawStream(stream).decode().slice(0, 3)];
  });
  expect(colors).toEqual([[10, 100, 30], [255, 0, 0], [0, 0, 255], [255, 0, 0], [255, 255, 0]]);
  expect([...PNG.sync.read(Buffer.from(original)).data]).toEqual([10, 100, 30, 127]);
});
