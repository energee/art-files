import { version } from "../../package.json";
import type { CanvasRenderSource } from "../canvas/draw";
import { previewIdentities } from "../canvas/previewIdentity";
import type { FontFamilyId } from "../fontCatalog";
import { loadFonts } from "../fonts";
import { BLEED_SHIFT, PAGE } from "../layout";
import type { PlacedLayer } from "../planLayers";

// This optional, local cache is independent of document/recovery storage.
// Bump the format when plate rendering changes without an application release.
const FORMAT = 1;
const DB = "labellab-3d-previews";
const STORE = "plates";
const MAX_ENTRIES = 8;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 24 * 1024 * 1024;
const MAX_PIXELS = 16 * 1024 * 1024;
const STORAGE_TIMEOUT_MS = 500;
const KEY = new RegExp(`^preview-${FORMAT}:[a-f0-9]{64}$`);
const hashes = new WeakMap<Uint8Array, Promise<string>>();

function dimensions(width: number, height: number): boolean {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height)
    && width > 0 && height > 0 && width <= 8192 && height <= 8192
    && width * height <= MAX_PIXELS;
}

async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

function byteHash(bytes: Uint8Array): Promise<string> {
  let hash = hashes.get(bytes);
  if (!hash) {
    hash = digest(bytes);
    hashes.set(bytes, hash);
    hash.catch(() => hashes.delete(bytes));
  }
  return hash;
}

/** Called only by a 3D view: no hashes, font loads or storage work in 2D. */
export async function previewKey(
  plan: readonly PlacedLayer[], source: CanvasRenderSource, width: number, height: number,
): Promise<string | null> {
  if (!dimensions(width, height) || source.drawAssets.proof || source.drawAssets.proofImages
    || plan.some((item) => source.skip.has(item.id))) return null;
  const identity = previewIdentities.get(source.drawAssets);
  if (!identity) return null;
  try {
    // Snapshot geometry and the complete display list before yielding. Ids are
    // part of the key, not just a concatenation of otherwise identical bytes.
    const drawing = JSON.stringify({
      format: FORMAT, version, width, height, page: { ...PAGE }, bleed: BLEED_SHIFT,
      fontCss: source.fontCss, plan,
    });
    const assets = new Map<string, Uint8Array | null>();
    const families = new Set<FontFamilyId>();
    for (const item of plan) {
      if (item.kind === "image" || item.kind === "page") {
        const id = item.asset ?? item.id;
        const image = source.drawAssets.images?.[id];
        const bytes = image ? identity.images.get(image) : null;
        // Never persist a bitmap whose original bytes are unknown.
        if (image && !bytes) return null;
        assets.set(id, bytes ?? null);
      }
      if (item.kind === "text") families.add(item.fontFamily ?? identity.family);
      if (item.kind === "barcode") families.add(identity.family);
    }
    const images = await Promise.all([...assets].sort(([a], [b]) => a.localeCompare(b))
      .map(async ([id, bytes]) => [id, bytes ? await byteHash(bytes) : null]));
    const fonts = await Promise.all([...families].sort().map(async (id) => {
      const faces = await loadFonts(id);
      return [id, await byteHash(faces.regular), await byteHash(faces.semibold), await byteHash(faces.bold)];
    }));
    return `preview-${FORMAT}:${await digest(new TextEncoder().encode(JSON.stringify([drawing, images, fonts])))}`;
  } catch {
    return null;
  }
}

interface Entry {
  format: number;
  version: string;
  width: number;
  height: number;
  art: Blob;
  mask: Blob | null;
  bytes: number;
  saved: number;
}

function entry(value: unknown): value is Entry {
  if (!value || typeof value !== "object") return false;
  const e = value as Entry;
  return e.format === FORMAT && e.version === version && dimensions(e.width, e.height)
    && e.art instanceof Blob && (e.mask === null || e.mask instanceof Blob)
    && e.bytes === e.art.size + (e.mask?.size ?? 0)
    && e.bytes > 0 && e.bytes <= MAX_ENTRY_BYTES && Number.isSafeInteger(e.saved) && e.saved >= 0;
}

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let abandoned = false;
    const timer = setTimeout(() => { abandoned = true; resolve(null); }, STORAGE_TIMEOUT_MS);
    try {
      const request = indexedDB.open(DB, FORMAT);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onblocked = () => { abandoned = true; clearTimeout(timer); resolve(null); };
      request.onerror = () => { clearTimeout(timer); resolve(null); };
      request.onsuccess = () => {
        clearTimeout(timer);
        const db = request.result;
        db.onversionchange = () => db.close();
        if (abandoned) db.close();
        else resolve(db);
      };
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function stored<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, result: (value: T) => void) => void,
): Promise<T | null> {
  const db = await open();
  if (!db) return null;
  try {
    return await new Promise<T | null>((resolve) => {
      const tx = db.transaction(STORE, mode);
      let value: T | null = null;
      const timer = setTimeout(() => {
        resolve(null);
        try { tx.abort(); } catch { db.close(); }
      }, STORAGE_TIMEOUT_MS);
      tx.oncomplete = () => { clearTimeout(timer); resolve(value); };
      tx.onabort = tx.onerror = () => { clearTimeout(timer); resolve(null); };
      try {
        run(tx.objectStore(STORE), (result) => { value = result; });
      } catch {
        clearTimeout(timer);
        tx.abort();
        resolve(null);
      }
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/** Inspect the encoded dimensions before allowing a native image decoder to allocate. */
async function png(blob: Blob, width: number, height: number): Promise<boolean> {
  if (blob.type !== "image/png" || blob.size < 57 || blob.size > MAX_ENTRY_BYTES) return false;
  const b = new Uint8Array(await blob.slice(0, 33).arrayBuffer());
  const signature = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
  if (!signature.every((v, i) => b[i] === v)) return false;
  const header = new DataView(b.buffer);
  return header.getUint32(16) === width && header.getUint32(20) === height;
}

async function decode(blob: Blob, width: number, height: number): Promise<HTMLCanvasElement> {
  const image = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  try {
    if (image.width !== width || image.height !== height) throw new Error("Invalid preview dimensions");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Preview canvas unavailable");
    context.drawImage(image, 0, 0);
    return canvas;
  } catch (error) {
    canvas.width = canvas.height = 0;
    throw error;
  } finally {
    image.close();
  }
}

export async function readPreview(
  key: string, width: number, height: number, mask: boolean,
): Promise<{ art: HTMLCanvasElement; mask: HTMLCanvasElement | null } | null> {
  if (!KEY.test(key) || !dimensions(width, height)) return null;
  let art: HTMLCanvasElement | undefined;
  try {
    const value = await stored<unknown>("readonly", (store, result) => {
      const request = store.get(key);
      request.onsuccess = () => result(request.result);
    });
    if (value === null || value === undefined) return null;
    if (!entry(value) || value.width !== width || value.height !== height
      || (mask && !value.mask) || !await png(value.art, width, height)
      || (value.mask && !await png(value.mask, width, height))) return null;
    // Decode serially: a bad or unavailable mask must never publish half a hit.
    art = await decode(value.art, width, height);
    return { art, mask: mask && value.mask ? await decode(value.mask, width, height) : null };
  } catch {
    if (art) art.width = art.height = 0;
    return null;
  }
}

function encode(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

export async function savePreview(
  key: string, art: HTMLCanvasElement, mask: HTMLCanvasElement | null,
): Promise<void> {
  if (!KEY.test(key) || !dimensions(art.width, art.height)
    || (mask && (mask.width !== art.width || mask.height !== art.height))) return;
  try {
    const width = art.width, height = art.height;
    const artPng = await encode(art);
    // A newer frame may retire the mask while art encodes. Skip this stale
    // cache write, keeping native PNG encoder scratch space serial and bounded.
    if (mask && (mask.width !== width || mask.height !== height)) return;
    const maskPng = mask ? await encode(mask) : null;
    if (!artPng || (mask && !maskPng) || !await png(artPng, width, height)
      || (maskPng && !await png(maskPng, width, height))) return;
    const bytes = artPng.size + (maskPng?.size ?? 0);
    if (bytes > MAX_ENTRY_BYTES) return;
    await stored<boolean>("readwrite", (store, result) => {
      const rows: { key: IDBValidKey; bytes: number; saved: number }[] = [];
      let newest = Date.now();
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (row) {
          if (!entry(row.value)) row.delete();
          else {
            newest = Math.max(newest, row.value.saved + 1);
            if (row.key !== key) rows.push({ key: row.key, bytes: row.value.bytes, saved: row.value.saved });
          }
          row.continue();
          return;
        }
        rows.sort((a, b) => b.saved - a.saved);
        let total = bytes;
        for (let i = 0; i < rows.length; i++) {
          total += rows[i].bytes;
          if (i >= MAX_ENTRIES - 1 || total > MAX_BYTES) {
            store.delete(rows[i].key);
            total -= rows[i].bytes;
          }
        }
        const value: Entry = { format: FORMAT, version, width, height, art: artPng, mask: maskPng, bytes, saved: newest };
        try {
          const put = store.put(value, key);
          put.onsuccess = () => result(true);
        } catch {
          store.transaction.abort();
        }
      };
    });
  } catch {
    // Optional acceleration: denied storage, quota and canvas failures are misses.
    return;
  }
}
