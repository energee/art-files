// canScene.ts — vanilla three.js scene for the 3D label preview: a single
// can, a 2x2 4-pack, or the flat label (the Rendered view), with a per-pixel
// metallic-foil effect driven by the white-ink mask. Ported (heavily trimmed)
// from the captiva reference implementation's canScene.js — its
// timeline/export/settings machinery is deliberately absent; only what the
// three modes need survives. Rendering is on-demand: frames are drawn on controls
// change, texture change, or resize, never in a free-running loop.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import can from "./assets/can.json";
import studio from "./assets/studio.pmrem.json";
import { loadCanGeometry } from "./canModel";
import { loadStudioEnvironment } from "./studioEnvironment";
import type { LabelTextures } from "./labelTextures";
import { FoilMask } from "./foilMask";
import { SceneProjection, type ProjectionFace } from "./projection";
import { DEFAULT_RENDER } from "@/settings";
import {
  ART, fitSheetWidth, LABEL_HEIGHT_RATIO, LABEL_WRAP_RATIO, PAGE, PREVIEW_OVERSAMPLE, TRIM_UV,
} from "@/layout";

// Supersample fine type on 1x screens, but cap the cost on very dense ones.
const displayRatio = () => Math.min(Math.max(window.devicePixelRatio, 2), 3);

/** What the scene shows: one can, the 2x2 four-pack, or the flat label. */
export type CanSceneMode = "can" | "pack" | "flat";

// ——— Tuning values, verbatim from captiva (sceneConstants.js + canScene.js) ———
/** Camera azimuth that faces the label front (recomputed per wrap angle). */
const DEFAULT_FRONT_AZIMUTH = 0.867;
const LABEL_BASE_ROTATION = Math.PI * 1.475;
/** Small angular trim to visually center the label seam. */
const LABEL_SEAM_OFFSET = 7 * (Math.PI / 180);
const DEFAULT_ZOOM = 0.275;
/** Reused by cameraBasis and applyDolly so the per-frame pan and dolly paths
 *  allocate nothing. Each is consumed before the method filling it returns. */
const SCRATCH_RIGHT = new THREE.Vector3();
const SCRATCH_UP = new THREE.Vector3();
const SCRATCH_DIR = new THREE.Vector3();
const LABEL_OFFSET_RATIO = -0.020;
/** Center-to-center 4-pack spacing as a multiple of can radius: 2x = touching,
 *  the extra 0.02 leaves a hairline gap so adjacent walls don't z-fight. */
const FOUR_PACK_SPACING = 2.02;
/** Zoom multiplier framing the ~2x-wider 2x2 block. */
const FOUR_PACK_ZOOM = 2.1;
/** 4-pack polar tilt: elevated enough to see over the front row. */
const FOUR_PACK_TILT = Math.PI * 0.34;
/** The Settings knobs' starting values, until CanView pushes the saved ones
 *  in. Read from DEFAULT_RENDER rather than restated here, so the scene, the
 *  inspector and the saved settings cannot ship three different "defaults"; the
 *  /100 is the percent-to-ratio conversion this class works in.
 *
 *  The blur (edgeSoftnessRatio) is a fraction of mask width — it softens the
 *  0->1 metalness step so foil edges don't draw a hard specular outline the
 *  physical print doesn't have. */
const DEFAULTS = {
  cornerRadiusPct: DEFAULT_RENDER.cornerRadius,
  edgeSoftnessRatio: DEFAULT_RENDER.edgeSoftness / 100,
};
/** Per-pixel roughness endpoints: matte white-ink areas vs bare foil, as the
 *  8-bit levels nearest 0.8 and 0.33. */
const MATTE_ROUGHNESS = 204 / 255;
const METALLIC_ROUGHNESS = 84 / 255;
/** Bump height of the foil layer (soft mask as bumpMap). */
const LAYER_DEPTH = 0.02;
// The stage has no scene.background of its own: the renderer clears
// transparent (alpha: true below) and CanView's container paints the flat
// backdrop with the app's own --background token. One definition of the colour
// instead of a copy of the dark hex here, and light/dark/system all follow for
// free — index.css resolves the token with light-dark(), so an OS theme change
// repaints live with no listener and nothing to tell three.js about.
// The HDRI stays lighting-only either way.

/** Ambient fill over the HDRI's image-based light, per view. Low on the cans:
 *  a cylinder always turns a band square into the key, and more fill would
 *  only flatten it. The flat label is a single plane that catches the key only
 *  at a grazing angle, so without more fill it reads grey. */
const AMBIENT = { can: 0.4, flat: 1.5 };

/** Relative gap kept from OrbitControls' distance limits at rest: thousands of
 *  rounding errors wide, and far under anything visible. See holdInsideLimits. */
const LIMIT_GAP = 1e-12;

/** Remember a load's result for later callers. A failure is forgotten, so the
 *  next caller tries again. */
function cached<T>(load: () => Promise<T>): () => Promise<T> {
  let asset: Promise<T> | null = null;
  return () => asset ??= load().catch((err) => { asset = null; throw err; });
}

const loadGeometry = cached(loadCanGeometry);

/** The prefiltered studio cube shares its immutable mip data across tabs. */
const loadStudio = cached(loadStudioEnvironment);

/** Rendered uses the baked dimensions, not the can's vertex data. */
export async function preloadCanAssets(mode: CanSceneMode) {
  if (mode === "flat") await loadStudio();
  else await Promise.all([loadStudio(), loadGeometry()]);
}

/** Bend a vertical-axis plane into a convex arc of `radius` (Infinity = flat),
 *  in place. Each column keeps its x as arc length, so the label is curved,
 *  not stretched; the centre column stays at z = 0, so framing (which sizes
 *  the near face) is unchanged; the edges recede away from the camera, the
 *  way a label on a can does. Exported for tests. */
export function bendPlane(geometry: THREE.PlaneGeometry, radius: number): THREE.PlaneGeometry {
  if (!Number.isFinite(radius)) return geometry;
  const p = geometry.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    const a = p.getX(i) / radius;
    p.setXYZ(i, radius * Math.sin(a), p.getY(i), radius * (Math.cos(a) - 1));
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** The classifier writes the same value to RGB. Use the central metalness
 *  sample for roughness and bump height too; only the two displaced samples
 *  need to go back to the mask. Keep Three's normal and lighting model. */
function foilSurface(shader: THREE.WebGLProgramParametersWithUniforms, flat: THREE.Uniform<boolean>) {
  shader.uniforms.flatFoil = flat;
  shader.fragmentShader = "uniform bool flatFoil;\n" + shader.fragmentShader
    .replace("#include <roughnessmap_fragment>", "")
    .replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>
      float roughnessFactor = mix(${MATTE_ROUGHNESS.toFixed(6)}, ${METALLIC_ROUGHNESS.toFixed(6)}, texelMetalness.b);`)
    .replace("#include <normal_fragment_maps>", `
      float height = bumpScale * texelMetalness.r;
      vec2 slopes = bumpScale * vec2(
        texture2D(bumpMap, vBumpMapUv + dFdx(vBumpMapUv)).r,
        texture2D(bumpMap, vBumpMapUv + dFdy(vBumpMapUv)).r
      ) - height;
      normal = perturbNormalArb(-vViewPosition, normal, slopes, faceDirection);`)
    // Shape the studio reflection before Three applies the foil's colour.
    .replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>
    #if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
      if (metalnessFactor > 0.0) {
        vec3 ray = reflect(-geometryViewDir, geometryNormal);
        vec3 studio = envMapRotation * transformDirectionByInverseViewMatrix(ray, viewMatrix);
        float shine;
        if (flatFoil) {
          float across = dot(studio.xy, vec2(0.8, 0.6));
          float key = 1.0 - smoothstep(0.0, 0.065, abs(across - 0.012));
          float sides = 1.0 - smoothstep(0.0, 0.095, abs(abs(across) - 0.24));
          shine = (5.0 * key + 3.0 * sides) * max(studio.z, 0.0);
        } else {
          float across = abs(studio.z + 0.18 * studio.y);
          shine = 3.2 * (1.0 - smoothstep(0.0, 0.36, across)) * max(-studio.x, 0.0);
        }
        radiance += vec3(shine * metalnessFactor);
      }
    #endif`);
}

/** Signed distance to the trim in label points. The geometry UV spans the
 *  trim, unlike the artwork UV which also accounts for the page bleed.
 *  fwidth converts the antialias band to a screen pixel even on a bent label. */
function applyDieCut(material: THREE.MeshStandardMaterial, trim: THREE.Uniform<THREE.Vector3>, flat: THREE.Uniform<boolean>) {
  material.defines = { ...material.defines, USE_UV: "" };
  material.onBeforeCompile = shader => {
    if (material.metalnessMap) foilSurface(shader, flat);
    shader.uniforms.dieCut = trim;
    shader.fragmentShader = "uniform vec3 dieCut;\n" + shader.fragmentShader.replace(
      "#include <alphamap_fragment>",
      `vec2 insetPt = min(vUv, 1.0 - vUv) * dieCut.xy;
       vec2 corner = dieCut.z - insetPt;
       float edge = length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - dieCut.z;
       diffuseColor.a *= clamp(0.5 - edge / max(fwidth(edge), 0.00001), 0.0, 1.0);`,
    );
  };
}

function radiusPt(pct: number) {
  return Math.min(ART.w, ART.h) * THREE.MathUtils.clamp(pct / 100, 0, 0.5);
}

type FlatMesh = THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;

/**
 * The 3D view of the label — one can, the 2x2 four-pack, or the flat label. Owns a
 * WebGLRenderer inside `container`;
 * call resize() when the container changes size, applyTextures() when the
 * label art changes, setMode() to switch views, dispose() on unmount.
 */
export class CanScene {
  private container: HTMLElement;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controls: OrbitControls;
  private maxAnisotropy: number;

  // Three's compileAsync walks even invisible descendants. Separate the two
  // subjects so preparing a sheet never compiles the can's clearcoat shader.
  private readonly single = new THREE.Group();
  private readonly sheet = new THREE.Group();
  private loadingStudio = true;
  private canModel: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial> | null = null;
  private labelMesh: THREE.Mesh | null = null;
  private labelMaterial: THREE.MeshStandardMaterial | null = null;
  private readonly trim = new THREE.Uniform(new THREE.Vector3(ART.w, ART.h, radiusPt(DEFAULTS.cornerRadiusPct)));
  private edgeSoftnessRatio = DEFAULTS.edgeSoftnessRatio;
  private shadowMesh: THREE.Mesh | null = null;
  /** The sheet shares its geometry between printed front and matte backing.
   *  Only the front shares the wrapped label's material. */
  private flat: { front: FlatMesh; back: FlatMesh } | null = null;
  /** The Rendered view's bend, 0 (flat) to 1 (the can's own curvature). */
  private curve = 0;
  private ambient = new THREE.AmbientLight(0xffffff);
  private fill = new THREE.DirectionalLight(0xf0f4ff);
  private flatFoil = new THREE.Uniform(false);
  /** Key, fill and rim, turned together by setLight. */
  private rig = new THREE.Group();
  private packGroup: THREE.Group | null = null;

  private loadingCan = false;
  /** Azimuth that faces the label front; recomputed per wrap angle. */
  private frontAzimuth = DEFAULT_FRONT_AZIMUTH;
  /** The azimuth the camera was last framed at. The 4-pack lays itself out in
   *  this frame rather than the live frontAzimuth: a width scrub rebuilds the
   *  pack without re-framing, so the fresh angle spun the whole block around a
   *  stationary camera. Only frameCamera moves this. */
  private framedAzimuth = DEFAULT_FRONT_AZIMUTH;

  private mode: CanSceneMode;
  /** Camera distance the current mode frames at — the denominator getZoom
   *  reports against, kept current by setCameraSpherical. */
  private homeRadius = DEFAULT_ZOOM;
  /** How far the label's visible face sits in front of the orbit target — a
   *  can radius for the wrapped label, zero for the flat plane.
   *  Every conversion between camera distance and on-screen label size goes
   *  through it (getZoom, applyDolly, frameSize), because the face is what has
   *  to match the 2D sheet and the target is a radius behind it. Kept current
   *  by setHomeRadius, alongside the distance it belongs to. */
  private surfaceOffset = 0;
  /** Magnification the operator is at, as a multiple of homeRadius. Persisted
   *  rather than derived on the fly because framing redefines homeRadius and
   *  the zoom has to be re-applied against the new one. */
  private zoom = 1;
  /** Pan, as a fraction of the visible frame — persisted for the same reason
   *  as zoom: framing zeroes the target and this has to go back on top. */
  private pan = { x: 0, y: 0 };
  /** True while this class is moving the camera itself — see emitZoom. */
  private syncing = false;
  /** Notified whenever the camera moves, so a host can show the zoom and hand
   *  the view to the 2D pane. Set by CanView; a plain field rather than an
   *  event because there is exactly one listener and it outlives every render.
   *  Pan rides along rather than being read back through getPan(): this fires
   *  once per damped frame, and the listener asking for it again would both
   *  re-measure the camera and read it mid-apply during our own moves — the
   *  thing the syncing guard in emitZoom exists to prevent. */
  onZoomChange?: (zoom: number, pan: { x: number; y: number }) => void;
  private textures: LabelTextures | null = null;
  private foil: FoilMask | null = null;
  private contextLost = false;
  private maskPending = false;
  private compileGeneration = 0;
  private loseContext = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    this.maskPending = true;
    // A compileAsync poll belongs to its old GL programs. It may never finish
    // after a GPU reset, and must not gate or complete the restored renderer.
    this.compileGeneration++;
    this.programs = "cold";
    if (this.raf != null) cancelAnimationFrame(this.raf);
    this.raf = null;
    // Three replaces its GL caches on restore. Detach their disposal listeners
    // now, or they will delete the old handles against the new context.
    this.releaseGpuResources();
  };
  private restoreMask = () => {
    this.contextLost = false;
    // Three restores canvas-backed textures, but render targets lose their
    // pixels. A parked scene waits until entry before doing any GPU work.
    this.requestRender();
  };
  private disposed = false;
  private paused = false;
  private width: number;
  private height: number;
  private pixelRatio = displayRatio();

  /** Updated from drawn world matrices, independently of artwork callbacks. */
  readonly projection: SceneProjection;
  onProjection?: () => void;

  /** The view can defer high-resolution artwork until a textured frame exists. */
  onDraw?: (zoom: number) => void;
  private programs: "cold" | "compiling" | "ready" = "cold";
  private raf: number | null = null;
  private controlsSettling = false;
  private settleControls = () => {
    this.controlsSettling = true;
    this.requestRender();
  };

  constructor(container: HTMLElement, mode: CanSceneMode = "can") {
    this.container = container;
    this.mode = mode;

    const w = this.width = container.clientWidth || 1;
    const h = this.height = container.clientHeight || 1;
    this.camera = new THREE.PerspectiveCamera(35, w / h, 0.001, 100);
    this.projection = new SceneProjection(this.camera);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    // Ratio before size: setPixelRatio re-applies the previous size.
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.55;
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.addEventListener("webglcontextlost", this.loseContext);
    this.renderer.domElement.addEventListener("webglcontextrestored", this.restoreMask);
    this.maxAnisotropy = this.renderer.capabilities.getMaxAnisotropy();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.listenToKeyEvents(container);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.2;
    // The distance limits are not set here: every framing derives them from
    // the distance it frames at (see setCameraSpherical), and the constructor
    // ends with one — anything put here would be overwritten before first
    // paint, leaving two zoom-range regimes in the file and only one live.
    // 'change' uses a coarse movement threshold, not an empty damping tail.
    // Start/end and keys also wake the controls so even sub-threshold gestures
    // get painted and settled.
    this.controls.addEventListener("start", this.settleControls);
    this.controls.addEventListener("end", this.settleControls);
    container.addEventListener("keydown", this.settleControls);
    this.controls.addEventListener("change", () => {
      this.settleControls();
      this.emitZoom();
    });

    this.setupLights();
    this.scene.add(this.sheet, this.single);
    void this.loadEnvironment();
    if (mode !== "flat") void this.loadCan();

    this.camera.position.set(0, 0, DEFAULT_ZOOM);
    this.setCameraSpherical(DEFAULT_ZOOM, Math.PI / 2, this.frontAzimuth, can.radius);
    this.requestRender();
  }

  // Ambient + warm key + cool fill + white rim, captiva's positions/tints.
  private setupLights() {
    this.updateFill();
    this.scene.add(this.ambient);
    const key = new THREE.DirectionalLight(0xfff8f0, 3.5);
    key.position.set(1.9, 1.8, 1.5);
    const rim = new THREE.DirectionalLight(0xffffff, 2.0);
    rim.position.set(0.4, 1.0, -1.7);
    this.rig.add(key, this.fill, rim);
    this.scene.add(this.rig);
  }

  private updateFill() {
    this.flatFoil.value = this.mode === "flat";
    // The can's rear fill misses the sheet. Aim it up from just below
    // the viewer so the foil catches a reflection even when flat.
    if (this.mode === "flat") {
      this.ambient.intensity = AMBIENT.flat;
      this.fill.position.set(-0.12, -0.38, 1);
      this.fill.intensity = 2;
    } else {
      this.ambient.intensity = AMBIENT.can;
      this.fill.position.set(-1.6, 0.8, -1.2);
      this.fill.intensity = 0.8;
    }
  }

  /** Turn the light rig and the HDRI's reflections about the can's axis,
   *  in degrees; 0 is the original rig. */
  setLight(deg: number) {
    const rad = THREE.MathUtils.degToRad(deg);
    this.rig.rotation.y = rad;
    this.scene.environmentRotation.y = rad;
    this.requestRender();
  }

  /** Reflections only. Each renderer owns its upload and disposes its clone. */
  private async loadEnvironment() {
    try {
      const lighting = await loadStudio();
      if (!this.disposed) {
        this.scene.environment = lighting.clone();
        if (this.programs === "compiling") this.renderer.initTexture(this.scene.environment);
      }
    } catch (error) {
      // Keep direct lighting usable if the studio asset could not be decoded.
      console.warn("Failed to load HDR environment:", error);
    } finally {
      this.loadingStudio = false;
      this.requestRender();
    }
  }

  private async loadCan() {
    if (this.canModel) return;
    this.loadingCan = true;
    const geometry = loadGeometry();

    // Matched to a studio photo of a printed can, where the bare top and
    // bottom read bright silver: a darker colour or a smoother finish mirrors
    // the HDRI's dark regions and turns the shoulder near-black (#570).
    const material = new THREE.MeshPhysicalMaterial({
      color: "#d0d0d0", metalness: 1.0, roughness: 0.4,
      clearcoat: 1.0, clearcoatRoughness: 0.1, side: THREE.DoubleSide,
    });
    // Compile against the baked vertex layout while its bytes load. Omitting
    // the normal attribute would link an extra flat-shaded program instead.
    const layout = new THREE.BufferGeometry();
    const xyz = new THREE.BufferAttribute(new Float32Array(0), 3);
    layout.setAttribute("position", xyz);
    layout.setAttribute("normal", xyz);
    const model = new THREE.Mesh(layout, material);
    model.scale.setScalar(can.scale);
    model.position.fromArray(can.position);
    this.single.add(model);
    this.canModel = model;
    try {
      const loaded = await geometry;
      if (!this.disposed) model.geometry = loaded;
    } catch (error) {
      this.single.remove(model);
      this.canModel = null;
      if (!this.disposed) material.dispose();
      console.warn("Failed to load can model:", error);
    } finally {
      this.loadingCan = false;
    }
    if (!this.disposed) this.applyMode();
  }

  /** No shadow mapping — a radial-gradient plane under the can, per captiva. */
  private createDropShadow() {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const cx = size / 2;
    const paint = (radius: number, stops: [number, string][]) => {
      const g = ctx.createRadialGradient(cx, cx, 0, cx, cx, radius);
      for (const [o, c] of stops) g.addColorStop(o, c);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    };
    paint(size * 0.18, [[0, "rgba(0,0,0,1)"], [0.5, "rgba(0,0,0,0.7)"], [1, "rgba(0,0,0,0)"]]);
    paint(cx, [
      [0, "rgba(0,0,0,0.5)"], [0.25, "rgba(0,0,0,0.3)"], [0.5, "rgba(0,0,0,0.15)"],
      [0.75, "rgba(0,0,0,0.04)"], [1, "rgba(0,0,0,0)"],
    ]);
    const shadowSize = can.radius * 4;
    this.shadowMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(shadowSize, shadowSize),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false,
      }),
    );
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.shadowMesh.position.y = -can.height / 2 - 0.0005;
    this.single.add(this.shadowMesh);
  }

  private configureTexture(t: THREE.Texture) {
    // Crop to the trim. The plates are rendered at full page size because
    // that is what goes to the press, but the can wears the label AFTER the
    // die has cut the bleed off — drawing the whole page here wraps 0.127in
    // of artwork around the can that nobody will ever see in their hand.
    // Safe against flipY because the trim is inset equally on all four sides.
    t.offset.set(TRIM_UV.x, TRIM_UV.y);
    t.repeat.set(TRIM_UV.w, TRIM_UV.h);
    t.anisotropy = this.maxAnisotropy;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
  }

  /** Solid matte needs neither a mask upload nor a classification pass.
   *  Change shader variants only when the presence of a map changes. */
  private replaceMaskMap(material: THREE.MeshStandardMaterial, tex: LabelTextures) {
    // Classification is a draw too: using its programs while compileAsync is
    // pending would synchronously wait on the GPU and undo the startup yield.
    // Keep only the latest textures; requestRender applies them after readiness.
    if (this.contextLost || this.programs === "compiling") {
      this.maskPending = true;
      return;
    }
    const hadMap = !!material.metalnessMap;
    if (tex.mask) {
      const mask = tex.mask.canvas;
      this.foil ??= new FoilMask(this.renderer);
      // Wide transitions and raised edges read as a bright rim under the frontal light.
      const blur = this.edgeSoftnessRatio * mask.width * (this.flatFoil.value ? 0.35 : 1);
      const map = this.foil.update(mask, blur);
      material.bumpScale = this.flatFoil.value ? 0 : LAYER_DEPTH;
      this.configureTexture(map);
      material.metalnessMap = material.bumpMap = map;
      material.metalness = 1;
    } else {
      this.foil?.dispose();
      this.foil = null;
      material.metalnessMap = material.bumpMap = null;
      material.metalness = 0;
    }
    if (hadMap !== !!tex.mask) material.needsUpdate = true;
  }

  /** Both sides share a live radius uniform. Only softness touches the GPU mask. */
  setLabelOptions(opts: { cornerRadiusPct?: number; edgeSoftnessRatio?: number }) {
    const radius = opts.cornerRadiusPct === undefined ? this.trim.value.z : radiusPt(opts.cornerRadiusPct);
    const softness = opts.edgeSoftnessRatio ?? this.edgeSoftnessRatio;
    const blurChanged = softness !== this.edgeSoftnessRatio;
    if (!blurChanged && radius === this.trim.value.z) return;
    this.trim.value.z = radius;
    this.edgeSoftnessRatio = softness;
    if (blurChanged && this.textures?.mask && this.labelMaterial) {
      this.replaceMaskMap(this.labelMaterial, this.textures);
    }
    this.requestRender();
  }

  /** The label's height in world units. One accessor rather than the same
   *  product spelled out per reader, because the wrapped cylinder, the flat
   *  plane and the framing distance all have to agree on it — that agreement
   *  is what keeps 100% meaning the same on-screen label height as the 2D
   *  sheet, and makes switching to Rendered unwrap the label, not resize it. */
  private labelHeight() {
    return can.height * LABEL_HEIGHT_RATIO;
  }

  /** Only retain complete scenes. A failed or interrupted load must get a
   *  fresh attempt on the next entry. Three's filtered HDR stays cached on
   *  this renderer for as long as its environment texture stays alive. */
  pause(): boolean {
    if (!this.textures || !this.scene.environment || this.renderer.getContext().isContextLost()) return false;
    if (this.mode !== "flat" && (!this.canModel || this.loadingCan)) return false;
    this.paused = true;
    this.controls.enabled = false;
    this.renderer.domElement.hidden = true;
    if (this.raf != null) cancelAnimationFrame(this.raf);
    this.raf = null;
    return true;
  }

  private artMap(art: HTMLCanvasElement): THREE.CanvasTexture {
    const map = new THREE.CanvasTexture(art);
    this.configureTexture(map);
    map.colorSpace = THREE.SRGBColorSpace;
    return map;
  }

  /** Called before the plate painter. A program depends on which maps are
   *  present, not their pixels. Never spend a second paint on a live edit. */
  beginArtwork(art: HTMLCanvasElement, foil: boolean): number {
    if (this.labelMaterial) return 0;
    if (foil) this.foil = new FoilMask(this.renderer);
    const mask = this.foil?.texture ?? null;
    // Three compiles transparent DoubleSide materials twice. Only the printed
    // face uses the artwork; the reverse is matte stock or inside the can.
    this.labelMaterial = new THREE.MeshStandardMaterial({
      transparent: true, side: THREE.FrontSide, roughness: MATTE_ROUGHNESS,
      alphaTest: 0.5, map: this.artMap(art),
      metalness: foil ? 1 : 0, metalnessMap: mask, bumpMap: mask,
    });
    applyDieCut(this.labelMaterial, this.trim, this.flatFoil);
    if (this.mode !== "flat") this.createDropShadow();
    this.buildLabelMeshes(this.labelMaterial);

    const { clientWidth, clientHeight } = this.container;
    const width = fitSheetWidth(clientWidth, clientHeight);
    // OrbitControls keeps the camera just inside its distance limits.
    // Match the toolbar's whole-percent readout, not floating-point drift.
    if (!width || Math.round(this.zoom * 100) > 100) return 0;
    return Math.ceil(width * this.renderer.getPixelRatio() / TRIM_UV.w / (this.mode === "pack" ? FOUR_PACK_ZOOM : 1));
  }

  /** Replace storage only on a size change. WebGL2's texStorage2D is
   *  immutable; same-sized edits can go straight through texSubImage2D. */
  applyTextures(tex: LabelTextures) {
    if (this.paused) {
      this.paused = false;
      this.controls.enabled = true;
      this.requestRender();
    }
    if (this.textures === tex) {
      // Leaving an interactive edit cancels its draft timer; the new onDraw
      // must get a frame to schedule refinement even if the pixels match.
      if (tex.detail) this.requestRender();
      return;
    }
    if (!this.labelMaterial) this.beginArtwork(tex.art, !!tex.mask);
    const material = this.labelMaterial!;
    const map = material.map!;
    const prior = map.image as HTMLCanvasElement;
    if (prior !== tex.art) {
      if (prior.width === tex.art.width && prior.height === tex.art.height) {
        map.image = tex.art;
        map.needsUpdate = true;
        this.configureTexture(map);
      } else {
        map.dispose();
        material.map = this.artMap(tex.art);
      }
    }
    // Run the mask first. A synchronous canvas upload ahead of classification
    // can stall WebKit while it waits for the lit artwork program.
    if (tex.mask?.canvas !== this.textures?.mask?.canvas) this.replaceMaskMap(material, tex);
    if (this.programs === "compiling") this.renderer.initTexture(material.map!);
    this.textures = tex;
    this.requestRender();
  }

  /** The label's surfaces share the baked can dimensions: the cylinder and
   *  the Rendered view's plane. Nothing later resizes the cylinder, and setCurve
   *  rebuilds the plane's geometry itself. */
  private buildLabelMeshes(material: THREE.MeshStandardMaterial) {
    const labelRadius = can.radius * 1.005;
    // No clamp: the wrap is the trim's width over the can's circumference,
    // which is 97.9% — short of meeting itself by construction, so there is
    // no seam to protect against and nothing for an operator to overshoot.
    const wrapAngle = LABEL_WRAP_RATIO * Math.PI * 2;

    this.labelMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(
        labelRadius, labelRadius, this.labelHeight(), 64, 1, true, 0, wrapAngle,
      ),
      material,
    );
    this.labelMesh.position.y = can.height * LABEL_OFFSET_RATIO;
    // wrapAngle/2 positions the cylinder's center seam at the back; the
    // camera's front azimuth uses the full wrapAngle to face the label center.
    this.labelMesh.rotation.y = wrapAngle / 2 + LABEL_BASE_ROTATION - LABEL_SEAM_OFFSET;
    this.frontAzimuth = wrapAngle + LABEL_BASE_ROTATION - LABEL_SEAM_OFFSET;
    this.single.add(this.labelMesh);

    const flatGeometry = this.flatGeometry();
    const front = new THREE.Mesh(flatGeometry, material);
    // The two sides never draw the same triangle, so no depth offset is needed.
    const back = new THREE.Mesh(flatGeometry, new THREE.MeshStandardMaterial({
      color: 0xffffff, metalness: 0, roughness: 0.9, side: THREE.BackSide,
      transparent: true, alphaTest: 0.5,
    }));
    applyDieCut(back.material, this.trim, this.flatFoil);
    this.flat = { front, back };
    this.sheet.add(front, back);

    // The opening view. frontAzimuth only becomes real once the cylinder
    // exists, so the constructor's guess needs correcting. Ahead of applyMode,
    // which lays the 4-pack out against whatever azimuth the camera ends up
    // framed at.
    this.frameCamera();
    this.applyMode();
  }

  /** The Rendered view's surface: the label's own height, cut to the TRIM's
   *  aspect (the maps are cropped to the trim, so the page's proportions would
   *  stretch it), bent by the Curve knob. 100% is the can's own radius. */
  private flatGeometry() {
    const h = this.labelHeight();
    return bendPlane(
      new THREE.PlaneGeometry(h * (ART.w / ART.h), h, 64, 1),
      this.curve > 0 ? (can.radius * 1.005) / this.curve : Infinity,
    );
  }

  /** Bend the Rendered view's label, 0 (flat) to 1 (as on the can). Rebuilds
   *  only the plane's geometry; the camera stays where the operator left it. */
  setCurve(curve: number) {
    if (curve === this.curve) return;
    this.curve = curve;
    if (!this.flat) return; // applyTextures builds it with this value
    const { front, back } = this.flat;
    front.geometry.dispose(); // shared with back
    const geometry = this.flatGeometry();
    front.geometry = geometry;
    back.geometry = geometry;
    this.requestRender();
  }

  /** Switch view. The one gesture that is allowed to move the camera: asking
   *  for a different view IS asking to be shown it from the front. */
  setMode(mode: CanSceneMode) {
    const foilChanged = (mode === "flat") !== this.flatFoil.value;
    this.mode = mode;
    if (mode !== "flat") {
      void this.loadCan();
      if (this.labelMaterial && !this.shadowMesh) this.createDropShadow();
    }
    if (foilChanged) {
      this.updateFill();
      if (this.labelMaterial && this.textures?.mask) this.replaceMaskMap(this.labelMaterial, this.textures);
    }
    // Frame first: applyMode may build the 4-pack, which lays out against the
    // azimuth frameCamera settles on. Zoom and pan survive the switch (framing
    // re-applies both); only the orbit angle goes back to front-on.
    this.frameCamera();
    this.applyMode();
  }

  /** Keep at most one pack per scene. Its clones share the live cylinder,
   *  body geometry and material; mode changes only switch visibility.
   *  Framing is frameCamera's job, not this one's. */
  private applyMode() {
    const mode = this.mode;
    this.sheet.visible = mode === "flat";
    this.single.visible = mode === "can" && !!this.labelMesh;
    if (mode === "pack" && !this.packGroup && this.canModel && !this.loadingCan && this.labelMesh) {
      this.buildPackGroup();
    }
    if (this.packGroup) this.packGroup.visible = mode === "pack";
    this.requestRender();
  }

  /** Aim the camera at the current mode's subject. Called when the operator
   *  asks for a different view and once for the first label — never on a
   *  rebuild, so an orbit survives every re-render of the art. */
  private frameCamera() {
    // The whole of framing is our own camera move: the zeroed target and the
    // 1x distance below are scaffolding, not where the operator is, so nothing
    // in here may be read back as their zoom or pan (see emitZoom).
    this.syncing = true;
    this.controls.target.set(0, 0, 0);
    this.framedAzimuth = this.frontAzimuth;
    // Wrapped label: its face is a radius nearer than the axis the camera
    // targets. The flat plane sits on the axis and takes no offset.
    const { radius, offset } = this.homeDistance();
    // The 4-pack is the one view elevated enough to see over its front row;
    // the flat plane faces straight down +z (orbit still available), and a
    // single can faces the label's own azimuth.
    const phi = this.mode === "pack" ? FOUR_PACK_TILT : Math.PI / 2;
    const azimuth = this.mode === "flat" ? 0 : this.frontAzimuth;
    this.setCameraSpherical(radius, phi, azimuth, offset);
    // Framing sets the 1x distance; the operator's zoom is then re-applied on
    // top of it, so switching views keeps the magnification and only the angle
    // goes back to front-on. It also survives the late first framing that
    // happens once the GLTF lands, which is what made a carried-in zoom from
    // the 2D pane snap back to 100%.
    this.applyDolly();
    // …and the pan the same way: frameCamera zeroes the target, so without
    // this a carried-in pan would be wiped by the late first framing.
    this.setPan(this.pan);
    this.syncing = false;
    // Re-framing redefines 1x, so the host's readout has to hear about it even
    // when the camera happened not to move enough for a 'change' event.
    this.emitZoom();
    this.requestRender();
  }

  /** 2x2 block of clones, laid out in the camera's frame (offsets rotated by
   *  framedAzimuth) so one grid axis runs across the screen, one into depth. */
  private buildPackGroup() {
    this.packGroup = new THREE.Group();
    const half = (can.radius * FOUR_PACK_SPACING) / 2;
    const a = this.framedAzimuth;
    const ca = Math.cos(a), sa = Math.sin(a);
    for (const [ix, iz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const unit = this.single.clone();
      unit.visible = true;
      const x = ix * half, z = iz * half;
      unit.position.set(x * ca + z * sa, 0, -x * sa + z * ca);
      this.packGroup.add(unit);
    }
    this.scene.add(this.packGroup);
  }

  /** Camera distance at which the label reads the same height on screen as the
   *  2D preview's sheet — which is what makes 100% mean one thing across
   *  every view. The 2D sheet's width is fitSheetWidth: the pane's width up
   *  to PREVIEW_MAX_W, less when the pane is too short for the label; its
   *  height follows from the page aspect, so it is
   *  predictable from the pane this canvas now occupies; the rest is the
   *  perspective camera's own half-angle. The can then runs off the top and
   *  bottom of the frame, which is the point: the label is the subject, the can
   *  is what it happens to be wrapped around.
   *
   *  `surfaceOffset` is how far the label's visible face sits in FRONT of the
   *  camera target — a can radius for the wrapped label (the flat plane
   *  frames with zero; see homeDistance).
   *  Framing on the axis distance is what a first cut does and it renders the
   *  can's label a few percent tall, since perspective sizes the near face,
   *  not the centre line. */
  private framingDistance(surfaceOffset = 0) {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return DEFAULT_ZOOM; // pre-layout; setMode reframes later
    const sheetHeight = fitSheetWidth(w, h) * (PAGE.h / PAGE.w);
    const toSurface = this.labelHeight()
      / (2 * (sheetHeight / h) * Math.tan((this.camera.fov * Math.PI) / 360));
    return toSurface + surfaceOffset;
  }

  /** The distance this mode frames at — 1x, what getZoom reports against and
   *  what applyDolly measures from. Depends on the pane's size through
   *  framingDistance, so it is recomputed on every framing AND on every
   *  resize; anything that changes the pane changes what 100% means, and the
   *  two paths read it from here so they cannot answer differently. */
  private homeDistance() {
    // `offset` is how far the label's visible face sits in FRONT of the orbit
    // target, returned alongside the distance because every conversion between
    // camera distance and on-screen label size needs it — not just the initial
    // framing. Measured with it dropped: a pan overshot the 2D pane by 15% at
    // 100% and 35% at 200%, and a 250% zoom landed at 291%. The wrapped
    // label's face is one can-radius nearer than the axis the camera targets.
    // The flat plane sits on the axis, so its face IS the target.
    if (this.mode === "flat") return { radius: this.framingDistance(), offset: 0 };
    // The 4-pack is the one view that can't hold label parity: four cans at
    // that size overflow the frame, so it keeps its composed pull-back off the
    // same base — the label tracks the others, just smaller by a fixed factor.
    const base = this.framingDistance(can.radius);
    return {
      radius: this.mode === "pack" ? base * FOUR_PACK_ZOOM : base,
      offset: can.radius,
    };
  }

  /** Dolly to a given multiple of the framing distance (see getZoom), keeping
   *  the orbit. Clamped to OrbitControls' distance limits so a typed-in number
   *  can't put the camera somewhere the wheel could never reach. */
  setZoom(zoom: number) {
    this.zoom = zoom;
    this.syncing = true;
    this.applyDolly();
    this.syncing = false;
    this.emitZoom();
    this.requestRender();
  }

  /** Put the camera at the distance this.zoom asks for, along whatever
   *  direction it currently sits. Clamped to OrbitControls' limits so a
   *  typed-in number can't land somewhere the wheel could never reach. */
  private applyDolly() {
    // The exact inverse of getZoom, so a number set here reads back unchanged.
    const o = this.surfaceOffset;
    const radius = Math.min(
      this.controls.maxDistance,
      Math.max(
        this.controls.minDistance,
        o + (this.homeRadius - o) / Math.max(this.zoom, 0.01),
      ),
    );
    const dir = SCRATCH_DIR.copy(this.camera.position)
      .sub(this.controls.target).normalize();
    this.camera.position.copy(this.controls.target).addScaledVector(dir, radius);
    this.controls.update();
  }

  /** Zoom as a multiple of the mode's framing distance, so 1 means "as framed"
   *  and 2 means "twice as close" — the same thing the 2D pane's percentage
   *  means, rather than a raw camera distance in scene units. How far it can
   *  travel follows from OrbitControls' min/max distance and so differs per
   *  count: the four-pack frames further back than one can. Internal: the host
   *  hears the number through onZoomChange rather than asking for it, so that
   *  every reader sees the same value from the same moment. */
  private getZoom() {
    // Measured from the label's face, not the orbit target: the face is what
    // has to read the same size as the 2D sheet, and it sits surfaceOffset
    // nearer the camera. Dividing raw distances instead reported 250% for a
    // label drawn at 291%.
    const o = this.surfaceOffset;
    return (this.homeRadius - o) / (this.controls.getDistance() - o);
  }

  /** Pan as a fraction of the visible frame at the target — the 2D pane's own
   *  unit, so the two views can hand it back and forth. x right, y down.
   *  Internal for the reason onZoomChange's comment gives: a host reading it
   *  back would re-measure the camera mid-apply during our own moves. */
  private getPan() {
    const { w, h } = this.frameSize();
    const { right, up } = this.cameraBasis();
    return {
      x: this.controls.target.dot(right) / w,
      y: -this.controls.target.dot(up) / h,
    };
  }

  /** Move the target to that fraction of the frame, carrying the camera with
   *  it so the orbit and the dolly are untouched. */
  setPan(pan: { x: number; y: number }) {
    this.pan = pan;
    // Save/restore rather than clear: frameCamera and resize call this from
    // inside their own syncing window, and hard-clearing here left them
    // relying on this being their last camera move — reorder one line and the
    // guard opens mid-framing, which is exactly what it exists to prevent.
    const wasSyncing = this.syncing;
    this.syncing = true;
    const { w, h } = this.frameSize();
    const { right, up } = this.cameraBasis();
    const delta = right.multiplyScalar(pan.x * w)
      .addScaledVector(up, -pan.y * h)
      .sub(this.controls.target);
    this.controls.target.add(delta);
    this.camera.position.add(delta);
    this.controls.update();
    this.syncing = wasSyncing;
    this.requestRender();
  }

  /** The camera's screen-right and screen-up axes in world space — the basis
   *  getPan measures the target against and setPan moves it along, so the two
   *  can't disagree about which way "right" is. Returns the shared scratch
   *  vectors: this runs once per damped frame, and both callers consume them
   *  before returning. */
  private cameraBasis() {
    return {
      right: SCRATCH_RIGHT.setFromMatrixColumn(this.camera.matrixWorld, 0),
      up: SCRATCH_UP.setFromMatrixColumn(this.camera.matrixWorld, 1),
    };
  }

  /** World-space size of what the camera sees AT THE LABEL'S FACE — the plane
   *  the 2D pane's own frame corresponds to. Measured at the orbit target
   *  instead, the frame comes out surfaceOffset too deep and therefore too
   *  wide, and every pan expressed as a fraction of it overshoots: 15% at
   *  100%, 35% at 200%, in the same direction at every zoom. */
  private frameSize() {
    const d = this.controls.getDistance() - this.surfaceOffset;
    const h = 2 * d * Math.tan((this.camera.fov * Math.PI) / 360);
    return { w: h * this.camera.aspect, h };
  }

  private emitZoom() {
    // Where the fields catch up with the camera, so a wheel or pinch (which
    // moves the camera directly) is recorded the same as a programmatic
    // setZoom — but NOT while we are the ones moving it. Our own moves fire
    // 'change' too, and reading the camera back mid-apply meant a carried-in
    // zoom set against a not-yet-framed camera measured as 1x and overwrote
    // the very intent it was applying: the can looked right and the readout
    // said 100%, and that 100% was what got carried back out.
    // Measured once: this runs per damped frame of every gesture, and the
    // camera cannot move between two reads inside one event.
    const z = this.getZoom();
    if (!this.syncing) {
      this.zoom = z;
      this.pan = this.getPan();
    }
    this.onZoomChange?.(z, this.pan);
  }

  /** Record what "as framed" now means — what getZoom measures from — and move
   *  the distance limits with it. Kept apart from the camera
   *  move below because a resize redefines 1x without touching the orbit. */
  private setHomeRadius(radius: number, offset: number) {
    this.homeRadius = radius;
    this.surfaceOffset = offset;
    // Framing distance is also the floor on zoom: pulling back past it would
    // show under 100%, which the 2D pane doesn't allow either — both views
    // treat "as framed" as fully zoomed out. The near limit matches the pane's
    // ceiling for the same reason, so a zoom carried between them is never
    // silently clipped on the way in. Both go through the same offset the
    // dolly does, or the limit would bite at a different number than it names.
    this.controls.maxDistance = radius;
    this.controls.minDistance = offset + (radius - offset) / PREVIEW_OVERSAMPLE;
  }

  private setCameraSpherical(
    radius: number, phi: number, azimuth: number, offset: number,
  ) {
    this.setHomeRadius(radius, offset);
    this.camera.position.set(
      radius * Math.sin(phi) * Math.sin(azimuth),
      radius * Math.cos(phi),
      radius * Math.sin(phi) * Math.cos(azimuth),
    );
    this.camera.lookAt(this.controls.target);
    this.controls.update();
  }

  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    const ratio = displayRatio();
    if (ratio !== this.pixelRatio) {
      this.pixelRatio = ratio;
      this.renderer.setPixelRatio(ratio);
      this.requestRender();
    }
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    // A resize redefines 1x: framing is driven by the pane's width (see
    // framingDistance), so leaving homeRadius alone would let 100% drift away
    // from the 2D pane's 100% every time the window or a side panel moves.
    // Only the distance is recomputed — the orbit is the operator's work, so
    // this re-applies their zoom and pan on top rather than re-framing, which
    // would spin the can back to front-on for a drag of the panel divider.
    this.syncing = true;
    const { radius, offset } = this.homeDistance();
    this.setHomeRadius(radius, offset);
    this.applyDolly();
    this.setPan(this.pan);
    this.syncing = false;
    this.emitZoom();
    this.requestRender();
  }

  /** Step a camera resting on a distance limit just inside it. OrbitControls
   *  reports a change whenever its clamp bites, and a camera on the limit can
   *  sit a rounding error past it on every call, so update() would never
   *  settle and the view would render at full frame rate while idle. Whether
   *  it happens depends on the pane and the orbit (#721). Padding the limits
   *  doesn't do it: a wheel lands on the padded limit and is back in the same
   *  place. */
  private holdInsideLimits() {
    const { controls, camera } = this;
    const distance = controls.getDistance();
    const inside = THREE.MathUtils.clamp(
      distance, controls.minDistance * (1 + LIMIT_GAP), controls.maxDistance * (1 - LIMIT_GAP),
    );
    if (inside === distance) return;
    camera.position.sub(controls.target).multiplyScalar(inside / distance).add(controls.target);
  }

  /** A convex sheet's two outer tangent planes bound its front-facing arc.
   *  Stay conservative near grazing angles and for bends past a half turn. */
  private canSeeStock(): boolean {
    const { x, z } = this.camera.position;
    if (z <= 0) return true;
    if (!this.curve) return false;
    const radius = can.radius * 1.005 / this.curve;
    const angle = this.labelHeight() * (ART.w / ART.h) / (2 * radius);
    return angle >= Math.PI / 2
      || (z + radius) * Math.cos(angle) - Math.abs(x) * Math.sin(angle) <= radius;
  }

  /** compileAsync inspects the PMREM layout synchronously. The baked mip
   *  dimensions are known before the fetch finishes; only the real texture
   *  may be uploaded or drawn. The pack shares the single can's programs. */
  private async prepareView() {
    const generation = this.compileGeneration;
    this.programs = "compiling";
    const environment = this.scene.environment;
    try {
      const maskReady = this.foil?.precompile(this.edgeSoftnessRatio > 0);
      if (!environment && this.loadingStudio) {
        const layout = new THREE.CubeTexture();
        layout.isPMREMTexture = true;
        const empty = new Uint16Array(0);
        layout.mipmaps = Array.from({ length: studio.levels }, (_, i) => ({
          width: studio.size >> i, height: studio.size >> i, data: empty,
        }));
        this.scene.environment = layout;
      }
      let subject: THREE.Object3D = this.single;
      if (this.mode === "flat") subject = this.canSeeStock() ? this.sheet : this.flat!.front;
      let ready;
      try {
        ready = this.renderer.compileAsync(subject, this.camera, this.scene);
      } finally {
        this.scene.environment = environment;
      }
      try {
        if (environment) this.renderer.initTexture(environment);
      } finally {
        await Promise.all([ready, maskReady]);
      }
    } catch (error) {
      if (!this.disposed && generation === this.compileGeneration) {
        console.warn("Could not precompile the preview:", error);
      }
    } finally {
      if (!this.disposed && generation === this.compileGeneration) {
        this.programs = "ready";
        this.requestRender();
      }
    }
  }

  /** Coalesce renders to one per animation frame (on-demand rendering). */
  private requestRender() {
    if (this.disposed || this.paused || this.contextLost || this.programs === "compiling") return;
    if (this.programs === "cold" && this.flat && this.renderer.extensions.has("KHR_parallel_shader_compile")) {
      if (this.raf != null) cancelAnimationFrame(this.raf);
      this.raf = null;
      void this.prepareView();
      return;
    }
    if (this.maskPending && this.labelMaterial && this.textures) {
      this.maskPending = false;
      this.replaceMaskMap(this.labelMaterial, this.textures);
    }
    if (this.raf != null) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = null;
      if (this.controlsSettling) this.holdInsideLimits();
      if (this.controlsSettling && !this.controls.update()) {
        // update() can stop reporting changes while retaining angular/pan
        // inertia. One undamped update consumes and clears that remainder via
        // OrbitControls' public API before we stop. Idle renders must not run
        // controls again and turn unrelated edits into camera movement.
        this.controls.enableDamping = false;
        this.controls.update();
        this.controls.enableDamping = true;
        this.controlsSettling = false;
        this.emitZoom();
      }
      if (this.labelMesh && (!this.textures || this.loadingStudio
          || (this.mode !== "flat" && (this.loadingCan || !this.canModel)))) return;
      if (this.mode === "flat" && this.flat) this.flat.back.visible = this.canSeeStock();
      this.renderer.render(this.scene, this.camera);
      if (this.renderer.domElement.hidden) this.renderer.domElement.hidden = false;
      if (this.onProjection) {
        this.updateProjection();
        this.onProjection();
      }
      this.onDraw?.(this.zoom);
    });
  }

  private updateProjection() {
    const faces: ProjectionFace[] = [];
    const bodies: THREE.Mesh[] = [];
    if (this.mode === "flat" && this.flat) {
      faces.push({ mesh: this.flat.front, copy: 0, sheet: true });
    } else if (this.mode === "can" && this.labelMesh) {
      faces.push({ mesh: this.labelMesh, copy: 0, sheet: false });
      if (this.canModel) bodies.push(this.canModel);
    } else if (this.mode === "pack" && this.packGroup) {
      for (let copy = 0; copy < this.packGroup.children.length; copy++) {
        const unit = this.packGroup.children[copy];
        // Clones preserve child order, and share the source geometries.
        const label = unit.children[this.single.children.indexOf(this.labelMesh!)] as THREE.Mesh;
        const body = unit.children[this.single.children.indexOf(this.canModel!)] as THREE.Mesh;
        faces.push({ mesh: label, copy, sheet: false });
        bodies.push(body);
      }
    }
    this.projection.update(faces, bodies, this.renderer.domElement.getBoundingClientRect(), this.trim.value.z);
  }

  /** Three's dispose events free GPU allocations, not the CPU geometry,
   * canvases or scene graph needed to redraw after a context reset. */
  private releaseGpuResources() {
    this.labelMaterial?.map?.dispose();
    this.foil?.dispose(); // owns the render target sampled by both maps
    this.labelMaterial?.dispose();
    this.labelMesh?.geometry.dispose();
    // The sheet shares geometry on both sides and the cylinder's front material.
    this.flat?.front.geometry.dispose();
    this.flat?.back.material.dispose();
    if (this.shadowMesh) {
      this.shadowMesh.geometry.dispose();
      const m = this.shadowMesh.material as THREE.MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
    }
    // Release GPU buffers. The shared CPU attributes survive for the next tab.
    this.canModel?.geometry.dispose();
    this.canModel?.material.dispose();
    this.scene.environment?.dispose();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.compileGeneration++;
    if (this.raf != null) cancelAnimationFrame(this.raf);
    if (!this.contextLost) this.releaseGpuResources();
    this.container.removeEventListener("keydown", this.settleControls);
    this.controls.dispose();
    // Detach the canvas so a scene recreated against the same container
    // (React StrictMode double-invoke, HMR) doesn't stack behind this one.
    this.renderer.domElement.removeEventListener("webglcontextlost", this.loseContext);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.restoreMask);
    this.renderer.domElement.remove();
    this.renderer.dispose();
    // dispose() frees three's GL objects but leaves the context alive until
    // GC; switching tabs and reopening evicted scenes can do this rapidly.
    // Avoid piling contexts up to the browser's cap (issue #125). Lose it
    // now — after dispose(), whose deletes need a live context and which
    // unhooks three's webglcontextlost handler.
    this.renderer.forceContextLoss();
  }
}
