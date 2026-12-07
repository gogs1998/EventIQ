/**
 * The live face-off's renderer: the camera picture and the hologram drawn
 * together, by us, in one WebGL canvas. Browser only.
 *
 * The camera frame is not a <video> with a transparent canvas floated over
 * it. It is a texture, uploaded at the moment the frame arrives and drawn
 * only with the pose measured from that same frame, so the picture and the
 * fighters can never disagree about where the card is. Owning the picture is
 * also what lets the room's lights go down: the frame is graded dark and cool
 * on lock-on, light is projected onto the real table through the code's
 * plane, and the hologram blooms the way light does rather than the way a
 * sticker does.
 *
 *   1. the scene, into a smaller multisampled target
 *   2. bloom: three halving steps of the scene's bright parts, added back up
 *   3. one full-screen pass: the frame (or the virtual table), graded, with
 *      the table light painted through the code's plane, then the scene and
 *      its bloom over it, shaken on impacts
 */
import * as THREE from "three";
import { OCTAGON_RADIUS } from "@/lib/hologram";

const fullscreenVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const downFragment = /* glsl */ `
  uniform sampler2D tSrc;
  // One bad pixel (a NaN, or light added past what half floats hold) would
  // otherwise be blurred by the bloom into a white disc the size of a thumb.
  vec3 safe(vec3 c) {
    if (!(c.r >= 0.0 && c.g >= 0.0 && c.b >= 0.0)) return vec3(0.0);
    return min(c, vec3(16.0));
  }
  uniform vec2 texel;
  uniform float threshold;
  varying vec2 vUv;
  void main() {
    vec3 c = safe(texture2D(tSrc, vUv).rgb) * 4.0;
    c += safe(texture2D(tSrc, vUv + texel * vec2(1.0, 1.0)).rgb);
    c += safe(texture2D(tSrc, vUv + texel * vec2(-1.0, 1.0)).rgb);
    c += safe(texture2D(tSrc, vUv + texel * vec2(1.0, -1.0)).rgb);
    c += safe(texture2D(tSrc, vUv + texel * vec2(-1.0, -1.0)).rgb);
    c /= 8.0;
    if (threshold > 0.0) {
      float peak = max(c.r, max(c.g, c.b));
      c *= smoothstep(threshold, threshold + 0.45, peak);
    }
    gl_FragColor = vec4(c, 1.0);
  }
`;

const upFragment = /* glsl */ `
  uniform sampler2D tSrc;
  uniform sampler2D tAdd;
  uniform vec2 texel;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
    c += texture2D(tSrc, vUv + texel * vec2(1.0, 0.0)).rgb * 2.0;
    c += texture2D(tSrc, vUv + texel * vec2(-1.0, 0.0)).rgb * 2.0;
    c += texture2D(tSrc, vUv + texel * vec2(0.0, 1.0)).rgb * 2.0;
    c += texture2D(tSrc, vUv + texel * vec2(0.0, -1.0)).rgb * 2.0;
    c += texture2D(tSrc, vUv + texel * vec2(1.0, 1.0)).rgb;
    c += texture2D(tSrc, vUv + texel * vec2(-1.0, 1.0)).rgb;
    c += texture2D(tSrc, vUv + texel * vec2(1.0, -1.0)).rgb;
    c += texture2D(tSrc, vUv + texel * vec2(-1.0, -1.0)).rgb;
    gl_FragColor = vec4(c / 16.0 + texture2D(tAdd, vUv).rgb, 1.0);
  }
`;

const compositeFragment = /* glsl */ `
  uniform sampler2D tVideo;
  uniform float hasVideo;
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform sampler2D tArt;
  uniform mat3 planeFromClip;
  uniform vec2 resolution;
  uniform vec2 shake;
  uniform float chroma;
  uniform float bloomStrength;
  uniform float time;
  uniform float lights;
  uniform float brackets;
  uniform float scan;
  uniform float lens;
  uniform float iris;
  uniform float title;
  uniform float sponsor;
  uniform vec3 poolRed;
  uniform vec3 poolBlue;
  uniform float poolCentre;
  uniform vec2 shadows;
  uniform float shadowStrength;
  uniform vec3 redColour;
  uniform vec3 blueColour;
  uniform vec3 gold;
  uniform float artHalf;
  uniform float grid;
  uniform float present;
  varying vec2 vUv;

  const float OCT = ${OCTAGON_RADIUS.toFixed(3)} * 0.9238795;

  float octagon(vec2 p, float r) {
    const vec3 k = vec3(-0.9238795325, 0.3826834323, 0.4142135623);
    p = abs(p);
    p -= 2.0 * min(dot(vec2(k.x, k.y), p), 0.0) * vec2(k.x, k.y);
    p -= 2.0 * min(dot(vec2(-k.x, k.y), p), 0.0) * vec2(-k.x, k.y);
    p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
    return length(p) * sign(p.y);
  }

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }

  // The on-screen stage's table: dark wood under a lamp, with the show's card
  // and a code on it, so the entrance has something to lock on to.
  vec3 virtualTable(vec2 p, bool onPlane) {
    if (!onPlane) return vec3(0.0);
    float grain = noise(vec2(p.x * 1.4, p.y * 26.0)) * 0.5 + noise(vec2(p.x * 3.0, p.y * 70.0)) * 0.25;
    vec3 wood = mix(vec3(0.16, 0.10, 0.065), vec3(0.24, 0.16, 0.10), grain);
    float lamp = exp(-dot(p, p) * 0.05);
    vec3 c = wood * (0.35 + 0.9 * lamp);
    // The card: a little wider than the code, and longer towards the viewer.
    vec2 card = abs(p - vec2(0.0, 0.25)) - vec2(0.82, 1.15);
    float onCard = 1.0 - smoothstep(-0.01, 0.01, max(card.x, card.y));
    c = mix(c, vec3(0.42, 0.42, 0.44) * (0.5 + 0.6 * lamp), onCard);
    if (abs(p.x) < 0.5 && abs(p.y) < 0.5) {
      vec2 cell = floor((vec2(p.x, -p.y) + 0.5) * 25.0);
      float module = step(0.55, hash(cell));
      bool left = cell.x < 8.0;
      bool top = cell.y < 8.0;
      bool right = cell.x > 16.0;
      bool bottom = cell.y > 16.0;
      if ((left && top) || (right && top) || (left && bottom)) {
        vec2 local = vec2(left ? cell.x : 24.0 - cell.x, top ? cell.y : 24.0 - cell.y);
        float ring = max(abs(local.x - 3.0), abs(local.y - 3.0));
        module = (ring == 3.0 || ring <= 1.0) ? 1.0 : 0.0;
      }
      c = mix(c, vec3(0.04), module);
    }
    return c;
  }

  // Light falling on the table: the canvas, its lines and lettering, and the
  // pools under each corner. Multiplied by what the table looks like, so the
  // grain shows through it.
  vec3 tableLight(vec2 p) {
    float d = octagon(p, OCT * max(iris, 0.0001));
    float inside = (1.0 - smoothstep(-0.03, 0.03, d)) * step(0.001, iris);
    vec2 artUv = vec2(0.5 + p.x / (2.0 * artHalf), 0.5 - p.y / (2.0 * artHalf));
    vec4 art = vec4(0.0);
    if (artUv.x > 0.0 && artUv.x < 1.0 && artUv.y > 0.0 && artUv.y < 1.0) art = texture2D(tArt, artUv);

    vec3 light = vec3(0.07, 0.09, 0.13) * inside;
    float edge = abs(octagon(p, OCT));
    light += gold * 0.85 * (1.0 - smoothstep(0.012, 0.05, edge)) * inside;
    light += gold * 0.25 * exp(-edge * 9.0) * inside;
    // The front of the iris as it opens.
    light += gold * 1.4 * exp(-abs(d) * 22.0) * step(0.001, iris) * (1.0 - iris);
    light += vec3(0.55, 0.62, 0.75) * art.r * inside;
    float write = smoothstep(p.x - 0.4, p.x + 0.4, (title * 2.0 - 1.0) * 3.0);
    light += vec3(0.95, 0.93, 0.88) * art.g * inside * write;
    light += gold * 1.1 * art.b * inside * sponsor;

    vec2 pr = p - poolRed.xy;
    vec2 pb = p - poolBlue.xy;
    light += redColour * poolRed.z * (exp(-dot(pr, pr) * 2.6) * 0.9 + exp(-dot(pr, pr) * 0.7) * 0.25);
    light += blueColour * poolBlue.z * (exp(-dot(pb, pb) * 2.6) * 0.9 + exp(-dot(pb, pb) * 0.7) * 0.25);
    light += vec3(1.0, 0.9, 0.7) * poolCentre * exp(-dot(p, p) * 2.5) * 0.3;
    return light;
  }

  void main() {
    vec2 uv = vUv + shake / resolution;
    vec2 ndc = uv * 2.0 - 1.0;
    vec3 q = planeFromClip * vec3(ndc, 1.0);
    bool onPlane = q.z > 0.0 && present > 0.0;
    vec2 p = q.xy / q.z;

    vec3 base = hasVideo > 0.5 ? texture2D(tVideo, uv).rgb : virtualTable(p, q.z > 0.0);
    float luma = dot(base, vec3(0.299, 0.587, 0.114));
    // The house lights down: cooler, flatter, and the highlights crushed hardest,
    // so a white card in the dark does not outshine the light falling on it.
    vec3 night = mix(vec3(luma), base, 0.5) * vec3(0.72, 0.84, 1.1) * 0.3 / (1.0 + luma * 1.6);
    vec2 v = vUv - 0.5;
    float vignette = 1.0 - dot(v, v) * 1.6 * lights;
    vec3 colour = mix(base, night, lights) * vignette;

    if (onPlane) {
      vec3 light = tableLight(p) * present;
      // Light lands on the table in proportion to how pale it is, up to a
      // point: a white card would otherwise flare into a blank slab.
      colour += min(base, vec3(0.3)) * light * 1.9 + light * 0.05;
      vec2 sr = (p - vec2(shadows.x, 0.0)) * vec2(1.3, 2.4);
      vec2 sb = (p - vec2(shadows.y, 0.0)) * vec2(1.3, 2.4);
      colour *= 1.0 - shadowStrength * 0.6 * (exp(-dot(sr, sr) * 3.0) + exp(-dot(sb, sb) * 3.0));

      // The projector lens over the code, once the room is dark: dark glass
      // with light welling up in it, and a shadow round it so the card it sits
      // on drops back into the table rather than standing out as a pale slab.
      float lensEdge = octagon(p, 0.78);
      colour *= 1.0 - 0.75 * lens * exp(-max(lensEdge, 0.0) * 3.5);
      float onLens = (1.0 - smoothstep(-0.01, 0.01, lensEdge)) * lens;
      vec2 artUv = vec2(0.5 + p.x / (2.0 * artHalf), 0.5 - p.y / (2.0 * artHalf));
      float initials = texture2D(tArt, artUv).a;
      float r = length(p);
      float ripple = 0.5 + 0.5 * sin(r * 40.0 - time * 3.0);
      vec3 glass = vec3(0.03, 0.035, 0.06) + vec3(1.0, 0.85, 0.55) * exp(-r * r * 9.0) * (0.35 + 0.1 * ripple);
      glass += gold * (0.9 * exp(-abs(lensEdge) * 45.0) + 0.45 * smoothstep(0.025, 0.0, abs(r - 0.56)) + 0.3 * smoothstep(0.018, 0.0, abs(r - 0.4)));
      glass += gold * 0.12 * step(0.5, fract(atan(p.y, p.x) * 3.8197 + time * 0.2)) * smoothstep(0.03, 0.0, abs(r - 0.66));
      glass += gold * initials * (0.85 + 0.15 * sin(time * 2.0));
      colour = mix(colour, glass, onLens);
      colour += gold * exp(-max(lensEdge, 0.0) * 14.0) * lens * 0.3 * step(0.0, lensEdge);

      // Lock-on: brackets clamping onto the code, and a scan line down it.
      float s = 0.5 + 0.06 + 0.25 * (1.0 - clamp(brackets, 0.0, 1.2));
      vec2 a = abs(p);
      float arm = 0.26;
      float w = 0.042;
      float lx = step(a.x, s + w) * step(s - w, a.x) * step(s - arm, a.y) * step(a.y, s + w);
      float ly = step(a.y, s + w) * step(s - w, a.y) * step(s - arm, a.x) * step(a.x, s + w);
      float bracket = max(lx, ly) * step(0.001, brackets) * (1.0 - lens * 0.85);
      colour += gold * bracket * 2.2;
      if (scan > 0.0 && scan < 1.0 && a.x < 0.52) {
        float front = 0.5 - scan;
        float line = exp(-abs(p.y - front) * 45.0);
        float trail = step(front, p.y) * step(p.y, 0.5) * exp(-(p.y - front) * 6.0);
        colour += gold * (line * 2.2 + trail * 0.45);
      }

      if (grid > 0.5) {
        vec2 g = abs(fract(p * 4.0 + 0.5) - 0.5) / fwidth(p * 4.0);
        float lineMask = 1.0 - min(min(g.x, g.y), 1.0);
        colour = mix(colour, vec3(0.1, 1.0, 0.3), lineMask * step(max(a.x, a.y), 1.5) * 0.8);
        vec2 e = abs(a - 0.5) / fwidth(p);
        float square = (1.0 - min(e.x, 1.0)) * step(a.y, 0.5) + (1.0 - min(e.y, 1.0)) * step(a.x, 0.5);
        colour = mix(colour, vec3(1.0, 0.1, 0.9), clamp(square, 0.0, 1.0));
      }
    }

    vec2 split = vec2(chroma / resolution.x, 0.0);
    vec4 scene = texture2D(tScene, uv);
    if (chroma > 0.0) {
      scene.r = texture2D(tScene, uv + split).r;
      scene.b = texture2D(tScene, uv - split).b;
    }
    if (!(scene.r >= 0.0 && scene.g >= 0.0 && scene.b >= 0.0 && scene.a >= 0.0)) scene = vec4(0.0);
    scene.rgb = min(scene.rgb, vec3(16.0));
    colour = colour * (1.0 - clamp(scene.a, 0.0, 1.0)) + scene.rgb;
    colour += texture2D(tBloom, uv).rgb * bloomStrength;
    // A soft shoulder so the brightest light rolls off rather than clipping flat.
    colour = colour / (1.0 + max(colour - 0.85, 0.0) * 0.9);
    gl_FragColor = vec4(colour, 1.0);
  }
`;

export type TableState = {
  lights: number;
  brackets: number;
  scan: number;
  lens: number;
  iris: number;
  title: number;
  sponsor: number;
  /** x, z and strength of each corner's pool. */
  poolRed: [number, number, number];
  poolBlue: [number, number, number];
  poolCentre: number;
  /** Where each bust stands along x, and how dark its shadow is. */
  shadows: [number, number];
  shadowStrength: number;
};

function target(width: number, height: number, type: THREE.TextureDataType, samples = 0, depth = false) {
  return new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
    type,
    samples,
    depthBuffer: depth,
    stencilBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
    colorSpace: THREE.NoColorSpace,
  });
}

export class Compositor {
  readonly renderer: THREE.WebGLRenderer;
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly down: THREE.ShaderMaterial;
  private readonly up: THREE.ShaderMaterial;
  readonly composite: THREE.ShaderMaterial;
  private readonly type: THREE.TextureDataType;
  private readonly samples: number;
  private sceneTarget: THREE.WebGLRenderTarget;
  private levels: THREE.WebGLRenderTarget[] = [];
  private ups: THREE.WebGLRenderTarget[] = [];
  private readonly clipFromPlane = new THREE.Matrix4();
  private readonly planeMatrix = new THREE.Matrix3();
  /** How much of the device's pixels the scene is drawn at: the type stays crisp, the fill stays cheap. */
  private readonly sceneScale: number;
  private readonly black: THREE.DataTexture;
  width = 1;
  height = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: false,
      antialias: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = true;
    const caps = this.renderer.capabilities;
    const halfFloat =
      caps.isWebGL2 &&
      (this.renderer.extensions.has("EXT_color_buffer_float") || this.renderer.extensions.has("EXT_color_buffer_half_float"));
    // Light adds up past white; a half-float target keeps it for the bloom.
    this.type = halfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.samples = caps.isWebGL2 ? 4 : 0;
    this.sceneScale = 0.75;
    this.sceneTarget = target(1, 1, this.type, this.samples, true);

    this.down = new THREE.ShaderMaterial({
      vertexShader: fullscreenVertex,
      fragmentShader: downFragment,
      uniforms: { tSrc: { value: null }, texel: { value: new THREE.Vector2() }, threshold: { value: 0 } },
      depthTest: false,
      depthWrite: false,
    });
    this.up = new THREE.ShaderMaterial({
      vertexShader: fullscreenVertex,
      fragmentShader: upFragment,
      uniforms: { tSrc: { value: null }, tAdd: { value: null }, texel: { value: new THREE.Vector2() } },
      depthTest: false,
      depthWrite: false,
    });
    const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    black.needsUpdate = true;
    this.black = black;
    this.composite = new THREE.ShaderMaterial({
      vertexShader: fullscreenVertex,
      fragmentShader: compositeFragment,
      extensions: { derivatives: true } as THREE.ShaderMaterial["extensions"],
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tVideo: { value: black },
        hasVideo: { value: 0 },
        tScene: { value: null },
        tBloom: { value: null },
        tArt: { value: black },
        planeFromClip: { value: new THREE.Matrix3() },
        resolution: { value: new THREE.Vector2(1, 1) },
        shake: { value: new THREE.Vector2() },
        chroma: { value: 0 },
        bloomStrength: { value: 0.9 },
        time: { value: 0 },
        lights: { value: 0 },
        brackets: { value: 0 },
        scan: { value: 0 },
        lens: { value: 0 },
        iris: { value: 0 },
        title: { value: 0 },
        sponsor: { value: 0 },
        poolRed: { value: new THREE.Vector3() },
        poolBlue: { value: new THREE.Vector3() },
        poolCentre: { value: 0 },
        shadows: { value: new THREE.Vector2() },
        shadowStrength: { value: 0 },
        redColour: { value: new THREE.Color("#ff3341") },
        blueColour: { value: new THREE.Color("#3a8dff") },
        gold: { value: new THREE.Color("#f0c04a") },
        artHalf: { value: 3.2 },
        grid: { value: 0 },
        present: { value: 0 },
      },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.composite);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  /** The canvas's CSS size. Pixels are capped so a cover-fitted camera picture does not spend the frame on fill. */
  resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    const pixels = width * height;
    const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(2_500_000 / Math.max(pixels, 1)));
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    const w = Math.round(width * ratio * this.sceneScale);
    const h = Math.round(height * ratio * this.sceneScale);
    this.sceneTarget.dispose();
    this.sceneTarget = target(w, h, this.type, this.samples, true);
    for (const t of [...this.levels, ...this.ups]) t.dispose();
    this.levels = [2, 4, 8].map((d) => target(Math.ceil(w / d), Math.ceil(h / d), this.type));
    this.ups = [2, 4].map((d) => target(Math.ceil(w / d), Math.ceil(h / d), this.type));
    this.composite.uniforms.resolution!.value.set(width, height);
  }

  /** A camera frame to draw underneath, "black" while the camera starts, or null for the virtual table. */
  setVideo(texture: THREE.Texture | "black" | null) {
    const u = this.composite.uniforms;
    u.tVideo!.value = texture === "black" ? this.black : (texture ?? u.tVideo!.value);
    u.hasVideo!.value = texture ? 1 : 0;
  }

  setArt(texture: THREE.Texture, half: number) {
    this.composite.uniforms.tArt!.value = texture;
    this.composite.uniforms.artHalf!.value = half;
  }

  setTable(state: TableState) {
    const u = this.composite.uniforms;
    u.lights!.value = state.lights;
    u.brackets!.value = state.brackets;
    u.scan!.value = state.scan;
    u.lens!.value = state.lens;
    u.iris!.value = state.iris;
    u.title!.value = state.title;
    u.sponsor!.value = state.sponsor;
    u.poolRed!.value.set(...state.poolRed);
    u.poolBlue!.value.set(...state.poolBlue);
    u.poolCentre!.value = state.poolCentre;
    u.shadows!.value.set(...state.shadows);
    u.shadowStrength!.value = state.shadowStrength;
  }

  setGrid(on: boolean) {
    this.composite.uniforms.grid!.value = on ? 1 : 0;
  }

  private pass(material: THREE.ShaderMaterial, out: THREE.WebGLRenderTarget | null) {
    this.quad.material = material;
    this.renderer.setRenderTarget(out);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  /**
   * Draws one frame. `stage` is the object whose local x–z plane is the card
   * (its world matrix already updated), `present` how much of the anchored
   * scene is there at all, and `shake` the impact in CSS pixels.
   */
  render(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    stage: THREE.Object3D,
    opts: { present: number; time: number; shake: { x: number; y: number }; chroma: number },
  ) {
    const renderer = this.renderer;
    const u = this.composite.uniforms;

    // The table's plane in clip space: stage (x, 0, z) → clip (x, y, w). Its
    // inverse takes each pixel back to the point on the card under it.
    this.clipFromPlane.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(stage.matrixWorld);
    const e = this.clipFromPlane.elements;
    // Columns x and z, and the translation; rows x, y and w.
    this.planeMatrix.set(e[0]!, e[8]!, e[12]!, e[1]!, e[9]!, e[13]!, e[3]!, e[11]!, e[15]!);
    const invertible = Math.abs(this.planeMatrix.determinant()) > 1e-12;
    if (invertible) u.planeFromClip!.value.copy(this.planeMatrix).invert();
    u.present!.value = invertible ? opts.present : 0;
    u.time!.value = opts.time;
    u.shake!.value.set(opts.shake.x, -opts.shake.y);
    u.chroma!.value = opts.chroma;

    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.sceneTarget);
    renderer.clear();
    renderer.render(scene, camera);

    const [l1, l2, l3] = this.levels as [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
    const [u1, u2] = this.ups as [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
    const down = this.down.uniforms;
    let source: THREE.WebGLRenderTarget = this.sceneTarget;
    for (const [i, level] of [l1, l2, l3].entries()) {
      down.tSrc!.value = source.texture;
      down.texel!.value.set(1 / source.width, 1 / source.height);
      // Photographs top out at white; only light that has added up past it blooms.
      down.threshold!.value = i === 0 ? (this.type === THREE.HalfFloatType ? 0.95 : 0.8) : 0;
      this.pass(this.down, level);
      source = level;
    }
    const up = this.up.uniforms;
    up.tSrc!.value = l3.texture;
    up.tAdd!.value = l2.texture;
    up.texel!.value.set(1 / l3.width, 1 / l3.height);
    this.pass(this.up, u2);
    up.tSrc!.value = u2.texture;
    up.tAdd!.value = l1.texture;
    up.texel!.value.set(1 / u2.width, 1 / u2.height);
    this.pass(this.up, u1);

    u.tScene!.value = this.sceneTarget.texture;
    u.tBloom!.value = u1.texture;
    this.pass(this.composite, null);
  }

  dispose() {
    this.sceneTarget.dispose();
    for (const t of [...this.levels, ...this.ups]) t.dispose();
    this.down.dispose();
    this.up.dispose();
    this.composite.dispose();
    this.quad.geometry.dispose();
    this.renderer.dispose();
  }
}
