import * as THREE from "three";
import { expect, it, vi } from "vitest";
import { ART, setBleed, SHIPPED_BLEED_IN } from "../src/layout";
import { bendPlane } from "../src/three/canScene";
import { SceneProjection, type ProjectionFace } from "../src/three/projection";

const rect = { left: 37, top: 59, width: 800, height: 600 };
const center = () => ({ x: ART.x + ART.w / 2, y: ART.y + ART.h / 2 });
function setup(faces: ProjectionFace[], bodies: THREE.Mesh[] = [], radius = 0, eye = new THREE.Vector3(0, 0, 5)) {
  const camera = new THREE.PerspectiveCamera(40, rect.width / rect.height, 0.01, 100);
  camera.position.copy(eye);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  for (const mesh of [...faces.map(face => face.mesh), ...bodies]) mesh.updateMatrixWorld(true);
  const projection = new SceneProjection(camera);
  projection.update(faces, bodies, rect, radius);
  return projection;
}
function sheet(radius = Infinity) {
  return new THREE.Mesh(bendPlane(new THREE.PlaneGeometry(2, 1.25, 64, 1), radius));
}
function can() {
  const wrap = Math.PI * 1.9;
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(1.005, 1.005, 1.25, 64, 1, true, 0, wrap));
  mesh.rotation.y = -wrap / 2;
  return mesh;
}

it("maps a flat sheet to independently calculated perspective screen coordinates", () => {
  const projection = setup([{ mesh: sheet(), copy: 0, sheet: true }]);
  // A 2 by 1.25 plane at distance 5, with a 40-degree vertical FOV:
  // pixels per world unit = half viewport height / (distance * tan(FOV / 2)).
  const scale = 300 / (5 * Math.tan(Math.PI / 9));
  const x = ART.x + ART.w * 0.75, y = ART.y + ART.h * 0.25;
  const screen = { x: 437 + 0.5 * scale, y: 359 - 0.3125 * scale };
  expect(projection.project(x, y, 0)?.x).toBeCloseTo(screen.x, 5);
  expect(projection.project(x, y, 0)?.y).toBeCloseTo(screen.y, 5);
  expect(projection.pick(screen.x, screen.y)).toMatchObject({
    copy: 0, x: expect.closeTo(x, 5), y: expect.closeTo(y, 5),
  });
});

it.each([Infinity, 1.5, 0.5])("round trips actual flat/bent triangles at radius %s with client offsets and page bleed", radius => {
  const projection = setup([{ mesh: sheet(radius), copy: 0, sheet: true }]);
  for (const [u, v] of [[0.22, 0.2], [0.5, 0.5], [0.76, 0.87]]) {
    const x = ART.x + u * ART.w, y = ART.y + v * ART.h;
    const screen = projection.project(x, y, 0)!;
    expect(screen).not.toBeNull();
    const hit = projection.pick(screen.x, screen.y)!;
    expect(hit.copy).toBe(0);
    expect(hit.x).toBeCloseTo(x, 5);
    expect(hit.y).toBeCloseTo(y, 5);
  }
});

it("uses the current page bleed without changing the printed trim", () => {
  try {
    setBleed(0.25);
    const projection = setup([{ mesh: sheet(), copy: 0, sheet: true }]);
    const screen = projection.project(ART.x + ART.w / 2, ART.y + ART.h / 2, 0)!;
    const hit = projection.pick(screen.x, screen.y)!;
    expect(hit.x).toBeCloseTo(18 + ART.w / 2, 6);
    expect(hit.y).toBeCloseTo(18 + ART.h / 2, 6);
    expect(projection.project(0, ART.y + 20, 0)).toBeNull();
  } finally { setBleed(SHIPPED_BLEED_IN); }
});

it("rejects stock backs and die-cut corners for picking and overlays", () => {
  const front = sheet();
  const projection = setup([{ mesh: front, copy: 0, sheet: true }], [], 40);
  const corner = setup([{ mesh: front, copy: 0, sheet: true }]).project(ART.x + 1, ART.y + 1, 0)!;
  expect(projection.pick(corner.x, corner.y)).toBeNull();
  expect(projection.project(ART.x + 1, ART.y + 1, 0)).toBeNull();
  front.rotation.y = Math.PI;
  const back = setup([{ mesh: front, copy: 0, sheet: true }]);
  expect(back.pick(rect.left + rect.width / 2, rect.top + rect.height / 2)).toBeNull();
  expect(back.project(center().x, center().y, 0)).toBeNull();
});

it("occludes folded-back sheet points with the visible sheet itself", () => {
  const projection = setup([{ mesh: sheet(0.35), copy: 0, sheet: true }]);
  expect(projection.project(ART.x + ART.w * 0.95, center().y, 0)).toBeNull();
  expect(projection.project(center().x, center().y, 0)).not.toBeNull();
});

it("round trips cylinder UVs, rejects the hidden seam, and lets the bare body block hits through the seam gap", () => {
  const label = can();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1.6, 64));
  const projection = setup([{ mesh: label, copy: 0, sheet: false }], [body]);
  for (const u of [0.35, 0.5, 0.65]) {
    const x = ART.x + ART.w * u;
    const screen = projection.project(x, center().y, 0)!;
    expect(screen).not.toBeNull();
    expect(projection.pick(screen.x, screen.y)!.x).toBeCloseTo(x, 5);
  }
  expect(projection.project(ART.x + 1, center().y, 0)).toBeNull();
  const rear = setup([{ mesh: label, copy: 0, sheet: false }], [body], 0, new THREE.Vector3(0, 0, -5));
  expect(rear.pick(rect.left + rect.width / 2, rect.top + rect.height / 2)).toBeNull();
});

it("resolves nearest pack copy and does not pick through another copy or a body", () => {
  const near = can(), far = can();
  near.position.z = 1.2; far.position.z = -1.2;
  const projection = setup([{ mesh: far, copy: 0, sheet: false }, { mesh: near, copy: 1, sheet: false }]);
  const screen = projection.project(center().x, center().y, 1)!;
  expect(projection.copies).toBe(2);
  expect(projection.pick(screen.x, screen.y)!.copy).toBe(1);
  expect(projection.pick(screen.x, screen.y, 0)).toBeNull();
  expect(projection.project(center().x, center().y, 0)).toBeNull();
  const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.2));
  body.position.z = 3;
  const blocked = setup([{ mesh: near, copy: 1, sheet: false }], [body]);
  expect(blocked.pick(screen.x, screen.y)).toBeNull();
  expect(blocked.project(center().x, center().y, 1)).toBeNull();
});

it.each([false, true])("preserves exact body occlusion after partitioning indexed=%s triangles", indexed => {
  const label = sheet();
  const geometry = new THREE.TorusKnotGeometry(0.45, 0.12, 48, 8);
  const body = new THREE.Mesh(indexed ? geometry : geometry.toNonIndexed(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  body.position.z = 1;
  body.rotation.set(0.3, 0.7, 0.2);
  const projection = setup([{ mesh: label, copy: 0, sheet: true }], [body]);
  const visibleSheet = setup([{ mesh: label, copy: 0, sheet: true }]);
  const camera = new THREE.PerspectiveCamera(40, rect.width / rect.height, 0.01, 100);
  camera.position.z = 5;
  camera.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let blocked = 0, visible = 0;
  for (let row = 1; row < 10; row++) {
    for (let column = 1; column < 10; column++) {
      const x = ART.x + ART.w * column / 10, y = ART.y + ART.h * row / 10;
      const screen = visibleSheet.project(x, y, 0)!;
      ndc.set((screen.x - rect.left) / rect.width * 2 - 1, 1 - (screen.y - rect.top) / rect.height * 2);
      raycaster.setFromCamera(ndc, camera);
      if (raycaster.intersectObject(body).length) {
        blocked++;
        expect(projection.pick(screen.x, screen.y)).toBeNull();
        expect(projection.project(x, y, 0)).toBeNull();
      } else {
        visible++;
        expect(projection.pick(screen.x, screen.y)).toMatchObject({ x: expect.closeTo(x, 5), y: expect.closeTo(y, 5) });
        expect(projection.project(x, y, 0)).not.toBeNull();
      }
    }
  }
  expect(blocked).toBeGreaterThan(0);
  expect(visible).toBeGreaterThan(0);
});

it("partitions coincident triangle centers without dropping an occluder or modifying geometry", () => {
  const geometry = new THREE.PlaneGeometry(0.6, 0.6);
  const original = geometry.index!.array.slice();
  const repeated = Array.from({ length: 32 }, () => [...original]).flat();
  geometry.setIndex(repeated);
  const body = new THREE.Mesh(geometry);
  body.position.z = 1;
  const projection = setup([{ mesh: sheet(), copy: 0, sheet: true }], [body]);
  const visibleSheet = setup([{ mesh: sheet(), copy: 0, sheet: true }]);
  const middle = visibleSheet.project(center().x, center().y, 0)!;
  const edge = visibleSheet.project(ART.x + ART.w * 0.9, center().y, 0)!;
  expect(projection.pick(middle.x, middle.y)).toBeNull();
  expect(projection.project(center().x, center().y, 0)).toBeNull();
  expect(projection.pick(edge.x, edge.y)).not.toBeNull();
  expect([...geometry.index!.array]).toEqual(repeated);
});

it("continues a drag beyond trim in the same tangent and returns cumulative page deltas", () => {
  const projection = setup([{ mesh: sheet(), copy: 0, sheet: true }]);
  const p = center();
  const start = projection.project(p.x, p.y, 0)!;
  const right = projection.project(p.x + 100, p.y, 0)!;
  const drag = projection.drag(start.x, start.y, 0);
  expect(drag(right.x, right.y).x).toBeCloseTo(100, 5);
  const beyond = drag(start.x + 5 * (right.x - start.x), start.y);
  expect(beyond.x).toBeCloseTo(500, 4);
  expect(beyond.y).toBeCloseTo(0, 5);
  expect(drag(start.x, start.y).x).toBeCloseTo(0, 5);
});

it("continues a cylinder drag past the silhouette rather than acquiring a rear face", () => {
  const projection = setup([{ mesh: can(), copy: 0, sheet: false }]);
  const p = center();
  const start = projection.project(p.x, p.y, 0)!;
  const visible = projection.project(ART.x + ART.w * 0.66, p.y, 0)!;
  const drag = projection.drag(start.x, start.y, 0);
  const first = drag(visible.x, visible.y);
  const outside = drag(visible.x + 80, visible.y);
  const farther = drag(visible.x + 160, visible.y);
  expect(outside.x).toBeGreaterThan(first.x);
  expect(farther.x).toBeGreaterThan(outside.x);
  expect(farther.x - outside.x).toBeCloseTo(outside.x - first.x, 4);
});

it("projects thousands of overlay vertices without mesh raycasting", () => {
  const label = can();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1.6, 256, 16));
  const raycast = vi.spyOn(THREE.Mesh.prototype, "raycast");
  try {
    const projection = setup([{ mesh: label, copy: 0, sheet: false }], [body]);
    for (let i = 0; i < 2000; i++) {
      expect(projection.project(ART.x + ART.w * (0.4 + (i % 100) / 500), ART.y + ART.h * (0.1 + Math.floor(i / 100) / 25), 0)).not.toBeNull();
    }
    expect(raycast).not.toHaveBeenCalled();
  } finally { raycast.mockRestore(); }
});
