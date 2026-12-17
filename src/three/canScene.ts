// canScene.ts — vanilla three.js scene for the 3D label preview: a single
// can, a 2x2 4-pack, or the flat label (the Rendered view), with a per-pixel
// metallic-foil effect driven by the white-ink mask. Ported (heavily trimmed)
// from the captiva reference implementation's canScene.js — its
// timeline/export/settings machinery is deliberately absent; only what the
// three modes need survives. Rendering is on-demand: frames are drawn on controls
// change, texture change, or resize, never in a free-running loop.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import type { LabelTextures } from "./labelTextures";
import { DEFAULT_RENDER } from "@/settings";
import {
  ART, fitSheetWidth, LABEL_HEIGHT_RATIO, LABEL_WRAP_RATIO, PAGE, PREVIEW_OVERSAMPLE, TRIM_UV,
} from "@/layout";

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
/** Normalized can height in world units. */
const SCENE_SCALE = 0.12;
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

/** The parsed can, shared across scenes: CanView builds a new one on every
 *  2D to 3D entry, and the file is 4MB. Read-only; each scene clones it. */
const loadCanModel = cached(() => new Promise<THREE.Group>((resolve, reject) => {
  new GLTFLoader().load(
    `${import.meta.env.BASE_URL}Can.gltf`, (gltf) => resolve(gltf.scene), undefined, reject,
  );
}));

/** The parsed studio.hdr, shared the same way. */
const loadStudioHdr = cached(() => new Promise<THREE.DataTexture>((resolve, reject) => {
  new HDRLoader().load(`${import.meta.env.BASE_URL}studio.hdr`, resolve, undefined, reject);
}));

/** Same-size copy of a canvas with one CSS filter applied during the blit. */
function filteredCopy(canvas: HTMLCanvasElement, filter: string): HTMLCanvasElement {
  const copy = document.createElement("canvas");
  copy.width = canvas.width;
  copy.height = canvas.height;
  const ctx = copy.getContext("2d")!;
  ctx.filter = filter;
  ctx.drawImage(canvas, 0, 0);
  return copy;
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

/** The label material's roughness, read from the soft mask in the shader:
 *  matte where the mask is black (white ink) down to foil where it's white.
 *  A separate roughness map cost a main-thread readback, a per-pixel loop and
 *  another upload on every rebuild, for a straight line through the same
 *  texels (#718). */
function foilFinish(shader: THREE.WebGLProgramParametersWithUniforms, flat: THREE.Uniform<boolean>) {
  shader.uniforms.flatFoil = flat;
  // Shape the studio reflection before Three applies the foil's colour.
  // A cylinder sweeps through far more of the room than a flat sheet.
  shader.fragmentShader = `uniform bool flatFoil;\n` + shader.fragmentShader.replace(
    "#include <roughnessmap_fragment>",
    `float roughnessFactor = mix(${MATTE_ROUGHNESS.toFixed(6)}, ${METALLIC_ROUGHNESS.toFixed(6)}, texture2D( metalnessMap, vMetalnessMapUv ).b);`,
  ).replace(
    "#include <lights_fragment_maps>",
    `#include <lights_fragment_maps>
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
          // A tall softbox on the studio's -X wall, opposite the HDR's key.
          float across = abs(studio.z + 0.18 * studio.y);
          shine = 3.2 * (1.0 - smoothstep(0.0, 0.36, across)) * max(-studio.x, 0.0);
        }
        radiance += vec3(shine * metalnessFactor);
      }
    #endif`,
  );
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

  private canModel: THREE.Object3D | null = null;
  private canMaterial: THREE.MeshPhysicalMaterial | null = null;
  private labelMesh: THREE.Mesh | null = null;
  private labelMaterial: THREE.MeshStandardMaterial | null = null;
  private cornerRadiusPct = DEFAULTS.cornerRadiusPct;
  private edgeSoftnessRatio = DEFAULTS.edgeSoftnessRatio;
  private shadowMesh: THREE.Mesh | null = null;
  /** The Rendered view, built and torn down as a pair: `front` is the label
   *  as a plane (sharing the label material), `back` an opaque matte backing
   *  so orbiting past 90° shows blank stock instead of the art mirrored
   *  through the DoubleSide material. Both share one geometry. */
  private flat: { front: FlatMesh; back: FlatMesh } | null = null;
  /** The Rendered view's bend, 0 (flat) to 1 (the can's own curvature). */
  private curve = 0;
  private ambient = new THREE.AmbientLight(0xffffff);
  private fill = new THREE.DirectionalLight(0xf0f4ff);
  private flatFoil = new THREE.Uniform(false);
  /** Key, fill and rim, turned together by setLight. */
  private rig = new THREE.Group();
  private packGroup: THREE.Group | null = null;

  private canRadius = 0.033;
  private canHeight = SCENE_SCALE;
  /** Azimuth that faces the label front; recomputed per wrap angle. */
  private frontAzimuth = DEFAULT_FRONT_AZIMUTH;
  /** The azimuth the camera was last framed at. The 4-pack lays itself out in
   *  this frame rather than the live frontAzimuth: a width scrub rebuilds the
   *  pack without re-framing, so the fresh angle spun the whole block around a
   *  stationary camera. Only frameCamera moves this. */
  private framedAzimuth = DEFAULT_FRONT_AZIMUTH;

  private mode: CanSceneMode = "can";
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
  /** Textures applied before the async GLTF load finished — replayed after. */
  private pendingTextures: LabelTextures | null = null;
  private disposed = false;

  private renderRequested = false;
  private raf: number | null = null;
  private controlsSettling = false;
  private settleControls = () => {
    this.controlsSettling = true;
    this.requestRender();
  };

  constructor(container: HTMLElement) {
    this.container = container;

    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    this.camera = new THREE.PerspectiveCamera(35, w / h, 0.001, 100);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    // Ratio before size: setPixelRatio re-applies the last setSize, so the
    // other order allocates the framebuffer twice. The floor of 2 supersamples
    // 1x displays (a laptop on an external monitor) where the label's fine type
    // otherwise aliases; the ceiling of 3 keeps a 4x report from allocating a
    // framebuffer well past the point the extra samples show. resize() only
    // calls setSize — three.js keeps the ratio across it.
    this.renderer.setPixelRatio(Math.min(Math.max(window.devicePixelRatio, 2), 3));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.55;
    container.appendChild(this.renderer.domElement);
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
    this.loadEnvironment();
    void this.loadCan();

    this.camera.position.set(0, 0, DEFAULT_ZOOM);
    // Placeholder framing until the GLTF lands and frameCamera measures the
    // real can; canRadius is still its default here, which is the right offset
    // for the stand-in.
    this.setCameraSpherical(DEFAULT_ZOOM, Math.PI / 2, this.frontAzimuth, this.canRadius);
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

  /** studio.hdr as scene.environment only — background stays the flat theme
   *  color; the HDRI exists for the metal's reflections. */
  private loadEnvironment() {
    loadStudioHdr().then(
      (hdr) => {
        if (this.disposed) return;
        // A clone shares the parsed pixels but is this scene's to dispose.
        const texture = hdr.clone();
        texture.mapping = THREE.EquirectangularReflectionMapping;
        this.scene.environment = texture;
        this.requestRender();
      },
      (err) => console.warn("Failed to load HDR environment:", err),
    );
  }

  /** Load /Can.gltf, orient upright, normalize to SCENE_SCALE height,
   *  center at origin, and give every mesh the brushed-aluminum material. */
  private async loadCan() {
    const loaded = await loadCanModel()
      .catch((err) => { console.warn("Failed to load can model:", err); return null; });
    if (!loaded || this.disposed) return;

    // Everything below re-materials and moves the model, so it works on a
    // clone. The clone shares the geometry; see dispose().
    const model = loaded.clone();
    // Matched to a studio photo of a printed can, where the bare top and
    // bottom read bright silver: a darker colour or a smoother finish mirrors
    // the HDRI's dark regions and turns the shoulder near-black (#570).
    this.canMaterial = new THREE.MeshPhysicalMaterial({
      color: "#d0d0d0", metalness: 1.0, roughness: 0.4,
      clearcoat: 1.0, clearcoatRoughness: 0.1, side: THREE.DoubleSide,
    });
    model.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) (child as THREE.Mesh).material = this.canMaterial!;
    });

    // Auto-orient: if the model is wider than tall, stand it upright.
    const preSize = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
    if (preSize.y < Math.max(preSize.x, preSize.z)) {
      model.rotation.x = -Math.PI / 2;
      model.updateMatrixWorld(true);
    }
    const box = new THREE.Box3().setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const scale = SCENE_SCALE / size.y;
    model.scale.setScalar(scale);
    model.position.copy(center.negate().multiplyScalar(scale));
    this.scene.add(model);
    this.canModel = model;
    this.canRadius = (Math.max(size.x, size.z) / 2) * scale;
    this.canHeight = size.y * scale;

    this.createDropShadow();
    // A label applied while the model was still loading sized its cylinder
    // off the placeholder radius — rebuild it against the real one.
    if (this.pendingTextures) this.applyTextures(this.pendingTextures);
    else this.applyMode();
    this.requestRender();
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
    const shadowSize = this.canRadius * 4;
    this.shadowMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(shadowSize, shadowSize),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false,
      }),
    );
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.shadowMesh.position.y = -this.canHeight / 2 - 0.0005;
    this.scene.add(this.shadowMesh);
  }

  private createTexture(canvas: HTMLCanvasElement, srgb = false): THREE.CanvasTexture {
    const t = new THREE.CanvasTexture(canvas);
    t.flipY = true;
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
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  private disposeMaterialMaps(material: THREE.MeshStandardMaterial) {
    material.map?.dispose();
    material.metalnessMap?.dispose(); // bumpMap is the same texture
    material.alphaMap?.dispose();
  }

  private disposeLabelMesh() {
    if (!this.labelMesh) return;
    this.scene.remove(this.labelMesh);
    this.labelMesh.geometry.dispose();
    this.labelMesh = null;
  }

  private disposeFlatMesh() {
    if (!this.flat) return;
    const { front, back } = this.flat;
    this.scene.remove(front, back);
    // The shared geometry once. The front's material is the label's and the
    // back's alphaMap is too, so only the back's own material is freed here.
    front.geometry.dispose();
    back.material.dispose();
    this.flat = null;
  }

  /** Blurred copy of the metalness plate — the source for the metalness and
   *  bump maps, and through them the roughness (see DEFAULTS for why the blur
   *  exists, foilFinish for the roughness). */
  private softMask(tex: LabelTextures): HTMLCanvasElement {
    // Under the frontal fill, a wide transition reads as a bright foil rim.
    const blur = this.edgeSoftnessRatio * tex.metalness.width * (this.mode === "flat" ? 0.35 : 1);
    return filteredCopy(tex.metalness, blur > 0 ? `blur(${blur}px)` : "none");
  }

  /** Point the metalness and bump maps at a fresh soft mask: one texture, one
   *  upload, since the two read the same pixels. */
  private replaceMaskMap(material: THREE.MeshStandardMaterial, tex: LabelTextures) {
    material.metalnessMap?.dispose();
    material.metalnessMap = material.bumpMap = this.createTexture(this.softMask(tex));
    material.bumpScale = this.mode === "flat" ? 0 : LAYER_DEPTH;
  }

  /** The die-cut silhouette as an alphaMap source: a white rounded rect on
   *  black, radius as a share of the artwork's short edge. */
  private alphaCanvas(tex: LabelTextures): HTMLCanvasElement {
    const alpha = document.createElement("canvas");
    alpha.width = tex.art.width;
    alpha.height = tex.art.height;
    const ctx = alpha.getContext("2d")!;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, alpha.width, alpha.height);
    // Drawn at the TRIM, not the page: the die cuts the trim, and the corners
    // have to land inside the crop createTexture applies or they would be the
    // first thing sliced off, leaving a hard-cornered rectangle. This is also
    // what makes the radius agree with the 2D preview's, which has always
    // measured the knob against the art box.
    const box = {
      x: TRIM_UV.x * alpha.width, y: TRIM_UV.y * alpha.height,
      w: TRIM_UV.w * alpha.width, h: TRIM_UV.h * alpha.height,
    };
    const r = (this.cornerRadiusPct / 100) * Math.min(box.w, box.h);
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.w, box.h, r);
    ctx.fill();
    return alpha;
  }

  /** Adjust the die-cut corner radius (% of the label's short edge), the
   *  foil-edge blur.
   *
   *  Each knob is a scrub field emitting a change per dragged pixel, so this
   *  redoes only what that knob feeds: the radius is one canvas redraw,
   *  and only the blur touches the mask-derived maps. A full applyTextures
   *  would re-blur and re-upload every full-resolution texture per pixel of
   *  drag. */
  setLabelOptions(opts: {
    cornerRadiusPct?: number;
    edgeSoftnessRatio?: number;
  }) {
    const radius = opts.cornerRadiusPct !== undefined
      && opts.cornerRadiusPct !== this.cornerRadiusPct;
    const softness = opts.edgeSoftnessRatio !== undefined
      && opts.edgeSoftnessRatio !== this.edgeSoftnessRatio;
    if (opts.cornerRadiusPct !== undefined) this.cornerRadiusPct = opts.cornerRadiusPct;
    if (opts.edgeSoftnessRatio !== undefined) this.edgeSoftnessRatio = opts.edgeSoftnessRatio;
    if (!(radius || softness)) return;

    const tex = this.pendingTextures;
    // Both remaining knobs are texture-derived, so there is nothing to redo
    // before the first build — the cylinder's size is no longer a knob.
    if (!tex) return;
    // No material yet (textures arrived before the can model): the full build
    // is the only thing that can produce one.
    if (!this.labelMaterial) { this.applyTextures(tex); return; }

    if (softness) {
      this.replaceMaskMap(this.labelMaterial, tex);
    }
    if (radius) {
      this.labelMaterial.alphaMap?.dispose();
      this.labelMaterial.alphaMap = this.createTexture(this.alphaCanvas(tex));
      this.labelMaterial.needsUpdate = true;
      // The flat view's backing shares the front's die-cut silhouette.
      if (this.flat) {
        this.flat.back.material.alphaMap = this.labelMaterial.alphaMap;
        this.flat.back.material.needsUpdate = true;
      }
    }
    this.requestRender();
  }

  /** The label's height in world units. One accessor rather than the same
   *  product spelled out per reader, because the wrapped cylinder, the flat
   *  plane and the framing distance all have to agree on it — that agreement
   *  is what keeps 100% meaning the same on-screen label height as the 2D
   *  sheet, and makes switching to Rendered unwrap the label, not resize it. */
  private labelHeight() {
    return this.canHeight * LABEL_HEIGHT_RATIO;
  }

  /** New art or mask. The first call builds the label; after that only the
   *  maps that changed are replaced, on the same material and meshes. Disposing
   *  a material releases its shader programs before the next render can reuse
   *  them, so a fresh one per edit relinked both of the double-sided label's
   *  programs every time. The silhouette stays: it depends only on the corner
   *  radius, which setLabelOptions owns. An unchanged mask arrives as the same
   *  canvas (see buildLabelTextures). */
  applyTextures(tex: LabelTextures) {
    const sameMask = tex.metalness === this.pendingTextures?.metalness;
    this.pendingTextures = tex;
    if (!this.canModel) return; // replayed by loadCan on arrival

    const map = this.createTexture(tex.art, true);
    if (this.labelMaterial) {
      this.labelMaterial.map?.dispose();
      this.labelMaterial.map = map;
      if (!sameMask) this.replaceMaskMap(this.labelMaterial, tex);
      this.requestRender();
      return;
    }
    this.labelMaterial = new THREE.MeshStandardMaterial({
      transparent: true, side: THREE.DoubleSide, metalness: 1.0,
      alphaTest: 0.5, map,
      alphaMap: this.createTexture(this.alphaCanvas(tex)),
    });
    this.replaceMaskMap(this.labelMaterial, tex);
    this.labelMaterial.onBeforeCompile = (shader) => foilFinish(shader, this.flatFoil);
    this.buildLabelMeshes(this.labelMaterial);
  }

  /** The label's surfaces, once the can's real size is known: the cylinder and
   *  the Rendered view's plane. Nothing later resizes the cylinder, and setCurve
   *  rebuilds the plane's geometry itself. */
  private buildLabelMeshes(material: THREE.MeshStandardMaterial) {
    const labelRadius = this.canRadius * 1.005;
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
    this.labelMesh.position.y = this.canHeight * LABEL_OFFSET_RATIO;
    // wrapAngle/2 positions the cylinder's center seam at the back; the
    // camera's front azimuth uses the full wrapAngle to face the label center.
    this.labelMesh.rotation.y = wrapAngle / 2 + LABEL_BASE_ROTATION - LABEL_SEAM_OFFSET;
    this.frontAzimuth = wrapAngle + LABEL_BASE_ROTATION - LABEL_SEAM_OFFSET;
    this.scene.add(this.labelMesh);

    const flatGeometry = this.flatGeometry();
    const front = new THREE.Mesh(flatGeometry, material);
    // The back face of the same surface: BackSide, so it only draws from
    // behind, and pulled toward the camera so it wins over the label's own
    // (DoubleSide) back face there. Shares the geometry, so a bend moves both.
    // ponytail: plain matte stock on the back; foil-backed stock if a real
    // label ever needs its back judged.
    const back = new THREE.Mesh(flatGeometry, new THREE.MeshStandardMaterial({
      color: 0xffffff, metalness: 0, roughness: 0.9, side: THREE.BackSide,
      transparent: true, alphaTest: 0.5, alphaMap: material.alphaMap,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));
    this.flat = { front, back };
    this.scene.add(front, back);

    // The opening view. frontAzimuth only becomes real once the cylinder
    // exists, so the constructor's guess needs correcting. Ahead of applyMode,
    // which lays the 4-pack out against whatever azimuth the camera ends up
    // framed at.
    this.frameCamera();
    this.applyMode(); // rebuild the pack against the new meshes
  }

  /** The Rendered view's surface: the label's own height, cut to the TRIM's
   *  aspect (the maps are cropped to the trim, so the page's proportions would
   *  stretch it), bent by the Curve knob. 100% is the can's own radius. */
  private flatGeometry() {
    const h = this.labelHeight();
    return bendPlane(
      new THREE.PlaneGeometry(h * (ART.w / ART.h), h, 64, 1),
      this.curve > 0 ? (this.canRadius * 1.005) / this.curve : Infinity,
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
    this.flatFoil.value = mode === "flat";
    this.updateFill();
    if (foilChanged && this.labelMaterial && this.pendingTextures) {
      this.replaceMaskMap(this.labelMaterial, this.pendingTextures);
    }
    // Frame first: applyMode may build the 4-pack, which lays out against the
    // azimuth frameCamera settles on. Zoom and pan survive the switch (framing
    // re-applies both); only the orbit angle goes back to front-on.
    this.frameCamera();
    this.applyMode();
  }

  /** Show the meshes this mode uses, and rebuild the 4-pack. Its clones share
   *  the label's material, so a new set of maps reaches them with no rebuild.
   *  Framing is frameCamera's job, not this one's. */
  private applyMode() {
    const mode = this.mode;
    // Tear down the previous pack; clones share geometry/materials with the
    // sources (Object3D.clone copies by reference), so removal is enough.
    if (this.packGroup) { this.scene.remove(this.packGroup); this.packGroup = null; }

    const canVisible = mode === "can";
    if (this.canModel) this.canModel.visible = canVisible;
    if (this.labelMesh) this.labelMesh.visible = canVisible;
    if (this.shadowMesh) this.shadowMesh.visible = canVisible;
    if (this.flat) {
      this.flat.front.visible = mode === "flat";
      this.flat.back.visible = mode === "flat";
    }

    if (mode === "pack") this.buildPackGroup();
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
    if (!this.canModel) return;
    const sources = [this.canModel, this.labelMesh, this.shadowMesh]
      .filter((s): s is THREE.Object3D => !!s);
    this.packGroup = new THREE.Group();
    const half = (this.canRadius * FOUR_PACK_SPACING) / 2;
    const a = this.framedAzimuth;
    const ca = Math.cos(a), sa = Math.sin(a);
    for (const [ix, iz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const unit = new THREE.Group();
      for (const source of sources) {
        const clone = source.clone();
        clone.visible = true; // sources are hidden in pack mode; clones aren't
        unit.add(clone);
      }
      const x = ix * half, z = iz * half;
      unit.position.set(x * ca + z * sa, 0, -x * sa + z * ca);
      this.packGroup.add(unit);
    }
    this.scene.add(this.packGroup);
    for (const source of sources) source.visible = false;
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
    const base = this.framingDistance(this.canRadius);
    return {
      radius: this.mode === "pack" ? base * FOUR_PACK_ZOOM : base,
      offset: this.canRadius,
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

  /** Coalesce renders to one per animation frame (on-demand rendering). */
  private requestRender() {
    if (this.renderRequested || this.disposed) return;
    this.renderRequested = true;
    this.raf = requestAnimationFrame(() => {
      this.renderRequested = false;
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
      this.renderer.render(this.scene, this.camera);
    });
  }

  dispose() {
    this.disposed = true;
    if (this.raf != null) cancelAnimationFrame(this.raf);
    if (this.labelMaterial) {
      this.disposeMaterialMaps(this.labelMaterial);
      this.labelMaterial.dispose();
    }
    this.disposeLabelMesh();
    this.disposeFlatMesh();
    if (this.shadowMesh) {
      this.shadowMesh.geometry.dispose();
      const m = this.shadowMesh.material as THREE.MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
    }
    // The geometry outlives this scene in the shared model. Disposing it drops
    // this renderer's buffers and listeners, and the next scene uploads afresh.
    this.canModel?.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) (child as THREE.Mesh).geometry.dispose();
    });
    this.canMaterial?.dispose();
    this.scene.environment?.dispose();
    this.container.removeEventListener("keydown", this.settleControls);
    this.controls.dispose();
    // Detach the canvas so a scene recreated against the same container
    // (React StrictMode double-invoke, HMR) doesn't stack behind this one.
    this.renderer.domElement.remove();
    this.renderer.dispose();
    // dispose() frees three's GL objects but leaves the context alive until
    // GC; CanView builds a new scene on every 2D↔3D or tab switch, so rapid
    // switching piled contexts up to the browser's cap (issue #125). Lose it
    // now — after dispose(), whose deletes need a live context and which
    // unhooks three's webglcontextlost handler.
    this.renderer.forceContextLoss();
  }
}
