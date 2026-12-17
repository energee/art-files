import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
export const canPaths = {
  input: fileURLToPath(new URL("scripts/inputs/can/Can.gltf", root)),
  buffer: fileURLToPath(new URL("scripts/inputs/can/buffer.bin", root)),
  asset: fileURLToPath(new URL("src/three/assets/can.bin", root)),
  manifest: fileURLToPath(new URL("src/three/assets/can.json", root)),
};

export function canDigest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function canProvenance() {
  const inputs = [
    "scripts/inputs/can/Can.gltf",
    "scripts/inputs/can/buffer.bin",
    "scripts/bake-can-model.mjs",
    "scripts/can-model.mjs",
    "node_modules/three/build/three.core.js",
  ];
  return {
    three: JSON.parse(readFileSync(new URL("node_modules/three/package.json", root), "utf8")).version,
    inputs: Object.fromEntries(inputs.map((path) => [path, canDigest(readFileSync(new URL(path, root)))])),
  };
}

/** CPU-only: builds check the committed bake, never parse glTF or regenerate it. */
export function verifyCanModel(paths = canPaths) {
  const rebake = "Run node scripts/bake-can-model.mjs to rebake the can model.";
  const manifest = JSON.parse(readFileSync(paths.manifest, "utf8"));
  const current = canProvenance();
  if (manifest.three !== current.three || JSON.stringify(manifest.inputs) !== JSON.stringify(current.inputs))
    throw new Error(`Can model source or Three.js changed. ${rebake}`);
  const bytes = readFileSync(paths.asset);
  if (manifest.sha256 !== canDigest(bytes)) throw new Error(`Can model asset changed. ${rebake}`);
  if (bytes.length < 16 || bytes.toString("ascii", 0, 8) !== "CANMOD1\0")
    throw new Error(`Invalid can model header. ${rebake}`);
  const vertices = bytes.readUInt32LE(8);
  const indices = bytes.readUInt32LE(12);
  const indexBytes = vertices <= 65536 ? 2 : 4;
  if (!vertices || !indices || indices % 3 || vertices !== manifest.vertices || indices !== manifest.indices ||
      bytes.length !== 16 + vertices * 24 + indices * indexBytes)
    throw new Error(`Invalid can model geometry. ${rebake}`);
  return manifest;
}
