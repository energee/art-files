import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { PNG } from "pngjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { version } from "../package.json";
import type { CanvasRenderSource } from "../src/canvas/draw";
import { previewIdentities } from "../src/canvas/previewIdentity";
import { setBleed, SHIPPED_BLEED_IN } from "../src/layout";
import type { PlacedLayer } from "../src/planLayers";

const { loadFonts } = vi.hoisted(() => ({ loadFonts: vi.fn() }));
vi.mock("../src/fonts", () => ({ loadFonts }));
import { previewKey, readPreview, savePreview } from "../src/three/previewCache";

const key = (n: number) => `preview-1:${n.toString(16).padStart(64, "0")}`;
const plan = [{ kind: "image", id: "logo", asset: "art", x: 0, y: 0, w: 10, h: 10 }] satisfies PlacedLayer[];
const text: PlacedLayer = {
  kind: "text", id: "name", text: "Label", x: 1, y: 2, w: 20, size: 12,
  face: "regular", tracking: 0, fill: "#000000", layer: "white", stroke: null, rotated: false,
};

function source(bytes = new Uint8Array([1, 2, 3])): CanvasRenderSource {
  const image = {} as ImageBitmap;
  const drawAssets = { images: { art: image } };
  previewIdentities.set(drawAssets, { family: "poppins", images: new Map([[image, bytes]]) });
  return { drawAssets, fontCss: "LabelFont-poppins", m: () => 0, planAssets: {}, skip: { has: () => false } };
}

function png(width = 2, height = 1): Blob {
  const image = new PNG({ width, height });
  image.data.set([255, 0, 10, 123, 0, 100, 255, 255]);
  return new Blob([PNG.sync.write(image) as BlobPart], { type: "image/png" });
}

function canvas(blob = png(), width = 2, height = 1): HTMLCanvasElement {
  return { width, height, toBlob: (done: BlobCallback, type: string) => {
    expect(type).toBe("image/png");
    done(blob);
  } } as HTMLCanvasElement;
}

async function rows(): Promise<{ key: IDBValidKey; value: Record<string, unknown> }[]> {
  const db = await new Promise<IDBDatabase>((resolve) => {
    const request = indexedDB.open("labellab-3d-previews", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("plates");
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise((resolve) => {
      const result: { key: IDBValidKey; value: Record<string, unknown> }[] = [];
      const tx = db.transaction("plates", "readonly");
      const request = tx.objectStore("plates").openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        result.push({ key: cursor.key, value: cursor.value });
        cursor.continue();
      };
      tx.oncomplete = () => resolve(result);
    });
  } finally { db.close(); }
}

async function seed(value: Record<string, unknown>): Promise<void> {
  const request = indexedDB.open("labellab-3d-previews", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("plates");
  await new Promise<void>((resolve) => {
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("plates", "readwrite");
      tx.objectStore("plates").put(value, key(1));
      tx.oncomplete = () => { db.close(); resolve(); };
    };
  });
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  loadFonts.mockReset().mockResolvedValue({ regular: new Uint8Array([1]), semibold: new Uint8Array([2]), bold: new Uint8Array([3]) });
  vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage: vi.fn() }) }) });
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => {
    const header = new DataView(await blob.slice(0, 33).arrayBuffer());
    return { width: header.getUint32(16), height: header.getUint32(20), close: vi.fn() };
  }));
});

afterEach(() => {
  setBleed(SHIPPED_BLEED_IN);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("3D preview identity", () => {
  it("uses actual bytes, complete plan ids and geometry, not byte object identity", async () => {
    const original = await previewKey(plan, source(), 2, 1);
    expect(original).toMatch(/^preview-1:[a-f0-9]{64}$/);
    expect(await previewKey(plan, source(new Uint8Array([1, 2, 3])), 2, 1)).toBe(original);
    expect(await previewKey(plan, source(new Uint8Array([3, 2, 1])), 2, 1)).not.toBe(original);
    expect(await previewKey([{ ...plan[0], id: "other" }], source(), 2, 1)).not.toBe(original);
    expect(await previewKey([{ ...plan[0], x: 4 }], source(), 2, 1)).not.toBe(original);
    expect(await previewKey(plan, source(), 4, 2)).not.toBe(original);
    setBleed(0.2);
    expect(await previewKey(plan, source(), 2, 1)).not.toBe(original);
  });

  it("invalidates when any loaded font face bytes or the family changes", async () => {
    const original = await previewKey([text], source(), 2, 1);
    loadFonts.mockResolvedValue({ regular: new Uint8Array([1]), semibold: new Uint8Array([2]), bold: new Uint8Array([9]) });
    expect(await previewKey([text], source(), 2, 1)).not.toBe(original);
    loadFonts.mockResolvedValue({ regular: new Uint8Array([1]), semibold: new Uint8Array([2]), bold: new Uint8Array([3]) });
    expect(await previewKey([{ ...text, fontFamily: "barlow-condensed" }], source(), 2, 1)).not.toBe(original);
  });

  it("skips proofing, edit omissions, unknown image identities and unsupported dimensions without loading fonts", async () => {
    const s = source();
    expect(await previewKey([text], { ...s, drawAssets: { ...s.drawAssets, proof: { color: () => "#000000" } } }, 2, 1)).toBeNull();
    expect(await previewKey([text], { ...s, drawAssets: { ...s.drawAssets, proofImages: {} } }, 2, 1)).toBeNull();
    expect(await previewKey(plan, { ...s, skip: { has: () => true } }, 2, 1)).toBeNull();
    s.drawAssets.images!.art = {} as ImageBitmap;
    expect(await previewKey(plan, s, 2, 1)).toBeNull();
    for (const [w, h] of [[0, 1], [1.5, 1], [8193, 1], [8192, 8192]]) {
      expect(await previewKey([text], source(), w, h)).toBeNull();
    }
    expect(loadFonts).not.toHaveBeenCalled();
  });

  it("treats unavailable hashing and font loading as a cache miss", async () => {
    loadFonts.mockRejectedValue(new Error("unavailable"));
    expect(await previewKey([text], source(), 2, 1)).toBeNull();
    vi.stubGlobal("crypto", {});
    expect(await previewKey(plan, source(new Uint8Array([9])), 2, 1)).toBeNull();
  });
});

describe("bounded local PNG plates", () => {
  it("round trips lossless PNG art and the optional mask with independent canvases", async () => {
    await savePreview(key(1), canvas(), canvas());
    const saved = await rows();
    const encoded = saved[0].value.art as Blob;
    const decoded = PNG.sync.read(Buffer.from(await encoded.arrayBuffer()));
    expect([...decoded.data]).toEqual([255, 0, 10, 123, 0, 100, 255, 255]);
    const result = await readPreview(key(1), 2, 1, true);
    expect(result?.art.width).toBe(2);
    expect(result?.mask?.height).toBe(1);
    expect(result?.art).not.toBe(result?.mask);
    vi.mocked(createImageBitmap).mockClear();
    expect((await readPreview(key(1), 2, 1, false))?.mask).toBeNull();
    expect(createImageBitmap).toHaveBeenCalledTimes(1);
  });

  it("rejects dimensions, missing masks, old versions and hostile PNG headers before decoding", async () => {
    await savePreview(key(1), canvas(), null);
    expect(await readPreview(key(1), 3, 1, false)).toBeNull();
    expect(await readPreview(key(1), 2, 1, true)).toBeNull();
    const original = (await rows())[0].value;
    await seed({ ...original, version: `${version}-old` });
    expect(await readPreview(key(1), 2, 1, false)).toBeNull();
    const bytes = new Uint8Array(await png().arrayBuffer());
    new DataView(bytes.buffer).setUint32(16, 0x7fffffff);
    const hostile = new Blob([bytes], { type: "image/png" });
    await seed({ ...original, art: hostile, bytes: hostile.size });
    expect(await readPreview(key(1), 2, 1, false)).toBeNull();
    const jpeg = new Blob([await png().arrayBuffer()], { type: "image/jpeg" });
    await seed({ ...original, art: jpeg, bytes: jpeg.size });
    expect(await readPreview(key(1), 2, 1, false)).toBeNull();
    const broken = new Blob([new Uint8Array(80)], { type: "image/png" });
    await seed({ ...original, art: broken, bytes: broken.size });
    expect(await readPreview(key(1), 2, 1, false)).toBeNull();
    await seed({ ...original, mask: hostile, bytes: (original.art as Blob).size + hostile.size });
    expect(await readPreview(key(1), 2, 1, true)).toBeNull();
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it("bounds both count and encoded bytes, including concurrent saves", async () => {
    for (let i = 1; i <= 10; i++) await savePreview(key(i), canvas(), null);
    expect((await rows()).map((row) => row.key)).toEqual(Array.from({ length: 8 }, (_, i) => key(i + 3)));
    await Promise.all(Array.from({ length: 4 }, (_, i) => savePreview(key(i + 11), canvas(), null)));
    expect(await rows()).toHaveLength(8);
    const large = new Blob([await png().arrayBuffer(), new Uint8Array(20 * 1024 * 1024)], { type: "image/png" });
    for (let i = 21; i <= 24; i++) await savePreview(key(i), canvas(large), null);
    const retained = await rows();
    // Smaller older entries can still fit after the oldest large pair is evicted.
    expect(retained.filter(row => row.value.bytes === large.size).map(row => row.key)).toEqual([key(22), key(23), key(24)]);
    expect(retained.reduce((sum, row) => sum + (row.value.bytes as number), 0)).toBeLessThanOrEqual(64 * 1024 * 1024);
  });

  it("does not retain oversize entries, mismatched plates, failed encodes or failed decodes", async () => {
    const large = new Blob([await png().arrayBuffer(), new Uint8Array(24 * 1024 * 1024)], { type: "image/png" });
    await savePreview(key(1), canvas(large), null);
    await savePreview(key(2), canvas(), canvas(png(), 3));
    await savePreview(key(3), { width: 2, height: 1, toBlob: (cb: BlobCallback) => cb(null) } as HTMLCanvasElement, null);
    expect(await rows()).toEqual([]);
    await savePreview(key(1), canvas(), canvas());
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error("corrupt PNG"));
    expect(await readPreview(key(1), 2, 1, true)).toBeNull();
  });

  it("does not encode a retired mask after a newer frame replaces the pair", async () => {
    let finish!: BlobCallback;
    const art = { width: 2, height: 1, toBlob: (done: BlobCallback) => { finish = done; } } as HTMLCanvasElement;
    const mask = canvas();
    const encodeMask = vi.spyOn(mask, "toBlob");
    const pending = savePreview(key(1), art, mask);
    mask.width = mask.height = 0;
    finish(png());
    await pending;
    expect(encodeMask).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it("releases a partial cache hit when the mask decoder fails", async () => {
    await savePreview(key(1), canvas(), canvas());
    const allocated: { width: number; height: number }[] = [];
    vi.stubGlobal("document", { createElement: () => {
      const result = { width: 0, height: 0, getContext: () => ({ drawImage() {} }) };
      allocated.push(result);
      return result;
    } });
    vi.mocked(createImageBitmap).mockResolvedValueOnce({ width: 2, height: 1, close: vi.fn() } as unknown as ImageBitmap)
      .mockRejectedValueOnce(new Error("mask decode failed"));
    expect(await readPreview(key(1), 2, 1, true)).toBeNull();
    expect(allocated).toEqual([{ width: 0, height: 0, getContext: expect.any(Function) }]);
  });

  it("releases a canvas when drawing a decoded cache image fails", async () => {
    await savePreview(key(1), canvas(), null);
    const scratch = { width: 0, height: 0, getContext: () => ({ drawImage() { throw new Error("context lost"); } }) };
    vi.stubGlobal("document", { createElement: () => scratch });
    expect(await readPreview(key(1), 2, 1, false)).toBeNull();
    expect(scratch).toMatchObject({ width: 0, height: 0 });
  });

  it("abandons a hung database open and closes a connection delivered after the deadline", async () => {
    vi.useFakeTimers();
    try {
      const db = { close: vi.fn(), onversionchange: null };
      const request: { result: typeof db; onsuccess?: () => void } = { result: db };
      vi.stubGlobal("indexedDB", { open: () => request });
      const pending = readPreview(key(1), 2, 1, false);
      await vi.advanceTimersByTimeAsync(501);
      expect(await pending).toBeNull();
      request.onsuccess!();
      expect(db.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("abandons a hung database transaction", async () => {
    vi.useFakeTimers();
    try {
      const tx = { objectStore: () => ({ get: () => ({}) }), abort: vi.fn() };
      const db = { close: vi.fn(), transaction: () => tx, onversionchange: null };
      const request: { result: typeof db; onsuccess?: () => void } = { result: db };
      vi.stubGlobal("indexedDB", { open: () => request });
      const pending = readPreview(key(1), 2, 1, false);
      request.onsuccess!();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(501);
      expect(await pending).toBeNull();
      expect(tx.abort).toHaveBeenCalledOnce();
      expect(db.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("survives private storage, quota errors and tainted canvas without rejecting or removing a prior hit", async () => {
    await savePreview(key(1), canvas(), null);
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("Full", "QuotaExceededError"); });
    await expect(savePreview(key(2), canvas(), null)).resolves.toBeUndefined();
    put.mockRestore();
    expect(await readPreview(key(1), 2, 1, false)).not.toBeNull();
    await expect(savePreview(key(2), { width: 2, height: 1, toBlob: () => { throw new Error("tainted"); } } as unknown as HTMLCanvasElement, null)).resolves.toBeUndefined();
    vi.stubGlobal("indexedDB", { open: () => { throw new DOMException("Private", "SecurityError"); } });
    expect(await readPreview(key(1), 2, 1, false)).toBeNull();
    await expect(savePreview(key(2), canvas(), null)).resolves.toBeUndefined();
  });
});
