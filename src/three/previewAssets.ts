import canUrl from "./assets/can.bin?url";
// Opaque .bin: a .gz suffix lets static servers decode our payload as HTTP
// Content-Encoding before it reaches the application's decompressor.
import studioUrl from "./assets/studio.pmrem.bin?url";

/** Preparation transfers its buffer to one loader, without copying or sharing
 * mutable backing arrays. Later loaders keep their normal fresh-read ownership.
 * null remembers a consumed preparation so another hover does not fetch again. */
function preparedRead(read: () => Promise<ArrayBuffer>) {
  let prepared: Promise<ArrayBuffer> | null | undefined;
  return {
    start() {
      if (prepared !== undefined) return;
      prepared = read().catch((error) => {
        prepared = undefined;
        throw error;
      });
      // A hover may never enter 3D. Observe speculative failures here; an active
      // loader still receives the rejection, and a later attempt can retry.
      void prepared.catch(() => {});
    },
    take() {
      if (!prepared) return read();
      const bytes = prepared;
      prepared = null;
      return bytes;
    },
  };
}

const can = preparedRead(async () => {
  const response = await fetch(canUrl);
  if (!response.ok) throw new Error(`Failed to load can model: ${response.status}`);
  return response.arrayBuffer();
});

const studio = preparedRead(async () => {
  const response = await fetch(studioUrl);
  if (!response.ok) throw new Error(`Failed to load studio environment: ${response.status}`);
  const decompressed = response.body!.pipeThrough(new DecompressionStream("gzip"));
  return new Response(decompressed).arrayBuffer();
});

/** Start I/O and studio decompression alongside the lazy Three.js import.
 * Importing this module alone does no work, including on the 2D-only path. */
export function startPreviewAssets(mode: "can" | "pack" | "flat"): void {
  studio.start();
  if (mode !== "flat") can.start();
}

export const readCanBytes = can.take;
export const readStudioBytes = studio.take;
