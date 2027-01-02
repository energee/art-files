// bitmapCache.ts — the preview's decoded bitmaps, one per source bytes
// object (#413). The render-source assembly in App.tsx re-runs whenever any
// asset input changes; asking this cache instead of createImageBitmap means
// only new or changed bytes decode, and `retain` closes just the bitmaps the
// new generation no longer uses (bitmaps aren't GC'd on their own).
import { releasePreviewLayers } from "./draw";

export interface BitmapCache {
  /** The bitmap for these exact bytes (by identity), decoding on first ask.
   *  A failed decode isn't remembered, so the next ask retries. */
  get(bytes: Uint8Array): Promise<ImageBitmap>;
  /** Force fresh decodes, keeping the displayed generation alive until
   *  retain runs after the replacement commits. */
  invalidate(): void;
  /** Discard a failed or cancelled run's new decodes, without closing the
   *  invalidated generation that is still displayed. */
  prune(keep: Iterable<Uint8Array>): void;
  /** Close and forget every bitmap whose bytes aren't in `keep` — one still
   *  decoding is closed when it lands. `retain([])` empties the cache. */
  retain(keep: Iterable<Uint8Array>): void;
}

export function createBitmapCache(): BitmapCache {
  const byBytes = new Map<Uint8Array, Promise<ImageBitmap>>();
  const retired = new Set<Promise<ImageBitmap>>();
  const close = (promise: Promise<ImageBitmap>) => {
    promise.then((bitmap) => {
      releasePreviewLayers({ images: { retired: bitmap } });
      bitmap.close();
    }, () => {});
  };
  const prune = (keep: Iterable<Uint8Array>) => {
    const kept = new Set(keep);
    for (const [bytes, promise] of byBytes) {
      if (kept.has(bytes)) continue;
      byBytes.delete(bytes);
      close(promise);
    }
  };
  return {
    get(bytes) {
      let p = byBytes.get(bytes);
      if (!p) {
        p = createImageBitmap(new Blob([bytes as BlobPart]));
        byBytes.set(bytes, p);
        p.catch(() => { if (byBytes.get(bytes) === p) byBytes.delete(bytes); });
      }
      return p;
    },
    invalidate() {
      for (const p of byBytes.values()) retired.add(p);
      byBytes.clear();
    },
    prune,
    retain(keep) {
      prune(keep);
      for (const promise of retired) close(promise);
      retired.clear();
    },
  };
}
