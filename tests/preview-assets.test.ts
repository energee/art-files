import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Dynamic imports exercise the lazy boundary and reset preparation state per
// test; static imports would retain the previous test's one-shot preparation.
const canBytes = readFileSync(new URL("../src/three/assets/can.bin", import.meta.url));
const studioBytes = readFileSync(new URL("../src/three/assets/studio.pmrem.bin", import.meta.url));

function response(url: string) {
  return new Response(Uint8Array.from(url.includes("studio.pmrem.bin") ? studioBytes : canBytes));
}

function serveAssets() {
  const fetch = vi.fn(async (url: string) => response(url));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.doUnmock("three");
  vi.unstubAllGlobals();
});

it("leaves the 2D-only import free of Three.js and asset requests", async () => {
  const fetch = serveAssets();
  vi.doMock("three", () => { throw new Error("Three.js must stay lazy"); });
  await import("../src/three/previewAssets");
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["can", "pack"] as const)("reads both %s assets and starts decompression before Three.js loads", async (mode) => {
  const pending = new Map<string, (value: Response) => void>();
  // Promise.withResolvers is outside the project's ES2022 library target.
  const fetch = vi.fn((url: string) => new Promise<Response>((resolve) => pending.set(url, resolve)));
  vi.stubGlobal("fetch", fetch);
  const decompress = vi.fn();
  const NativeDecompressionStream = DecompressionStream;
  vi.stubGlobal("DecompressionStream", class extends NativeDecompressionStream {
    constructor(format: CompressionFormat) {
      super(format);
      decompress(format);
    }
  });
  const { startPreviewAssets } = await import("../src/three/previewAssets");
  startPreviewAssets(mode);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect([...pending.keys()]).toEqual(expect.arrayContaining([
    expect.stringContaining("can.bin"), expect.stringContaining("studio.pmrem.bin"),
  ]));
  for (const [url, resolve] of pending) resolve(response(url));
  await vi.waitFor(() => expect(decompress).toHaveBeenCalledExactlyOnceWith("gzip"));

  const [{ loadCanGeometry }, { loadStudioEnvironment }] = await Promise.all([
    import("../src/three/canModel"), import("../src/three/studioEnvironment"),
  ]);
  const [geometry, studio] = await Promise.all([loadCanGeometry(), loadStudioEnvironment()]);
  expect(geometry.getAttribute("position").count).toBeGreaterThan(0);
  expect(studio.isPMREMTexture).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  geometry.dispose();
  studio.dispose();
});

it("skips geometry for flat, reuses preparation on later hovers, and adds it only when needed", async () => {
  const fetch = serveAssets();
  const { startPreviewAssets } = await import("../src/three/previewAssets");
  startPreviewAssets("flat");
  startPreviewAssets("flat");
  expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("studio.pmrem.bin"));
  const { loadStudioEnvironment } = await import("../src/three/studioEnvironment");
  const studio = await loadStudioEnvironment();
  startPreviewAssets("flat");
  expect(fetch).toHaveBeenCalledTimes(1);

  startPreviewAssets("pack");
  startPreviewAssets("can");
  const { loadCanGeometry } = await import("../src/three/canModel");
  const geometry = await loadCanGeometry();
  startPreviewAssets("pack");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining("can.bin"));
  geometry.dispose();
  studio.dispose();
});

it("transfers prepared buffers once while repeated loaders retain independent mutable ownership", async () => {
  const fetch = serveAssets();
  const { startPreviewAssets } = await import("../src/three/previewAssets");
  startPreviewAssets("can");
  const [{ loadCanGeometry }, { loadStudioEnvironment }] = await Promise.all([
    import("../src/three/canModel"), import("../src/three/studioEnvironment"),
  ]);
  const [first, firstStudio] = await Promise.all([loadCanGeometry(), loadStudioEnvironment()]);
  const [second, secondStudio] = await Promise.all([loadCanGeometry(), loadStudioEnvironment()]);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(second).not.toBe(first);
  const firstPositions = first.getAttribute("position");
  const secondPositions = second.getAttribute("position");
  expect(firstPositions.array.buffer).not.toBe(secondPositions.array.buffer);
  const x = secondPositions.getX(0);
  firstPositions.setX(0, x + 1);
  expect(secondPositions.getX(0)).toBe(x);

  type Face = { mipmaps: { data: Uint16Array }[] };
  const firstPixels = (firstStudio.image as Face[])[0].mipmaps[0].data;
  const secondPixels = (secondStudio.image as Face[])[0].mipmaps[0].data;
  expect(secondStudio).not.toBe(firstStudio);
  expect(secondPixels.buffer).not.toBe(firstPixels.buffer);
  expect(Buffer.from(secondPixels.buffer, secondPixels.byteOffset, secondPixels.byteLength).equals(
    Buffer.from(firstPixels.buffer, firstPixels.byteOffset, firstPixels.byteLength),
  )).toBe(true);
  const pixel = secondPixels[0];
  firstPixels[0] = pixel ^ 1;
  expect(secondPixels[0]).toBe(pixel);
  first.dispose();
  second.dispose();
  firstStudio.dispose();
  secondStudio.dispose();
});

it.each(["network", "http", "gzip"] as const)("retries failed speculative %s preparation on a later hover", async (failure) => {
  const fetch = serveAssets();
  if (failure === "network") fetch.mockRejectedValueOnce(new Error("offline"));
  else if (failure === "http") fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  else fetch.mockResolvedValueOnce(new Response("not gzip"));
  const { startPreviewAssets, readStudioBytes } = await import("../src/three/previewAssets");
  startPreviewAssets("flat");
  // Taking the pending preparation observes its original failure, not a silent
  // fallback. The failure then clears the preparation for the next attempt.
  await expect(readStudioBytes()).rejects.toThrow();
  startPreviewAssets("flat");
  const { loadStudioEnvironment } = await import("../src/three/studioEnvironment");
  const studio = await loadStudioEnvironment();
  expect(studio.isPMREMTexture).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  studio.dispose();
});

it("propagates a prepared model failure and lets a later loader retry normally", async () => {
  const fetch = serveAssets();
  fetch.mockImplementation(async (url: string) => url.includes("can.bin")
    ? new Response(null, { status: 404 }) : response(url));
  const { startPreviewAssets } = await import("../src/three/previewAssets");
  const { loadCanGeometry } = await import("../src/three/canModel");
  startPreviewAssets("can");
  const failed = loadCanGeometry();
  await expect(failed).rejects.toThrow("Failed to load can model: 404");
  fetch.mockImplementation(async (url: string) => response(url));
  const geometry = await loadCanGeometry();
  expect(geometry.getAttribute("position").count).toBeGreaterThan(0);
  expect(fetch.mock.calls.filter(([url]) => url.includes("can.bin"))).toHaveLength(2);
  geometry.dispose();
  const { loadStudioEnvironment } = await import("../src/three/studioEnvironment");
  (await loadStudioEnvironment()).dispose();
});
