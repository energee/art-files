// @vitest-environment happy-dom
// canscene-assets.test.ts — tab switches and idle eviction rebuild CanScene, so the
// parsed can and HDRI are kept at module level and shared (#733). Each test
// re-imports the module so its cache starts empty. The renderer and the loaders
// are faked; the can and texture objects are real.
import type * as THREE from "three";
import { beforeEach, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({ can: 0, hdr: 0, failNext: false }));
vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class WebGLRenderer {
    domElement = document.createElement("canvas");
    capabilities = { getMaxAnisotropy: () => 1 };
    toneMapping = 0; toneMappingExposure = 1;
    setPixelRatio() {} setSize() {} render() {} forceContextLoss() {} dispose() {}
  }
  return { ...actual, WebGLRenderer };
});
vi.mock("../src/three/canModel", async () => {
  const { BoxGeometry } = await import("three");
  return {
    async loadCanGeometry() {
      loads.can++;
      if (loads.failNext) throw new Error("offline");
      return new BoxGeometry(1, 2, 1);
    },
  };
});
vi.mock("../src/three/studioEnvironment", async () => {
  const { CubeTexture } = await import("three");
  return {
    async loadStudioEnvironment() {
      loads.hdr++;
      if (loads.failNext) throw new Error("offline");
      return new CubeTexture();
    },
  };
});

type Internals = {
  canModel: THREE.Mesh | null;
  scene: THREE.Scene;
};

async function freshModule() {
  vi.resetModules();
  const { CanScene } = await import("../src/three/canScene");
  return async () => {
    const scene = new CanScene(document.createElement("div"));
    const internals = scene as unknown as Internals;
    await vi.waitFor(() => {
      expect(internals.canModel).not.toBeNull();
      expect(internals.scene.environment).not.toBeNull();
    });
    return { scene, internals };
  };
}

beforeEach(() => {
  Object.assign(loads, { can: 0, hdr: 0, failNext: false });
  const context = new Proxy({}, {
    get: (_, name) => (name === "createRadialGradient" ? () => ({ addColorStop() {} }) : () => {}),
    set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
});

it("shares speculative asset loads with an immediately opened preview", async () => {
  const enter = await freshModule();
  const { preloadCanAssets } = await import("../src/three/canScene");
  const pending = preloadCanAssets("can");
  const { scene } = await enter();
  await pending;
  expect(loads).toMatchObject({ can: 1, hdr: 1 });
  scene.dispose();
});

it("leaves the model unloaded through Rendered intent and entry, then shares one load across quick switches", async () => {
  vi.resetModules();
  const { CanScene, preloadCanAssets } = await import("../src/three/canScene");
  await preloadCanAssets("flat");
  const scene = new CanScene(document.createElement("div"), "flat");
  const internals = scene as unknown as Internals;
  await vi.waitFor(() => expect(internals.scene.environment).not.toBeNull());
  expect(loads).toMatchObject({ can: 0, hdr: 1 });
  scene.setMode("can");
  scene.setMode("pack");
  scene.setMode("flat");
  await vi.waitFor(() => expect(internals.canModel).not.toBeNull());
  expect(loads.can).toBe(1);
  const visible: THREE.Object3D[] = [];
  internals.scene.traverseVisible(o => visible.push(o));
  expect(visible).not.toContain(internals.canModel);
  scene.dispose();
});

it("parses the can and the HDRI once across scenes", async () => {
  const enter = await freshModule();
  for (let entry = 0; entry < 3; entry++) (await enter()).scene.dispose();
  expect(loads).toMatchObject({ can: 1, hdr: 1 });
});

it("gives each scene its own model over the shared geometry", async () => {
  const enter = await freshModule();
  const first = await enter();
  const model = first.internals.canModel!;
  const { x: scale } = model.scale;
  first.scene.dispose();

  const second = await enter();
  const again = second.internals.canModel!;
  expect(again).not.toBe(model);
  expect(again.geometry).toBe(model.geometry);
  expect(again.material).not.toBe(model.material);
  // Sized from the pristine model, not from one a scene already scaled.
  expect(again.scale.x).toBe(scale);
  second.scene.dispose();
});

it("lets a scene free its environment without touching the next one's", async () => {
  const enter = await freshModule();
  const first = await enter();
  const second = await enter();
  const freed = vi.fn();
  const environment = second.internals.scene.environment!;
  environment.addEventListener("dispose", freed);
  expect(environment).not.toBe(first.internals.scene.environment);
  expect(environment.source).toBe(first.internals.scene.environment!.source);
  first.scene.dispose();
  expect(freed).not.toHaveBeenCalled();
  second.scene.dispose();
  expect(freed).toHaveBeenCalledTimes(1);
});

it("retries a failed load on the next entry", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const enter = await freshModule();
  loads.failNext = true;
  const { CanScene } = await import("../src/three/canScene");
  const failed = new CanScene(document.createElement("div"));
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
  failed.dispose();

  loads.failNext = false;
  (await enter()).scene.dispose();
  expect(loads).toMatchObject({ can: 2, hdr: 2 });
  warn.mockRestore();
});
