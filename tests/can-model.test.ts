import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ProgressEvent } from "happy-dom";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { afterEach, expect, it, vi } from "vitest";
import { loadCanGeometry } from "../src/three/canModel";
import can from "../src/three/assets/can.json";
// @ts-expect-error plain .mjs script, no declaration file
import { canDigest, canPaths, verifyCanModel } from "../scripts/can-model.mjs";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function respond(bytes: Uint8Array, status = 200) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(Uint8Array.from(bytes), { status })));
}

function expandedBits(geometry: THREE.BufferGeometry): Buffer {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const index = geometry.getIndex();
  const count = index?.count ?? position.count;
  const bytes = Buffer.alloc(count * 24);
  function expand(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, offset: number) {
    const interleaved = attribute instanceof THREE.InterleavedBufferAttribute;
    const stride = interleaved ? attribute.data.stride : attribute.itemSize;
    const start = interleaved ? attribute.offset : 0;
    const array = attribute.array;
    const raw = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    for (let vertex = 0; vertex < count; vertex++) {
      const source = index ? index.getX(vertex) : vertex;
      const base = (source * stride + start) * 4;
      raw.copy(bytes, vertex * 24 + offset, base, base + 12);
    }
  }
  expand(position, 0);
  expand(normal, 12);
  return bytes;
}

it("preserves every authored triangle's position and normal bits and the original normalized dimensions", async () => {
  vi.stubGlobal("ProgressEvent", ProgressEvent);
  respond(readFileSync(canPaths.buffer));
  const original = await new GLTFLoader().parseAsync(readFileSync(canPaths.input, "utf8"), "https://can.invalid/");
  const parts: Buffer[] = [];
  original.scene.traverse((object) => {
    if (object instanceof THREE.Mesh) parts.push(expandedBits(object.geometry));
  });
  const box = new THREE.Box3().setFromObject(original.scene);
  const size = box.getSize(new THREE.Vector3());
  const scale = 0.12 / size.y;
  expect(can.scale).toBe(scale);
  const translation = box.getCenter(new THREE.Vector3()).negate().multiplyScalar(scale);
  expect(translation.equals(new THREE.Vector3().fromArray(can.position))).toBe(true);
  expect(can.radius).toBe((Math.max(size.x, size.z) / 2) * scale);
  expect(can.height).toBe(size.y * scale);
  expect(can.height).toBe(0.12);

  respond(readFileSync(canPaths.asset));
  const geometry = await loadCanGeometry();
  expect(expandedBits(geometry).equals(Buffer.concat(parts))).toBe(true);
  expect(Object.keys(geometry.attributes).sort()).toEqual(["normal", "position"]);
  expect(geometry.index!.count).toBe(parts.reduce((count, part) => count + part.length / 24, 0));
  // Real deduplication and UV removal must reduce the shipped geometry payload.
  expect(readFileSync(canPaths.asset).length).toBeLessThan(readFileSync(canPaths.buffer).length / 2);
  const bounds = geometry.boundingBox!.clone();
  const sphere = geometry.boundingSphere!.clone();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  expect(geometry.boundingBox).toEqual(bounds);
  expect(geometry.boundingSphere).toEqual(sphere);
  const mesh = new THREE.Mesh(geometry);
  mesh.scale.setScalar(can.scale);
  mesh.position.fromArray(can.position);
  const normalized = new THREE.Box3().setFromObject(mesh);
  expect(normalized.getCenter(new THREE.Vector3()).length()).toBeLessThan(1e-16);
  expect(normalized.getSize(new THREE.Vector3()).y).toBeCloseTo(0.12, 15);
  geometry.dispose();
});

it("really rebakes the committed asset deterministically and rejects stale provenance or corrupted geometry", () => {
  const root = mkdtempSync(join(tmpdir(), "captiva-can-bake-"));
  roots.push(root);
  execFileSync(process.execPath, [resolve(__dirname, "../scripts/bake-can-model.mjs"), "--out-dir", root]);
  const paths = { asset: join(root, "can.bin"), manifest: join(root, "can.json") };
  const bytes = readFileSync(paths.asset);
  const manifest = readFileSync(paths.manifest, "utf8");
  expect(bytes.equals(readFileSync(canPaths.asset))).toBe(true);
  expect(manifest).toBe(readFileSync(canPaths.manifest, "utf8"));
  expect(verifyCanModel(paths)).toEqual(can);

  const stale = JSON.parse(manifest);
  stale.inputs["scripts/inputs/can/buffer.bin"] = "stale";
  writeFileSync(paths.manifest, JSON.stringify(stale));
  expect(() => verifyCanModel(paths)).toThrow(/source or Three.js changed/);
  writeFileSync(paths.manifest, manifest);
  bytes[20] ^= 1;
  writeFileSync(paths.asset, bytes);
  expect(() => verifyCanModel(paths)).toThrow(/asset changed/);

  // Even an updated hash cannot bless an invalid binary layout.
  bytes.writeUInt32LE(can.indices - 3, 12);
  writeFileSync(paths.asset, bytes);
  writeFileSync(paths.manifest, JSON.stringify({ ...can, sha256: canDigest(bytes) }));
  expect(() => verifyCanModel(paths)).toThrow(/Invalid can model geometry/);
});

it("loads fresh geometry and backing arrays without baking its transform into float32 attributes", async () => {
  respond(readFileSync(canPaths.asset));
  const first = await loadCanGeometry();
  const second = await loadCanGeometry();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(second).not.toBe(first);
  expect(second.getAttribute("position").array.buffer).not.toBe(first.getAttribute("position").array.buffer);
  const buffer = first.getAttribute("position").array.buffer;
  expect(first.getAttribute("normal").array.buffer).toBe(buffer);
  expect(first.index!.array.buffer).toBe(buffer);
  first.getAttribute("position").setX(0, 123);
  expect(second.getAttribute("position").getX(0)).not.toBe(123);
  first.dispose();
  second.dispose();
});

it("rejects unavailable, truncated and wrong-format geometry instead of constructing broken meshes", async () => {
  respond(new Uint8Array(), 404);
  await expect(loadCanGeometry()).rejects.toThrow(/Failed to load can model: 404/);
  respond(new Uint8Array(8));
  await expect(loadCanGeometry()).rejects.toThrow(/header/);
  respond(new Uint8Array(16));
  await expect(loadCanGeometry()).rejects.toThrow(/format/);
  respond(readFileSync(canPaths.asset).subarray(0, -1));
  await expect(loadCanGeometry()).rejects.toThrow(/geometry/);
});
