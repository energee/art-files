import * as THREE from "three";

const MAX_RADIUS = 24;
const MAX_SIGMA = MAX_RADIUS / 3;

const VERTEX_SHADER = `
  precision highp float;
  in vec3 position;
  out vec2 maskUv;
  void main() {
    maskUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position, 1.0);
  }
`;

const CLASSIFY_SHADER = `
  precision highp float;
  precision highp int;
  uniform highp sampler2D mask;
  out vec4 result;
  void main() {
    // Recover bytes before comparing: no sRGB decoding, interpolation or
    // floating-point saturation threshold can move a boundary pixel.
    ivec3 rgb = ivec3(floor(texelFetch(mask, ivec2(gl_FragCoord.xy), 0).rgb * 255.0 + 0.5));
    int highest = max(rgb.r, max(rgb.g, rgb.b));
    int lowest = min(rgb.r, min(rgb.g, rgb.b));
    float foil = highest > 180 && (highest - lowest) * 20 < highest * 3 ? 1.0 : 0.0;
    result = vec4(vec3(foil), 1.0);
  }
`;

const BLUR_SHADER = `
  precision highp float;
  precision highp int;
  uniform highp sampler2D mask;
  uniform vec2 texelStep;
  uniform float sourceLod;
  uniform float weights[${MAX_RADIUS + 1}];
  uniform int radius;
  uniform bool unpremultiply;
  in vec2 maskUv;
  out vec4 result;

  vec4 sampleMask(vec2 uv) {
    // CSS blur extends the source with transparent black, not edge texels.
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec4(0.0);
    return textureLod(mask, uv, sourceLod);
  }

  void main() {
    vec4 sum = sampleMask(maskUv) * weights[0];
    for (int i = 1; i <= ${MAX_RADIUS}; i++) {
      if (i > radius) break;
      vec2 offset = texelStep * float(i);
      sum += (sampleMask(maskUv - offset) + sampleMask(maskUv + offset)) * weights[i];
    }
    // CanvasTexture uploads straight alpha. Keep the intermediate premultiplied,
    // then recover the same RGB convention for bump (red) and metalness (blue).
    if (unpremultiply && sum.a > 0.0) sum.rgb /= sum.a;
    result = sum;
  }
`;

function material(fragmentShader: string, uniforms: THREE.RawShaderMaterial["uniforms"]): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX_SHADER,
    fragmentShader,
    uniforms,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

/** Classify a raw white-ink plate and soften foil edges in the scene's existing
 * WebGL2 renderer. The returned, full-resolution texture is owned by this class;
 * callers may set its UV transform but must not dispose it separately.
 *
 * No canvas contexts or pixel readbacks are used. Unsupported Canvas2D.filter
 * engines retain the old unblurred behavior. Supported engines use a bounded
 * Gaussian approximation of CSS blur, not its browser-specific kernel/rounding.
 */
export class FoilMask {
  private readonly supportsBlur = typeof CanvasRenderingContext2D !== "undefined"
    && "filter" in CanvasRenderingContext2D.prototype;
  private readonly output: THREE.WebGLRenderTarget;
  private scratch: THREE.WebGLRenderTarget | null = null;
  private source: THREE.CanvasTexture | null = null;
  private readonly classify = material(CLASSIFY_SHADER, { mask: { value: null } });
  private readonly weights = new Float32Array(MAX_RADIUS + 1);
  private readonly blur = material(BLUR_SHADER, {
    mask: { value: null },
    texelStep: { value: new THREE.Vector2() },
    sourceLod: { value: 0 },
    weights: { value: this.weights },
    radius: { value: 0 },
    unpremultiply: { value: false },
  });
  private readonly geometry = new THREE.BufferGeometry().setAttribute(
    "position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
  );
  private readonly mesh = new THREE.Mesh(this.geometry, this.classify);
  private readonly camera = new THREE.Camera();

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.output = new THREE.WebGLRenderTarget(1, 1, {
      depthBuffer: false,
      stencilBuffer: false,
      colorSpace: THREE.NoColorSpace,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: true,
      // Three initializes render-target samplers once. Setting this only after
      // update returns would not apply it to the already-allocated GL texture.
      anisotropy: renderer.capabilities.getMaxAnisotropy(),
    });
    this.mesh.frustumCulled = false;
  }

  /** Submit the offscreen programs alongside lighting, before painting the
   *  plates. Blur uses one program for both axes; compile it only if needed. */
  async precompile(soften: boolean): Promise<void> {
    const previous = this.mesh.material;
    const ready: Promise<THREE.Object3D>[] = [];
    try {
      this.mesh.material = this.classify;
      ready.push(this.renderer.compileAsync(this.mesh, this.camera));
      if (soften && this.supportsBlur) {
        this.mesh.material = this.blur;
        ready.push(this.renderer.compileAsync(this.mesh, this.camera));
      }
    } finally {
      this.mesh.material = previous;
    }
    await Promise.all(ready);
  }

  /** Link the foil variant before the first classification pass fills it. */
  get texture(): THREE.Texture {
    return this.output.texture;
  }

  update(canvas: HTMLCanvasElement, blurPixels: number): THREE.Texture {
    // WebGL2 storage is immutable. A new bleed can change the plate dimensions.
    if (this.source && (this.output.width !== canvas.width || this.output.height !== canvas.height)) {
      this.source.dispose();
      this.source = null;
    }
    if (!this.source) {
      this.source = new THREE.CanvasTexture(canvas);
      this.source.flipY = true;
      this.source.colorSpace = THREE.NoColorSpace;
      this.source.minFilter = THREE.NearestFilter;
      this.source.magFilter = THREE.NearestFilter;
      this.source.generateMipmaps = false;
    } else if (this.source.image !== canvas) {
      this.source.image = canvas;
      this.source.needsUpdate = true;
    }
    this.output.setSize(canvas.width, canvas.height);
    this.classify.uniforms.mask.value = this.source;

    const target = this.renderer.getRenderTarget();
    const face = this.renderer.getActiveCubeFace();
    const mip = this.renderer.getActiveMipmapLevel();
    const autoClear = this.renderer.autoClear;
    const xr = this.renderer.xr.enabled;
    const shadows = this.renderer.shadowMap.enabled;
    try {
      this.renderer.autoClear = false;
      this.renderer.xr.enabled = false;
      this.renderer.shadowMap.enabled = false;
      const blur = this.supportsBlur && blurPixels > 0;
      // The horizontal pass reads LOD 0 for small radii. Only downsample
      // the intermediate for wider kernels; always mip the final output.
      this.output.texture.mipmapsAutoUpdate = !blur || blurPixels > MAX_SIGMA;
      this.draw(this.classify, this.output);
      if (blur) this.soften(blurPixels);
      return this.output.texture;
    } finally {
      this.output.texture.mipmapsAutoUpdate = true;
      // setRenderTarget restores the target's viewport/scissor (or the default
      // framebuffer's saved values). Global viewport/scissor and clear state
      // are never changed by this pass, nor are output color/tone settings.
      this.renderer.setRenderTarget(target, face, mip);
      this.renderer.autoClear = autoClear;
      this.renderer.xr.enabled = xr;
      this.renderer.shadowMap.enabled = shadows;
    }
  }

  private draw(shader: THREE.RawShaderMaterial, target: THREE.WebGLRenderTarget): void {
    this.mesh.material = shader;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.mesh, this.camera);
  }

  private setKernel(sigma: number): void {
    const radius = Math.min(MAX_RADIUS, Math.ceil(sigma * 3));
    this.weights[0] = 1;
    let total = 1;
    for (let i = 1; i <= radius; i++) {
      const weight = Math.exp(-0.5 * (i / sigma) ** 2);
      this.weights[i] = weight;
      total += 2 * weight;
    }
    for (let i = 0; i <= radius; i++) this.weights[i] /= total;
    this.blur.uniforms.radius.value = radius;
  }

  private soften(sigma: number): void {
    // Downsample only after classification, via its mip chain. This bounds the
    // shader at 49 samples/axis even at the largest edge-softness setting.
    const lod = Math.max(0, Math.ceil(Math.log2(sigma / MAX_SIGMA)));
    const scale = 2 ** lod;
    const width = Math.max(1, Math.floor(this.output.width / scale));
    const height = Math.max(1, Math.floor(this.output.height / scale));
    if (!this.scratch) {
      this.scratch = new THREE.WebGLRenderTarget(width, height, {
        depthBuffer: false,
        stencilBuffer: false,
        colorSpace: THREE.NoColorSpace,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
      });
    }
    this.scratch.setSize(width, height);

    const uniforms = this.blur.uniforms;
    uniforms.mask.value = this.output.texture;
    uniforms.texelStep.value.set(1 / width, 0);
    uniforms.sourceLod.value = lod;
    uniforms.unpremultiply.value = false;
    this.setKernel(sigma * width / this.output.width);
    this.draw(this.blur, this.scratch);

    // Reuse the full-sized classified target as the final result. There is no
    // second full-resolution classified copy retained while blur is active.
    uniforms.mask.value = this.scratch.texture;
    uniforms.texelStep.value.set(0, 1 / height);
    uniforms.sourceLod.value = 0;
    uniforms.unpremultiply.value = true;
    this.setKernel(sigma * height / this.output.height);
    this.output.texture.mipmapsAutoUpdate = true;
    this.draw(this.blur, this.output);
  }

  dispose(): void {
    this.source?.dispose();
    this.source = null;
    this.classify.uniforms.mask.value = null;
    this.blur.uniforms.mask.value = null;
    this.output.dispose();
    this.scratch?.dispose();
    this.classify.dispose();
    this.blur.dispose();
    this.geometry.dispose();
  }
}
