import * as THREE from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { loadStudioEnvironment } from "../src/three/studioEnvironment.js";
import { FoilMask } from "../src/three/foilMask.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function readFace(renderer, target, face, lod) {
  const edge = target.width >> lod;
  renderer.setRenderTarget(target, face, lod);
  const gl = renderer.getContext();
  const pixels = new Float32Array(edge * edge * 4);
  gl.readPixels(0, 0, edge, edge, gl.RGBA, gl.FLOAT, pixels);
  assert(gl.getError() === gl.NO_ERROR, `Could not read PMREM face ${face}, mip ${lod}`);
  return pixels;
}

function encode(renderer, target) {
  const size = target.width;
  const levels = target.texture.mipmaps.length;
  let length = 16;
  for (let lod = 0; lod < levels; lod++) length += 6 * (size >> lod) ** 2 * 8;
  const bytes = new Uint8Array(length);
  bytes.set(new TextEncoder().encode("CPMREM2\0"));
  const header = new DataView(bytes.buffer);
  header.setUint32(8, size, true);
  header.setUint32(12, levels, true);
  const halves = new Uint16Array(bytes.buffer, 16);
  let offset = 0;
  for (let lod = 0; lod < levels; lod++) {
    for (let face = 0; face < 6; face++) {
      const pixels = readFace(renderer, target, face, lod);
      for (let i = 0; i < pixels.length; i++) {
        assert(Number.isFinite(pixels[i]), "Non-finite PMREM pixel");
        halves[offset++] = THREE.DataUtils.toHalfFloat(pixels[i]);
      }
    }
  }
  // Adjacent half-float bits are close; modular channel deltas gzip much smaller.
  for (let i = halves.length - 1; i >= 4; i--) halves[i] -= halves[i - 4];
  renderer.setRenderTarget(null);
  return bytes;
}

function verifyPixels(renderer, original, loaded) {
  renderer.initTexture(loaded);
  const gl = renderer.getContext();
  const framebuffer = gl.createFramebuffer();
  const texture = renderer.properties.get(loaded).__webglTexture;
  let compared = 0;
  try {
    for (let lod = 0; lod < original.texture.mipmaps.length; lod++) {
      const edge = original.width >> lod;
      for (let face = 0; face < 6; face++) {
        const expected = readFace(renderer, original, face, lod);
        renderer.setRenderTarget(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, texture, lod);
        assert(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, "Incomplete reloaded PMREM face");
        const actual = new Float32Array(expected.length);
        gl.readPixels(0, 0, edge, edge, gl.RGBA, gl.FLOAT, actual);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        assert(gl.getError() === gl.NO_ERROR, "Could not read uploaded PMREM");
        for (let i = 0; i < actual.length; i++) assert(actual[i] === expected[i], `PMREM mismatch at face ${face}, mip ${lod}, component ${i}`);
        compared += actual.length;
      }
    }
  } finally {
    gl.deleteFramebuffer(framebuffer);
    renderer.setRenderTarget(null);
    renderer.resetState();
  }
  return compared;
}

function verifyLighting(renderer, original, loaded) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 10);
  camera.position.z = 3;
  const material = new THREE.MeshStandardMaterial({ metalness: 1 });
  const geometry = new THREE.SphereGeometry(0.8, 48, 32);
  scene.add(new THREE.Mesh(geometry, material));
  const target = new THREE.WebGLRenderTarget(96, 96);
  let compared = 0;
  try {
    for (const rotation of [0, 0.7, 1.8]) {
      scene.environmentRotation.y = rotation;
      for (const roughness of [0, 0.16, 0.5, 1]) {
        material.roughness = roughness;
        scene.environment = original;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const expected = new Uint8Array(96 * 96 * 4);
        renderer.readRenderTargetPixels(target, 0, 0, 96, 96, expected);
        // Consumers clone per scene. Verify copied flags and mip ownership too.
        const clone = loaded.clone();
        scene.environment = clone;
        renderer.render(scene, camera);
        const actual = new Uint8Array(expected.length);
        renderer.readRenderTargetPixels(target, 0, 0, 96, 96, actual);
        clone.dispose();
        for (let i = 0; i < actual.length; i++) assert(actual[i] === expected[i], `Lighting mismatch at rotation ${rotation}, roughness ${roughness}, component ${i}`);
        compared += actual.length;
      }
    }
  } finally {
    geometry.dispose();
    material.dispose();
    target.dispose();
    renderer.setRenderTarget(null);
  }
  return compared;
}

// The preview shader must agree with the old byte classifier on both strict
// thresholds. Read back in this offline verifier only, never in the editor.
function verifyFoil(renderer) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d");
  const pixels = ctx.createImageData(256, 256);
  for (let i = 0; i < 65536; i++) {
    pixels.data.set([i & 255, i >> 8, i & 255, 255], i * 4);
  }
  ctx.putImageData(pixels, 0, 0);
  const foil = new FoilMask(renderer);
  const gl = renderer.getContext();
  const prior = renderer.getRenderTarget();
  try {
    const texture = foil.update(canvas, 0);
    assert(renderer.getRenderTarget() === prior, "Mask pass changed the active target");
    renderer.setRenderTarget(texture.renderTarget);
    const bytes = new Uint8Array(pixels.data.length);
    gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    for (let i = 0; i < 65536; i++) {
      const a = i & 255, b = 255 - (i >> 8); // canvas rows are flipped on upload
      const value = Math.max(a, b);
      const expected = value > 180 && Math.abs(a - b) / value < 0.15 ? 255 : 0;
      assert(bytes[i * 4] === expected && bytes[i * 4 + 2] === expected, `Foil mismatch at ${a},${b}`);
    }
    return bytes.length / 4;
  } finally {
    renderer.setRenderTarget(prior);
    foil.dispose();
  }
}

async function run() {
  const renderer = new THREE.WebGLRenderer();
  document.body.append(renderer.domElement);
  const generator = new THREE.PMREMGenerator(renderer);
  const hdr = await new HDRLoader().loadAsync("/scripts/inputs/studio.hdr");
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  const target = generator.fromEquirectangular(hdr);
  const size = target.width;
  const levels = target.texture.mipmaps.length;
  assert(target.texture.type === THREE.HalfFloatType && target.texture.isPMREMTexture, "Expected a half-float cube PMREM");
  try {
    if (new URL(location.href).searchParams.get("mode") === "bake") {
      const response = await fetch("/bake", { method: "POST", body: encode(renderer, target) });
      assert(response.ok, await response.text());
    }
    const loaded = await loadStudioEnvironment();
    try {
      const components = verifyPixels(renderer, target, loaded);
      const lightingBytes = verifyLighting(renderer, target.texture, loaded);
      const foilPixels = verifyFoil(renderer);
      assert(renderer.getContext().getError() === renderer.getContext().NO_ERROR, "WebGL error after verification");
      return { ok: true, three: THREE.REVISION, size, levels, components, lightingBytes, foilPixels, userAgent: navigator.userAgent };
    } finally {
      loaded.dispose();
    }
  } finally {
    target.dispose();
    hdr.dispose();
    generator.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

run().then(
  (result) => window.webkit.messageHandlers.result.postMessage(result),
  (error) => window.webkit.messageHandlers.result.postMessage({ ok: false, error: String(error), stack: error.stack }),
);
