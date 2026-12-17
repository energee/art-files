import * as THREE from "three";
import canUrl from "./assets/can.bin?url";
import can from "./assets/can.json";

/** Fresh geometry ownership; the scene decides whether to cache or share it.
 * Positions/normals remain authored float32 bits. Apply can.json's transform
 * to the mesh, not its attributes, to avoid a second precision conversion. */
export async function loadCanGeometry(): Promise<THREE.BufferGeometry> {
  const response = await fetch(canUrl);
  if (!response.ok) throw new Error(`Failed to load can model: ${response.status}`);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength < 16) throw new Error("Invalid can model header");
  const header = new DataView(bytes, 0, 16);
  if (header.getBigUint64(0, true) !== 0x0031444f4d4e4143n) throw new Error("Invalid can model format"); // CANMOD1\0
  const vertices = header.getUint32(8, true);
  const indices = header.getUint32(12, true);
  const IndexArray = vertices <= 65536 ? Uint16Array : Uint32Array;
  if (!vertices || !indices || indices % 3 || vertices !== can.vertices || indices !== can.indices ||
      bytes.byteLength !== 16 + vertices * 24 + indices * IndexArray.BYTES_PER_ELEMENT)
    throw new Error("Invalid can model geometry");

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(bytes, 16, vertices * 3), 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(bytes, 16 + vertices * 12, vertices * 3), 3));
  geometry.setIndex(new THREE.BufferAttribute(new IndexArray(bytes, 16 + vertices * 24, indices), 1));
  geometry.boundingBox = new THREE.Box3(new THREE.Vector3().fromArray(can.bounds.min), new THREE.Vector3().fromArray(can.bounds.max));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3().fromArray(can.sphere.center), can.sphere.radius);
  return geometry;
}
