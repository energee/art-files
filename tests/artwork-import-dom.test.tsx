// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { AssetReadPhase, CustomFile, LoadedRaster } from "@/assets/io";
import type * as AssetIo from "@/assets/io";
import type { Doc } from "@/model/edit";
import type { ImageLayer } from "@/model/layers";
import { useDocumentEdits } from "@/useDocumentEdits";
import { useDocumentArtwork, type ArtworkImport } from "@/useDocumentArtwork";
import { useMasterSession } from "@/useMasterSession";

const reads = vi.hoisted(() => new Map<string, {
  phase: (phase: AssetReadPhase) => void;
  resolve: (value: never) => void;
  reject: (error: Error) => void;
}>());
const toast = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/notify", () => ({ notify: toast }));
vi.mock("@/assets/io", async importOriginal => {
  const io = await importOriginal<typeof AssetIo>();
  const read = (file: File, phase: (phase: AssetReadPhase) => void) => new Promise((resolve, reject) => {
    reads.set(file.name, { phase, resolve, reject });
    phase("reading");
  });
  return { ...io, readRaster: vi.fn(read), readCustomImage: vi.fn(read), readPrintMask: vi.fn(read) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { reads.clear(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const image: ImageLayer = { kind: "image", id: "test-image", name: "Partner image", enabled: true,
  asset: "", anchor: "left", x: 0, y: 0, w: 20, style: { fill: "#000000", layer: "white" } };
const bytes = new Uint8Array([1]);
function raster(name: string): Omit<LoadedRaster, "previewUrl"> {
  return { name, bytes, srcBytes: bytes, previewBytes: bytes, kind: "png", aspect: 2, pixels: { w: 6000, h: 3000 } };
}
function custom(name: string): Omit<CustomFile, "previewUrl"> {
  return { name, image: { kind: "png", bytes }, aspect: 2, pixels: { w: 1200, h: 600 } };
}

type Harness = {
  doc: Doc;
  feedback: Record<string, ArtworkImport>;
  texture: LoadedRaster | null;
  mask: LoadedRaster | null;
  images: Record<string, CustomFile>;
  importing: boolean;
  onTexture: (file: File) => Promise<void>;
  onMask: (file: File) => Promise<void>;
  onLayerImage: (layer: ImageLayer, file: File) => Promise<void>;
  clearTexture: () => unknown;
  clearMask: () => unknown;
  clearLayerImage: (layer: ImageLayer) => void;
  invalidateDocument: () => void;
  setDoc: (doc: Doc) => void;
  undo: () => void;
};
async function mount() {
  vi.spyOn(URL, "createObjectURL").mockImplementation(blob => `blob:${blob instanceof File ? blob.name : "image"}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const state = {} as Harness;
  function Probe() {
    const edits = useDocumentEdits(() => {}, "import-test");
    const session = useMasterSession(edits.docRef);
    const artwork = useDocumentArtwork({ active: true, edits, session, clearSelection: () => {} });
    Object.assign(state, artwork, { doc: edits.doc, feedback: artwork.importFeedback,
      images: artwork.customImages, setDoc: (doc: Doc) => edits.setDoc(doc, false) });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  await act(async () => state.setDoc({ ...state.doc,
    master: { ...state.doc.master, layers: [...state.doc.master.layers, image] } }));
  return { state, close: () => act(() => root.unmount()) };
}
function file(name: string) { return new File([bytes], name); }
async function finish(name: string, value: Omit<LoadedRaster | CustomFile, "previewUrl">, task: Promise<void>) {
  await act(async () => { reads.get(name)!.resolve(value as never); await task; });
}

it("keeps committed texture while real phases advance, and lets the mask finish independently", async () => {
  const { state, close } = await mount();
  try {
    let first!: Promise<void>, texture!: Promise<void>, mask!: Promise<void>;
    act(() => { first = state.onTexture(file("old.png")); });
    await finish("old.png", raster("old.png"), first);
    act(() => {
      texture = state.onTexture(file("new.png"));
      mask = state.onMask(file("metallic.png"));
    });
    expect(state.feedback.texture).toMatchObject({ name: "new.png", phase: "reading", previousName: "old.png" });
    expect(state.texture?.name).toBe("old.png");
    expect(state.importing).toBe(true);
    act(() => reads.get("new.png")!.phase("decoding"));
    expect(state.feedback.texture.phase).toBe("decoding");
    act(() => reads.get("new.png")!.phase("preparing"));
    expect(state.feedback.texture.phase).toBe("preparing");
    expect(state.texture?.name).toBe("old.png");
    await finish("metallic.png", raster("metallic.png"), mask);
    expect(state.mask?.name).toBe("metallic.png");
    expect(state.feedback.mask).toMatchObject({ phase: "ready", pixels: { w: 6000, h: 3000 } });
    expect(state.importing).toBe(true);
    await act(async () => { reads.get("new.png")!.reject(new Error("Invalid PNG")); await texture; });
    expect(state.feedback.texture).toMatchObject({ phase: "error", previousName: "old.png" });
    expect(state.feedback.texture.error).toContain('"new.png": Invalid PNG');
    expect(state.texture?.name).toBe("old.png");
    expect(state.importing).toBe(false);
  } finally { close(); }
});

it("never revives a superseded texture's progress or failure", async () => {
  const { state, close } = await mount();
  try {
    let old!: Promise<void>, next!: Promise<void>;
    act(() => { old = state.onTexture(file("slow.png")); next = state.onTexture(file("chosen.png")); });
    act(() => reads.get("slow.png")!.phase("preparing"));
    expect(state.feedback.texture).toMatchObject({ name: "chosen.png", phase: "reading" });
    await finish("chosen.png", raster("chosen.png"), next);
    await act(async () => { reads.get("slow.png")!.reject(new Error("obsolete failure")); await old; });
    expect(state.texture?.name).toBe("chosen.png");
    expect(state.feedback.texture).toMatchObject({ name: "chosen.png", phase: "ready" });
    expect(toast.error).not.toHaveBeenCalled();
    expect(state.importing).toBe(false);
  } finally { close(); }
});

it("uses the latest image pick per layer without losing another layer's concurrent image", async () => {
  const { state, close } = await mount();
  try {
    const other = { ...image, id: "second-image", name: "Second image" };
    await act(async () => state.setDoc({ ...state.doc,
      master: { ...state.doc.master, layers: [...state.doc.master.layers, other] } }));
    let old!: Promise<void>, next!: Promise<void>, independent!: Promise<void>;
    act(() => {
      old = state.onLayerImage(image, file("slow-image.png"));
      next = state.onLayerImage(image, file("latest-image.png"));
      independent = state.onLayerImage(other, file("second.png"));
    });
    await finish("latest-image.png", custom("latest-image.png"), next);
    await finish("second.png", custom("second.png"), independent);
    await finish("slow-image.png", custom("slow-image.png"), old);
    expect(Object.values(state.images).map(asset => asset.name).sort()).toEqual(["latest-image.png", "second.png"]);
    expect(state.feedback["layer:test-image"]).toMatchObject({ phase: "ready", name: "latest-image.png" });
    expect(URL.createObjectURL).not.toHaveBeenCalledWith(expect.objectContaining({ name: "slow-image.png" }));
    act(() => state.undo());
    expect(state.feedback).toEqual({});
  } finally { close(); }
});

it.each(["variant", "label"])("imports artwork owned by an inactive %s layer", async owner => {
  const { state, close } = await mount();
  try {
    const doc = { ...state.doc, master: { ...state.doc.master,
      layers: state.doc.master.layers.filter(layer => layer.id !== image.id) } };
    if (owner === "variant") doc.master.variants = [...doc.master.variants,
      { id: "inactive", name: "Inactive", layers: { [image.id]: image } }];
    else doc.label = { ...doc.label, overrides: { ...doc.label.overrides, [image.id]: image } };
    await act(async () => state.setDoc(doc));
    let pending!: Promise<void>;
    act(() => { pending = state.onLayerImage(image, file(`${owner}.png`)); });
    expect(state.feedback[`layer:${image.id}`].phase).toBe("reading");
    await finish(`${owner}.png`, custom(`${owner}.png`), pending);
    expect(Object.values(state.images).map(asset => asset.name)).toEqual([`${owner}.png`]);
    expect(state.feedback[`layer:${image.id}`].phase).toBe("ready");
  } finally { close(); }
});

it("clears pending layer, texture and mask imports without allowing late commits", async () => {
  const { state, close } = await mount();
  try {
    let texture!: Promise<void>, mask!: Promise<void>, layer!: Promise<void>;
    act(() => {
      texture = state.onTexture(file("clear-texture.png"));
      mask = state.onMask(file("clear-mask.png"));
      layer = state.onLayerImage(image, file("clear-image.png"));
    });
    act(() => { state.clearTexture(); state.clearMask(); state.clearLayerImage(image); });
    expect(state.feedback).toEqual({});
    await finish("clear-texture.png", raster("clear-texture.png"), texture);
    await finish("clear-mask.png", raster("clear-mask.png"), mask);
    await finish("clear-image.png", custom("clear-image.png"), layer);
    expect(state.texture).toBeNull();
    expect(state.mask).toBeNull();
    expect(state.images).toEqual({});
    expect(state.feedback).toEqual({});
    expect(state.importing).toBe(false);
  } finally { close(); }
});

it("takes old document feedback and late failures away when an Open replaces it", async () => {
  const { state, close } = await mount();
  try {
    let pending!: Promise<void>;
    act(() => { pending = state.onLayerImage(image, file("previous-label.png")); });
    act(() => state.invalidateDocument());
    expect(state.feedback).toEqual({});
    expect(state.importing).toBe(false);
    await act(async () => { reads.get("previous-label.png")!.reject(new Error("late failure")); await pending; });
    expect(state.feedback).toEqual({});
    expect(toast.error).not.toHaveBeenCalled();
  } finally { close(); }
});

it.each(["switch", "remove"])("retires a layer import on master %s, even if its decode finishes later", async change => {
  const { state, close } = await mount();
  try {
    let pending!: Promise<void>;
    act(() => { pending = state.onLayerImage(image, file("previous-master.png")); });
    await act(async () => state.setDoc({ ...state.doc, master: { ...state.doc.master,
      id: change === "switch" ? "next-master" : state.doc.master.id,
      layers: change === "remove" ? state.doc.master.layers.filter(layer => layer.id !== image.id) : state.doc.master.layers } }));
    expect(state.feedback).toEqual({});
    await finish("previous-master.png", custom("previous-master.png"), pending);
    expect(state.images).toEqual({});
    expect(state.feedback).toEqual({});
  } finally { close(); }
});
