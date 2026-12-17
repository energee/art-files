// node scripts/bake-can-model.mjs [--check | --out-dir <directory>]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as THREE from "three";
import { canDigest, canPaths, canProvenance, verifyCanModel } from "./can-model.mjs";

/** Only positions and normals affect the scene's shared brushed-aluminum material.
 * Deduplicate their bytes, not float values: even signed zero stays unchanged. */
export function bakeCanModel(output = dirname(canPaths.asset)) {
  const gltf = JSON.parse(readFileSync(canPaths.input, "utf8"));
  const source = readFileSync(canPaths.buffer);
  assert.equal(gltf.asset.version, "2.0");
  assert.deepEqual(gltf.buffers, [{ uri: "buffer.bin", byteLength: source.length }]);
  assert.equal(gltf.animations, undefined);
  assert.equal(gltf.skins, undefined);
  assert.equal(gltf.extensionsUsed, undefined);
  for (const node of gltf.nodes) {
    for (const key of ["matrix", "translation", "rotation", "scale", "skin", "weights", "extensions"])
      assert.equal(node[key], undefined, `Can bake requires identity, upright nodes: ${key}`);
  }
  const material = ({ name: _name, ...properties }) => properties;
  for (const entry of gltf.materials) assert.deepEqual(material(entry), material(gltf.materials[0]));

  function attribute(index) {
    const accessor = gltf.accessors[index];
    const view = gltf.bufferViews[accessor.bufferView];
    assert.equal(accessor.type, "VEC3");
    assert.equal(accessor.componentType, 5126);
    assert.equal(accessor.normalized, undefined);
    assert.equal(accessor.sparse, undefined);
    assert.equal(view.buffer, 0);
    return {
      count: accessor.count,
      offset: (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
      stride: view.byteStride ?? 12,
      min: accessor.min,
      max: accessor.max,
    };
  }

  const records = [];
  const indices = [];
  const unique = new Map();
  const box = new THREE.Box3();
  const record = Buffer.alloc(24);
  function visit(index) {
    const node = gltf.nodes[index];
    if (node.mesh !== undefined) {
      for (const primitive of gltf.meshes[node.mesh].primitives) {
        assert.equal(primitive.mode, 4);
        assert.equal(primitive.indices, undefined);
        assert.equal(primitive.targets, undefined);
        assert.deepEqual(Object.keys(primitive.attributes).sort(), ["NORMAL", "POSITION", "TEXCOORD_0"]);
        const position = attribute(primitive.attributes.POSITION);
        const normal = attribute(primitive.attributes.NORMAL);
        assert.equal(position.count, normal.count);
        assert.equal(position.count % 3, 0);
        // GLTFLoader's geometry bounds use these authored accessor extrema.
        box.union(new THREE.Box3(new THREE.Vector3(...position.min), new THREE.Vector3(...position.max)));
        for (let vertex = 0; vertex < position.count; vertex++) {
          const p = position.offset + vertex * position.stride;
          const n = normal.offset + vertex * normal.stride;
          source.copy(record, 0, p, p + 12);
          source.copy(record, 12, n, n + 12);
          const key = record.toString("base64");
          let id = unique.get(key);
          if (id === undefined) {
            id = records.length;
            unique.set(key, id);
            records.push(Buffer.from(record));
          }
          indices.push(id);
        }
      }
    }
    for (const child of node.children ?? []) visit(child);
  }
  for (const node of gltf.scenes[gltf.scene].nodes) visit(node);
  const size = box.getSize(new THREE.Vector3());
  assert.ok(size.y >= Math.max(size.x, size.z), "Can bake requires an upright asset");
  const center = box.getCenter(new THREE.Vector3());
  const scale = 0.12 / size.y;
  const vertices = records.length;
  const indexBytes = vertices <= 65536 ? 2 : 4;
  const bytes = Buffer.alloc(16 + vertices * 24 + indices.length * indexBytes);
  bytes.write("CANMOD1\0", 0, "ascii");
  bytes.writeUInt32LE(vertices, 8);
  bytes.writeUInt32LE(indices.length, 12);
  for (let vertex = 0; vertex < vertices; vertex++) {
    records[vertex].copy(bytes, 16 + vertex * 12, 0, 12);
    records[vertex].copy(bytes, 16 + vertices * 12 + vertex * 12, 12, 24);
  }
  for (let index = 0; index < indices.length; index++) {
    const offset = 16 + vertices * 24 + index * indexBytes;
    if (indexBytes === 2) bytes.writeUInt16LE(indices[index], offset);
    else bytes.writeUInt32LE(indices[index], offset);
  }
  // Precompute the merged geometry's culling bounds, avoiding a runtime scan.
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(bytes.buffer, bytes.byteOffset + 16, vertices * 3), 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const manifest = {
    ...canProvenance(),
    radius: (Math.max(size.x, size.z) / 2) * scale,
    height: size.y * scale,
    scale,
    position: center.negate().multiplyScalar(scale).toArray(),
    bounds: { min: geometry.boundingBox.min.toArray(), max: geometry.boundingBox.max.toArray() },
    sphere: { center: geometry.boundingSphere.center.toArray(), radius: geometry.boundingSphere.radius },
    vertices,
    indices: indices.length,
    sha256: canDigest(bytes),
  };
  mkdirSync(output, { recursive: true });
  const paths = { asset: join(output, "can.bin"), manifest: join(output, "can.json") };
  writeFileSync(paths.asset, bytes);
  writeFileSync(paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  verifyCanModel(paths);
  return manifest;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--check") {
    verifyCanModel();
    console.log("Can model bake is current.");
  } else if (!args.length || (args.length === 2 && args[0] === "--out-dir")) {
    const manifest = bakeCanModel(args[1]);
    console.log(`Baked ${manifest.vertices} indexed vertices, ${manifest.indices / 3} triangles.`);
  } else throw new Error("Usage: node scripts/bake-can-model.mjs [--check | --out-dir <directory>]");
}
