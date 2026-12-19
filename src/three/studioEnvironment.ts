import * as THREE from "three";
// Opaque .bin: a .gz suffix lets static servers decode our payload as HTTP
// Content-Encoding before it reaches the application's decompressor.
import studioUrl from "./assets/studio.pmrem.bin?url";

// Three's authored per-face mip container also supports uncompressed RGBA.
// Use it so upload and PMREM shaders agree that the mip list includes level zero.
class StudioCubeTexture extends THREE.CubeTexture {
  readonly isCompressedTexture = true;
  readonly isCompressedCubeTexture = true;
}

/** Load fresh texture ownership, sharing neither a promise nor a GPU resource. */
export async function loadStudioEnvironment(): Promise<THREE.CubeTexture> {
  const response = await fetch(studioUrl);
  if (!response.ok) throw new Error(`Failed to load studio environment: ${response.status}`);
  const decompressed = response.body!.pipeThrough(new DecompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(decompressed).arrayBuffer());
  const header = new DataView(bytes.buffer, bytes.byteOffset, 16);
  if (header.getBigUint64(0, true) !== 0x00324d45524d5043n) throw new Error("Invalid studio environment format"); // CPMREM2\0
  const size = header.getUint32(8, true);
  const levels = header.getUint32(12, true);
  if (size < 256 || (size & (size - 1)) !== 0 || levels !== Math.log2(size) - 2)
    throw new Error("Invalid studio environment mip chain");
  let expected = 16;
  for (let lod = 0; lod < levels; lod++) expected += 6 * (size >> lod) ** 2 * 8;
  if (bytes.byteLength !== expected) throw new Error("Invalid studio environment pixels");

  // Undo lossless per-channel half-bit deltas in place, retaining zero-copy face views.
  const pixels = new Uint16Array(bytes.buffer, bytes.byteOffset + 16, (bytes.byteLength - 16) / 2);
  for (let i = 4; i < pixels.length; i++) pixels[i] += pixels[i - 4];
  let offset = 16;
  const faces = Array.from({ length: 6 }, () => ({
    width: size,
    height: size,
    mipmaps: [] as { data: Uint16Array; width: number; height: number }[],
  }));
  for (let lod = 0; lod < levels; lod++) {
    const edge = size >> lod;
    for (const face of faces) {
      const data = new Uint16Array(bytes.buffer, bytes.byteOffset + offset, edge * edge * 4);
      face.mipmaps.push({ data, width: edge, height: edge });
      offset += data.byteLength;
    }
  }
  const texture = new StudioCubeTexture(faces);
  texture.type = THREE.HalfFloatType;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = false;
  texture.isPMREMTexture = true;
  // These pixels retain the native render-target orientation, not image-cube orientation.
  texture.isRenderTargetTexture = true;
  texture.name = "Studio PMREM";
  texture.needsUpdate = true;
  return texture;
}
