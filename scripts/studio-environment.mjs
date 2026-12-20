import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const root = new URL("../", import.meta.url);
export const studioPaths = {
  input: fileURLToPath(new URL("scripts/inputs/studio.hdr", root)),
  asset: fileURLToPath(new URL("src/three/assets/studio.pmrem.bin", root)),
  manifest: fileURLToPath(new URL("src/three/assets/studio.pmrem.json", root)),
};

export function studioDigest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function studioProvenance() {
  const inputs = [
    "scripts/inputs/studio.hdr",
    "scripts/bake-studio-environment-client.mjs",
    "node_modules/three/build/three.module.js",
    "node_modules/three/build/three.core.js",
    "node_modules/three/examples/jsm/loaders/HDRLoader.js",
  ];
  return {
    three: JSON.parse(readFileSync(new URL("node_modules/three/package.json", root), "utf8")).version,
    inputs: Object.fromEntries(inputs.map((path) => [path, studioDigest(readFileSync(new URL(path, root)))])),
  };
}

/** CPU-only: normal builds never create a graphics context or regenerate assets. */
export function verifyStudioEnvironment() {
  const rebake = "Run node scripts/bake-studio-environment.mjs on macOS to rebake the studio environment.";
  const manifest = JSON.parse(readFileSync(studioPaths.manifest, "utf8"));
  const current = studioProvenance();
  if (manifest.three !== current.three || JSON.stringify(manifest.inputs) !== JSON.stringify(current.inputs))
    throw new Error(`Studio environment source or Three.js changed. ${rebake}`);
  const compressed = readFileSync(studioPaths.asset);
  if (manifest.sha256 !== studioDigest(compressed)) throw new Error(`Studio environment asset changed. ${rebake}`);
  const data = gunzipSync(compressed);
  if (data.toString("ascii", 0, 8) !== "CPMREM2\0" || data.readUInt32LE(8) !== manifest.size || data.readUInt32LE(12) !== manifest.levels)
    throw new Error(`Invalid studio environment header. ${rebake}`);
  let expected = 16;
  for (let lod = 0; lod < manifest.levels; lod++) expected += 6 * (manifest.size >> lod) ** 2 * 8;
  if (data.length !== expected || manifest.size < 256 || (manifest.size & (manifest.size - 1)) !== 0 || manifest.levels !== Math.log2(manifest.size) - 2)
    throw new Error(`Invalid studio environment mip chain. ${rebake}`);
  return manifest;
}
