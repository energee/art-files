import * as THREE from "three";
import { ART } from "@/layout";
import type { Point, Projection, SurfaceHit } from "@/surface";

/** Printed meshes are vertical ruled strips, with one segment in y. Bodies
 * need no UVs. The backing is implicit: a sheet occludes from either side. */
export type ProjectionFace = { mesh: THREE.Mesh; copy: number; sheet: boolean };
type Node = { box: THREE.Box3; start: number; end: number; left?: Node; right?: Node };
type GeometryIndex = {
  root: Node;
  triangles: Uint32Array;
  position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  index: THREE.BufferAttribute | null;
};
const indices = new WeakMap<THREE.BufferGeometry, GeometryIndex>();

function geometryIndex(geometry: THREE.BufferGeometry): GeometryIndex {
  const cached = indices.get(geometry);
  if (cached) return cached;
  const position = geometry.getAttribute("position"), index = geometry.index;
  const count = Math.floor((index?.count ?? position.count) / 3);
  // The body has over 40,000 triangles. Sorting and copying a list at every
  // level held the first editor frame up longer than its shader work. Keep one
  // permutation, partition only to the median, and discard the bounds scratch
  // after building. Every original triangle still participates in picking.
  const triangles = new Uint32Array(count);
  const bounds = new Float64Array(count * 6);
  const p = new THREE.Vector3(), triangleBox = new THREE.Box3();
  for (let t = 0; t < count; t++) {
    triangles[t] = t;
    triangleBox.makeEmpty();
    for (let j = 0; j < 3; j++) triangleBox.expandByPoint(p.fromBufferAttribute(position, index ? index.getX(t * 3 + j) : t * 3 + j));
    triangleBox.min.toArray(bounds, t * 6);
    triangleBox.max.toArray(bounds, t * 6 + 3);
  }
  const build = (start: number, end: number): Node => {
    const box = new THREE.Box3();
    for (let i = start; i < end; i++) {
      const offset = triangles[i] * 6;
      box.min.min(p.fromArray(bounds, offset));
      box.max.max(p.fromArray(bounds, offset + 3));
    }
    const node: Node = { box, start, end };
    if (end - start <= 8) return node;
    const x = box.max.x - box.min.x, y = box.max.y - box.min.y, z = box.max.z - box.min.z;
    let axis = 2;
    if (x >= y && x >= z) axis = 0;
    else if (y >= z) axis = 1;
    // Twice the centroid, so no division or separate centroid allocation.
    const center = (t: number) => bounds[t * 6 + axis] + bounds[t * 6 + axis + 3];
    const middle = (start + end) >>> 1;
    let left = start, right = end - 1;
    while (left < right) {
      const pivot = center(triangles[(left + right) >>> 1]);
      let low = left, high = right;
      while (low <= high) {
        while (center(triangles[low]) < pivot) low++;
        while (center(triangles[high]) > pivot) high--;
        if (low <= high) {
          const t = triangles[low];
          triangles[low++] = triangles[high];
          triangles[high--] = t;
        }
      }
      if (middle <= high) right = high;
      else if (middle >= low) left = low;
      else break;
    }
    node.left = build(start, middle);
    node.right = build(middle, end);
    return node;
  };
  const result = { root: build(0, count), triangles, position, index };
  indices.set(geometry, result);
  return result;
}

function inTrim(u: number, v: number, radius: number): boolean {
  if (u < 0 || u > 1 || v < 0 || v > 1) return false;
  const x = radius - Math.min(u, 1 - u) * ART.w;
  const y = radius - Math.min(v, 1 - v) * ART.h;
  return Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0) <= radius + 1e-8;
}

type Entry = { mesh: THREE.Mesh; inverse: THREE.Matrix4; geometry: GeometryIndex; face?: ProjectionFace };
type RayHit = { face?: ProjectionFace; u: number; v: number; front: boolean };

/** CPU triangle BVHs are shared by clones and retained with the geometry.
 * Point projection samples a strip in O(1), then uses the BVH only for depth:
 * it never walks/raycasts the complete can mesh for an overlay vertex. */
export class SceneProjection implements Projection {
  copies = 0;
  private faces: ProjectionFace[] = [];
  private entries: Entry[] = [];
  private rect = { left: 0, top: 0, width: 1, height: 1 };
  private radius = 0;
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly localRay = new THREE.Ray();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private readonly hit = new THREE.Vector3();
  private readonly world = new THREE.Vector3();
  private readonly bary = new THREE.Vector3();
  private readonly triangle = new THREE.Triangle();
  private readonly sample = new THREE.Vector3();
  private readonly lower = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly view = new THREE.Vector3();
  private readonly boxHit = new THREE.Vector3();
  private readonly rayHit: RayHit = { u: 0, v: 0, front: false };
  private nearestDistance = Infinity;
  private found = false;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  /** Call after world matrices have been updated for a drawn frame. */
  update(faces: ProjectionFace[], bodies: THREE.Mesh[], rect: Pick<DOMRect, "left" | "top" | "width" | "height">, radius: number) {
    this.faces = faces;
    this.copies = faces.length;
    this.rect = rect;
    this.radius = radius;
    this.entries = [
      ...faces.map(face => ({ mesh: face.mesh, face })),
      ...bodies.map(mesh => ({ mesh })),
    ].map(entry => ({ ...entry, inverse: entry.mesh.matrixWorld.clone().invert(), geometry: geometryIndex(entry.mesh.geometry) }));
  }

  private setRay(x: number, y: number) {
    this.ndc.set((x - this.rect.left) / this.rect.width * 2 - 1, 1 - (y - this.rect.top) / this.rect.height * 2);
    this.raycaster.setFromCamera(this.ndc, this.camera);
  }

  private nearest(): RayHit | null {
    this.nearestDistance = Infinity;
    this.found = false;
    for (const entry of this.entries) {
      this.localRay.copy(this.raycaster.ray).applyMatrix4(entry.inverse);
      this.intersect(entry, entry.geometry.root);
    }
    return this.found ? this.rayHit : null;
  }

  private intersect(entry: Entry, node: Node) {
    if (!this.localRay.intersectBox(node.box, this.boxHit)) return;
    // intersectBox returns the exit when inside; only prune by the entry.
    if (!node.box.containsPoint(this.localRay.origin)) {
      this.boxHit.applyMatrix4(entry.mesh.matrixWorld);
      if (this.boxHit.distanceTo(this.raycaster.ray.origin) > this.nearestDistance + 1e-8) return;
    }
    if (node.left && node.right) {
      this.intersect(entry, node.left);
      this.intersect(entry, node.right);
      return;
    }
    const { position, index, triangles } = entry.geometry;
    const uv = entry.mesh.geometry.getAttribute("uv");
    for (let i = node.start; i < node.end; i++) {
      const t = triangles[i];
      const ia = index ? index.getX(t * 3) : t * 3;
      const ib = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const ic = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      this.a.fromBufferAttribute(position, ia);
      this.b.fromBufferAttribute(position, ib);
      this.c.fromBufferAttribute(position, ic);
      if (!this.localRay.intersectTriangle(this.a, this.b, this.c, false, this.hit)) continue;
      this.world.copy(this.hit).applyMatrix4(entry.mesh.matrixWorld);
      const distance = this.world.distanceTo(this.raycaster.ray.origin);
      if (distance >= this.nearestDistance) continue;
      let u = 0, v = 0;
      if (entry.face) {
        this.triangle.set(this.a, this.b, this.c).getBarycoord(this.hit, this.bary);
        u = uv.getX(ia) * this.bary.x + uv.getX(ib) * this.bary.y + uv.getX(ic) * this.bary.z;
        v = uv.getY(ia) * this.bary.x + uv.getY(ib) * this.bary.y + uv.getY(ic) * this.bary.z;
        if (!inTrim(u, v, this.radius)) continue;
      }
      this.normal.subVectors(this.b, this.a).cross(this.view.subVectors(this.c, this.a));
      const front = this.normal.dot(this.localRay.direction) < 0;
      // A cylinder is printed on its outside only; its bare body still
      // blocks the ray. A sheet also blocks rays with its stock back.
      if (entry.face && !entry.face.sheet && !front) continue;
      this.nearestDistance = distance;
      this.found = true;
      this.rayHit.face = entry.face;
      this.rayHit.u = u;
      this.rayHit.v = v;
      this.rayHit.front = front;
    }
  }

  pick(clientX: number, clientY: number, copy?: number): SurfaceHit | null {
    if (!this.rect.width || !this.rect.height) return null;
    this.setRay(clientX, clientY);
    const hit = this.nearest();
    if (!hit?.face || !hit.front || (copy !== undefined && hit.face.copy !== copy)) return null;
    return { x: ART.x + hit.u * ART.w, y: ART.y + (1 - hit.v) * ART.h, copy: hit.face.copy };
  }

  /** Both scene geometries have one vertical row of parallelograms. Sampling
   * the actual columns (not an ideal cylinder) matches the rendered facets. */
  private point(face: ProjectionFace, x: number, y: number, out: THREE.Vector3): boolean {
    const geometry = face.mesh.geometry as THREE.PlaneGeometry | THREE.CylinderGeometry;
    const parameters = geometry.parameters;
    const segments = "widthSegments" in parameters ? parameters.widthSegments : parameters.radialSegments;
    const u = (x - ART.x) / ART.w, v = (y - ART.y) / ART.h;
    const column = Math.min(segments - 1, Math.max(0, Math.floor(u * segments)));
    const f = u * segments - column;
    const p = geometry.getAttribute("position");
    out.fromBufferAttribute(p, column);
    this.lower.fromBufferAttribute(p, column + 1);
    out.lerp(this.lower, f);
    this.lower.fromBufferAttribute(p, column + segments + 1);
    // y is constant along each row, including bent planes and cylinders.
    out.y += (this.lower.y - out.y) * v;
    out.applyMatrix4(face.mesh.matrixWorld);
    return inTrim(u, 1 - v, this.radius);
  }

  private screen(face: ProjectionFace, x: number, y: number): Point {
    this.point(face, x, y, this.sample);
    this.sample.project(this.camera);
    return { x: this.rect.left + (this.sample.x + 1) * this.rect.width / 2, y: this.rect.top + (1 - this.sample.y) * this.rect.height / 2 };
  }

  private face(copy: number) {
    for (const face of this.faces) if (face.copy === copy) return face;
    return undefined;
  }

  project(x: number, y: number, copy: number): Point | null {
    if (!this.rect.width || !this.rect.height) return null;
    const face = this.face(copy);
    if (!face || !this.point(face, x, y, this.sample)) return null;
    this.sample.project(this.camera);
    if (this.sample.z < -1 || this.sample.z > 1) return null;
    const px = this.rect.left + (this.sample.x + 1) * this.rect.width / 2;
    const py = this.rect.top + (1 - this.sample.y) * this.rect.height / 2;
    this.setRay(px, py);
    const hit = this.nearest();
    // Comparing UVs also rejects the opposite side of the same cylinder and
    // the other edge across its seam, even when their pixels coincide.
    if (!hit?.front || hit.face !== face || Math.abs(hit.u * ART.w + ART.x - x) > 1e-4 || Math.abs((1 - hit.v) * ART.h + ART.y - y) > 1e-4) return null;
    return { x: px, y: py };
  }

  drag(clientX: number, clientY: number, copy: number): (x: number, y: number) => Point {
    const face = this.face(copy);
    const start = this.pick(clientX, clientY, copy);
    if (!face || !start) return () => ({ x: 0, y: 0 });
    let anchor: Point = start, cursor = { x: clientX, y: clientY };
    let dx = { x: 1, y: 0 }, dy = { x: 0, y: 1 };
    const tangent = () => {
      const center = this.screen(face, anchor.x, anchor.y);
      const right = this.screen(face, anchor.x + 0.01, anchor.y);
      const down = this.screen(face, anchor.x, anchor.y + 0.01);
      dx = { x: (right.x - center.x) / 0.01, y: (right.y - center.y) / 0.01 };
      dy = { x: (down.x - center.x) / 0.01, y: (down.y - center.y) / 0.01 };
    };
    tangent();
    return (x, y) => {
      const hit = this.pick(x, y, copy);
      if (hit && Math.abs(hit.x - anchor.x) < ART.w / 2) {
        anchor = hit; cursor = { x, y }; tangent();
        return { x: hit.x - start.x, y: hit.y - start.y };
      }
      // Continue in the last visible tangent rather than stopping at the
      // silhouette, jumping the seam, or acquiring a different pack copy.
      const determinant = dx.x * dy.y - dx.y * dy.x;
      if (Math.abs(determinant) < 1e-10) return { x: anchor.x - start.x, y: anchor.y - start.y };
      const sx = x - cursor.x, sy = y - cursor.y;
      return {
        x: anchor.x - start.x + (sx * dy.y - sy * dy.x) / determinant,
        y: anchor.y - start.y + (sy * dx.x - sx * dx.y) / determinant,
      };
    };
  }
}
