// @vitest-environment happy-dom
// canscene-rebuild.test.ts — what one edit costs the 3D view. A rebuild swaps
// the label's maps on the live material and meshes; the counts here stand in
// for GL work (a disposed material relinks its shaders, a new texture is an
// upload), because happy-dom has no WebGL. Only the renderer, the 2D canvas
// context and asset loading are faked.
import * as THREE from "three";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class WebGLRenderer {
    domElement = document.createElement("canvas");
    capabilities = { getMaxAnisotropy: () => 1 };
    toneMapping = 0; toneMappingExposure = 1;
    setPixelRatio() {} getPixelRatio() { return 2; } setSize() {} forceContextLoss() {} dispose() {}
    extensions = { has: () => false };
    getContext() { return { isContextLost: () => false }; }
    compile() {}
    compileAsync = vi.fn(async () => {});
    initTexture = vi.fn();
    xr = { enabled: false };
    shadowMap = { enabled: false };
    autoClear = true;
    target: THREE.WebGLRenderTarget | null = null;
    getRenderTarget() { return this.target; }
    getActiveCubeFace() { return 0; }
    getActiveMipmapLevel() { return 0; }
    setRenderTarget(target: THREE.WebGLRenderTarget | null) { this.target = target; }
    render() {
      if (this.target) renders.maskPasses++;
      else renders.count++;
    }
  }
  return { ...actual, WebGLRenderer };
});
const renders = vi.hoisted(() => ({ count: 0, maskPasses: 0 }));
/** Calls that pull pixels back to or from a 2D canvas on the main thread. */
const readbacks = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/three/canModel", () => ({ loadCanGeometry: async () => new THREE.BoxGeometry(1, 2, 1) }));
vi.mock("../src/three/studioEnvironment", () => ({ loadStudioEnvironment: async () => new THREE.CubeTexture() }));
import { CanScene, type CanSceneMode } from "../src/three/canScene";
import { buildLabelTextures, type LabelTextures } from "../src/three/labelTextures";

type Label = THREE.MeshStandardMaterial;
type Internals = {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  textures: LabelTextures;
  canModel: THREE.Object3D | null;
  labelMaterial: Label;
  labelMesh: THREE.Mesh;
  flat: { front: THREE.Mesh; back: THREE.Mesh<THREE.BufferGeometry, Label> };
  packGroup: THREE.Group | null;
};

const canvas = () => {
  const c = document.createElement("canvas");
  c.width = 8; c.height = 4;
  return c;
};
const plates = (): LabelTextures => ({
  art: canvas(), mask: { canvas: canvas(), plan: [], assets: {}, fontCss: "serif", bleedShift: 0 },
});

let frames: Map<number, FrameRequestCallback>;
const drainFrames = () => {
  while (frames.size) {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  }
};

beforeEach(() => {
  renders.count = 0;
  renders.maskPasses = 0;
  vi.stubGlobal("ImageData", class { constructor(public data: Uint8ClampedArray) {} });
  frames = new Map();
  let nextFrame = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  // Only canvas sizes and call counts matter here, never the pixels.
  const pixels = () => {
    readbacks.count++;
    throw new Error("GPU previews must not read back canvas pixels");
  };
  const calls: Record<string, () => unknown> = {
    getImageData: pixels, createImageData: pixels, putImageData: () => { readbacks.count++; },
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  const context = new Proxy({ canvas: { width: 2341 } }, {
    get: (target, name: string) => name === "canvas" ? target.canvas : calls[name] ?? (() => {}), set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
});

async function loadedScene(mode: CanSceneMode = "can") {
  const host = document.createElement("div");
  Object.defineProperties(host, { clientWidth: { value: 640 }, clientHeight: { value: 480 } });
  const scene = new CanScene(host, mode);
  const internals = scene as unknown as Internals;
  await vi.waitFor(() => {
    expect(internals.scene.environment).not.toBeNull();
    if (mode !== "flat") expect(internals.canModel).not.toBeNull();
  });
  scene.applyTextures(plates());
  drainFrames();
  return { scene, internals };
}

it("parks without drawing, then reuses every map and the processed environment", async () => {
  const { scene, internals } = await loadedScene();
  const hdr = internals.scene.environment;
  const { map, metalnessMap } = internals.labelMaterial;
  scene.setZoom(2);
  expect(scene.pause()).toBe(true);
  const before = renders.count;
  scene.resize();
  drainFrames();
  expect(renders.count).toBe(before);
  expect(internals.renderer.domElement.hidden).toBe(true);
  scene.applyTextures(internals.textures);
  drainFrames();
  expect(renders.count).toBeGreaterThan(before);
  expect(internals.renderer.domElement.hidden).toBe(false);
  expect(internals.labelMaterial.map).toBe(map);
  expect(internals.labelMaterial.metalnessMap).toBe(metalnessMap);
  expect(internals.scene.environment).toBe(hdr);
  expect(internals.renderer.compileAsync).not.toHaveBeenCalled();
  scene.dispose();
});

it.each(["resume", "dispose", "failure"] as const)("handles %s while shaders are outstanding", async (action) => {
  const { scene, internals } = await loadedScene();
  vi.spyOn(internals.renderer.extensions, "has").mockReturnValue(true);
  let finish!: () => void;
  vi.mocked(internals.renderer.compileAsync).mockReturnValueOnce(new Promise((resolve, reject) => {
    finish = () => {
      if (action === "failure") reject(new Error("compile failed"));
      else resolve(internals.labelMesh);
    };
  }));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const before = renders.count;
  scene.setMode("flat");
  drainFrames();
  scene.setMode("can");
  drainFrames();
  expect(renders.count).toBe(before);
  if (action === "dispose") scene.dispose();
  if (action === "resume") expect(scene.pause()).toBe(true);
  finish();
  await Promise.resolve();
  drainFrames();
  if (action === "resume") {
    expect(renders.count).toBe(before);
    scene.applyTextures(internals.textures);
    drainFrames();
  }
  expect(renders.count > before).toBe(action !== "dispose");
  expect(internals.renderer.compileAsync).toHaveBeenCalledTimes(1);
  if (action !== "dispose") scene.dispose();
  warn.mockRestore();
});

it.each(["flat", "can", "pack"] as const)("prepares only %s materials and uploads artwork and lighting before the first draw", async mode => {
  const scene = new CanScene(document.createElement("div"), mode);
  const internals = scene as unknown as Internals;
  const { renderer } = internals;
  vi.spyOn(renderer.extensions, "has").mockReturnValue(true);
  scene.applyTextures(plates());
  drainFrames();
  expect(renders.count).toBe(0);
  await vi.waitFor(() => expect(renderer.compileAsync).toHaveBeenCalledTimes(1));
  const [subject] = vi.mocked(renderer.compileAsync).mock.calls[0];
  const materials: THREE.Material[] = [];
  subject.traverse(o => { if (o instanceof THREE.Mesh) materials.push(o.material); });
  expect(materials).toContain(internals.labelMaterial);
  // The stock isn't visible on an opening front-on sheet.
  expect(materials).not.toContain(internals.flat.back.material);
  expect(materials.filter(m => m instanceof THREE.MeshPhysicalMaterial)).toHaveLength(mode === "flat" ? 0 : 1);
  expect(renderer.initTexture).toHaveBeenCalledWith(internals.labelMaterial.map);
  // When the environment arrives after compilation, Three uploads it on draw.
  expect(internals.scene.environment).not.toBeNull();
  drainFrames();
  expect(renders.count).toBeGreaterThan(0);
  scene.dispose();
});

it.each([1 + 1e-12, 1.5])("chooses opening artwork density at %sx zoom", zoom => {
  const host = document.createElement("div");
  Object.defineProperties(host, { clientWidth: { value: 640 }, clientHeight: { value: 480 } });
  const scene = new CanScene(host, "flat");
  scene.setZoom(zoom);
  const width = scene.beginArtwork(canvas(), false);
  if (zoom === 1.5) expect(width).toBe(0);
  else {
    expect(width).toBeGreaterThanOrEqual(1280);
    expect(width).toBeLessThan(1400);
  }
  scene.dispose();
});

it("links smooth aluminum before geometry arrives and never draws the empty buffer", async () => {
  const scene = new CanScene(document.createElement("div"), "can");
  const { renderer } = scene as unknown as Internals;
  vi.spyOn(renderer.extensions, "has").mockReturnValue(true);
  const tex = plates();
  scene.beginArtwork(tex.art, true);
  const [subject] = vi.mocked(renderer.compileAsync).mock.calls[0];
  const body = subject.children.find(o => o instanceof THREE.Mesh && o.material instanceof THREE.MeshPhysicalMaterial) as THREE.Mesh;
  expect(body.geometry.getAttribute("normal").itemSize).toBe(3);
  scene.applyTextures(tex);
  drainFrames();
  expect(renders.count).toBe(0);
  await vi.waitFor(() => expect(body.geometry.getAttribute("normal").count).toBeGreaterThan(0));
  drainFrames();
  expect(renders.count).toBeGreaterThan(0);
  scene.dispose();
});

it("starts compiling before pixels exist but never uploads or shows an unpainted label", async () => {
  const scene = new CanScene(document.createElement("div"), "flat");
  const { renderer } = scene as unknown as Internals;
  vi.spyOn(renderer.extensions, "has").mockReturnValue(true);
  const tex = plates();
  scene.beginArtwork(tex.art, true);
  expect(renderer.compileAsync).toHaveBeenCalledTimes(1);
  expect(renderer.initTexture).not.toHaveBeenCalled();
  await vi.waitFor(() => expect((scene as unknown as Internals).scene.environment).not.toBeNull());
  drainFrames();
  expect(renders.count).toBe(0);
  expect(scene.pause()).toBe(false);
  scene.applyTextures(tex);
  drainFrames();
  expect(renders.count).toBeGreaterThan(0);
  expect(renderer.compileAsync).toHaveBeenCalledTimes(1);
  scene.dispose();
});

it("draws blank stock on the far side of a bend and after orbiting behind a flat sheet", async () => {
  const { scene, internals } = await loadedScene("flat");
  const { back } = internals.flat;
  scene.setCurve(0.15);
  drainFrames();
  expect(back.visible).toBe(false);
  scene.setCurve(1);
  drainFrames();
  expect(back.visible).toBe(true);
  scene.setCurve(0);
  const { camera } = scene as unknown as { camera: THREE.PerspectiveCamera };
  camera.position.z *= -1;
  drainFrames();
  expect(back.visible).toBe(true);
  scene.dispose();
});

it("swaps the maps on the live material, so a rebuild relinks no shaders", async () => {
  const { scene, internals } = await loadedScene();
  const material = internals.labelMaterial;
  const backing = internals.flat.back.material;
  const { version } = material;
  const disposed = vi.fn();
  material.addEventListener("dispose", disposed);
  backing.addEventListener("dispose", disposed);

  const next = plates();
  scene.applyTextures(next);

  expect(internals.labelMaterial).toBe(material);
  expect(internals.flat.back.material).toBe(backing);
  expect(disposed).not.toHaveBeenCalled();
  // needsUpdate bumps this, and that is what sends three back to the programs.
  expect(material.version).toBe(version);
  expect(material.map!.image).toBe(next.art);
  scene.dispose();
});

it("updates same-size art in place and releases storage when the plate grows", async () => {
  const { scene, internals } = await loadedScene();
  const { labelMesh, flat } = internals;
  const geometry = labelMesh.geometry;
  const oldMap = internals.labelMaterial.map!;
  const freed = vi.fn();
  oldMap.addEventListener("dispose", freed);

  scene.applyTextures(plates());

  expect(internals.labelMesh).toBe(labelMesh);
  expect(internals.labelMesh.geometry).toBe(geometry);
  expect(internals.flat).toBe(flat);
  expect(internals.labelMaterial.map).toBe(oldMap);
  expect(freed).not.toHaveBeenCalled();
  const larger = plates();
  larger.art.width *= 2;
  scene.applyTextures(larger);
  expect(internals.labelMaterial.map!.image).toBe(larger.art);
  expect(internals.labelMaterial.map).not.toBe(oldMap);
  expect(freed).toHaveBeenCalledTimes(1);
  scene.dispose();
  expect(freed).toHaveBeenCalledTimes(1);
});

it("paints a rebuild, in every view", async () => {
  for (const mode of ["can", "pack", "flat"] as const) {
    const { scene, internals } = await loadedScene(mode);
    renders.count = 0;
    const next = plates();
    scene.applyTextures(next);
    drainFrames();
    expect(renders.count, mode).toBeGreaterThan(0);
    // The 4-pack's clones share the material, so they carry the new art too.
    const labels: THREE.Mesh[] = [];
    internals.packGroup?.traverse((o) => {
      if ((o as THREE.Mesh).material === internals.labelMaterial) labels.push(o as THREE.Mesh);
    });
    expect(labels).toHaveLength(mode === "pack" ? 4 : 0);
    expect(internals.labelMaterial.map!.image).toBe(next.art);
    scene.dispose();
  }
});

it("derives roughness in the shader, with no pixel readback on a rebuild", async () => {
  const { scene, internals } = await loadedScene();
  readbacks.count = 0;
  scene.applyTextures(plates());
  scene.setLabelOptions({ edgeSoftnessRatio: 0.004 });
  expect(readbacks.count).toBe(0);
  expect(internals.labelMaterial.roughnessMap).toBeNull();
  scene.dispose();
});

it("patches three's own standard shader with the two roughness endpoints", async () => {
  const { scene, internals } = await loadedScene();
  const shader = { uniforms: {}, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  internals.labelMaterial.onBeforeCompile(shader as never, null as never);
  // Guards a three upgrade: a renamed chunk would leave the shader unpatched.
  expect(shader.fragmentShader).not.toContain("<roughnessmap_fragment>");
  // 204/255 where the mask is black (white ink), 84/255 where it's white (foil).
  expect(shader.fragmentShader).toContain("mix(0.800000, 0.329412, texelMetalness.b)");
  scene.dispose();
});

const foilText = {
  kind: "text", id: "name", layer: "metallic", text: "Can", fill: "#ffffff", x: 1, y: 2, w: 4,
  face: "regular", tracking: 0, size: 10, stroke: null, rotated: false,
} as const;

it("reuses a GPU mask for color-only edits but recomputes it for changed glyphs", async () => {
  const { scene, internals } = await loadedScene();
  const first = buildLabelTextures([foilText], {}, "serif", null);
  scene.applyTextures(first);
  const { metalnessMap, map } = internals.labelMaterial;
  const before = renders.maskPasses;
  const recolored = buildLabelTextures([{ ...foilText, fill: "#123456" }], {}, "serif", first);
  scene.applyTextures(recolored);
  expect(renders.maskPasses).toBe(before);
  expect(internals.labelMaterial.map).toBe(map);
  expect(map!.image).toBe(recolored.art);
  expect(internals.labelMaterial.metalnessMap).toBe(metalnessMap);
  const moved = buildLabelTextures([{ ...foilText, x: 30 }], {}, "serif", recolored);
  scene.applyTextures(moved);
  expect(renders.maskPasses).toBeGreaterThan(before);
  scene.dispose();
});

it("drops the foil target for a flood, skips softness work and restores foil on the next knockout", async () => {
  const { scene, internals } = await loadedScene();
  const label = internals.labelMaterial;
  const version = label.version;
  const before = renders.maskPasses;
  scene.applyTextures(buildLabelTextures([], {}, "serif", null));
  expect(label.metalnessMap).toBeNull();
  expect(label.bumpMap).toBeNull();
  expect(label.metalness).toBe(0);
  expect(label.roughness).toBe(0.8);
  expect(label.version).toBeGreaterThan(version);
  scene.setLabelOptions({ edgeSoftnessRatio: 0.004 });
  expect(renders.maskPasses).toBe(before);
  scene.applyTextures(plates());
  expect(label.metalness).toBe(1);
  expect(label.metalnessMap).not.toBeNull();
  expect(renders.maskPasses).toBeGreaterThan(before);
  scene.dispose();
});

it("switches the live foil lighting and relief between Rendered and Can without relinking", async () => {
  const { scene, internals } = await loadedScene("flat");
  const material = internals.labelMaterial;
  const shader = { uniforms: {} as Record<string, THREE.Uniform<boolean>>, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  material.onBeforeCompile(shader as never, null as never);
  const version = material.version;
  expect(shader.uniforms.flatFoil.value).toBe(true);
  expect(material.bumpScale).toBe(0);
  scene.setMode("can");
  expect(shader.uniforms.flatFoil.value).toBe(false);
  expect(material.bumpScale).toBeGreaterThan(0);
  const passes = renders.maskPasses;
  scene.setMode("pack");
  expect(renders.maskPasses).toBe(passes);
  scene.setMode("flat");
  expect(shader.uniforms.flatFoil.value).toBe(true);
  expect(material.bumpScale).toBe(0);
  expect(material.version).toBe(version);
  scene.dispose();
});

it("feeds metalness and bump from one texture", async () => {
  const { scene, internals } = await loadedScene();
  expect(internals.labelMaterial.bumpMap).toBe(internals.labelMaterial.metalnessMap);
  scene.setLabelOptions({ edgeSoftnessRatio: 0.004 });
  expect(internals.labelMaterial.bumpMap).toBe(internals.labelMaterial.metalnessMap);
  scene.dispose();
});

it("changes both die-cut radii without a texture upload or program change", async () => {
  const { scene, internals } = await loadedScene("flat");
  const faces = [internals.labelMaterial, internals.flat.back.material];
  const versions = faces.map(m => m.version);
  const radii = faces.map(material => {
    expect(material.alphaMap).toBeNull();
    const shader = { uniforms: {} as Record<string, THREE.Uniform<THREE.Vector3>>,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    material.onBeforeCompile(shader as never, null as never);
    expect(shader.fragmentShader).not.toContain("<alphamap_fragment>");
    return shader.uniforms.dieCut.value;
  });
  const before = renders.maskPasses;
  for (const pct of [0, 5, 1.25]) {
    scene.setLabelOptions({ cornerRadiusPct: pct });
    drainFrames();
    for (const trim of radii) expect(trim.z).toBeCloseTo(Math.min(trim.x, trim.y) * pct / 100);
  }
  expect(faces.map(m => m.version)).toEqual(versions);
  expect(renders.maskPasses).toBe(before);
  scene.dispose();
});

it("rebuilds the target after context restoration and edge softness changes", async () => {
  const { scene, internals } = await loadedScene();
  const canvas = internals.renderer.domElement;
  const before = renders.maskPasses;
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  expect(renders.maskPasses).toBeGreaterThan(before);
  const restored = renders.maskPasses;
  scene.setLabelOptions({ edgeSoftnessRatio: 0.004 });
  drainFrames();
  expect(renders.maskPasses).toBeGreaterThan(restored);
  const after = renders.maskPasses;
  scene.dispose();
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  expect(renders.maskPasses).toBe(after);
});
