/**
 * The hologram arena standing on the show's QR code. Browser only.
 *
 * Everything sits in a stage whose y axis is the card's normal and whose unit
 * is the code's width (lib/hologram.ts has the layout and the timing), so it
 * is the same arena on a table card, a poster or a phone screen. The camera
 * never moves: each frame the stage is given the code's pose for the camera
 * frame being drawn, and the compositor (compositor.ts) draws that frame,
 * the light this scene throws onto the table, the scene and its bloom.
 *
 * All colours pass through untouched, so a corner red here is the corner red
 * on the rest of the site.
 */
import * as THREE from "three";
import { buildBust, type Bust } from "@/components/face-off/bust";
import { appFonts } from "@/components/face-off/canvas";
import { Compositor } from "@/components/face-off/compositor";
import type { Figure } from "@/components/face-off/figure";
import {
  ART_HALF,
  COLOURS,
  namePlate,
  storyCard,
  surnameWall,
  tableArt,
  tapePanel,
  versusMark,
  type Fonts,
  type TapeLayout,
} from "@/components/face-off/panels";
import type { FaceOffBout } from "@/lib/face-off";
import { FIGURE_APART_M, FIGURE_HEIGHT, FIGURE_OPEN, figureClipAt, figuresFor } from "@/lib/figures";
import {
  arenaAt,
  arenaScale,
  BUST_HEIGHT,
  cornerX,
  glitchAt,
  idleMotion,
  octagon,
  OCTAGON_RADIUS,
  shakeAt,
  tapeRow,
  TURN_IN,
  type Arena,
} from "@/lib/hologram";
import type { Corner } from "@/lib/types";

const CORNER = {
  red: new THREE.Color(COLOURS.red),
  blue: new THREE.Color(COLOURS.blue),
} as const;
const GOLD = new THREE.Color(COLOURS.gold);

const FENCE_HEIGHT = 0.85;
const SPOT_HEIGHT = 4.8;
const MAX_TAPE_ROWS = 3;
/** Each surname's wall: narrow enough, and near enough the middle, that neither runs off a phone held upright. */
const WALL_WIDTH = 1.62;
const WALL_X = 0.86;

export type FrameResult = { arena: Arena; seconds: number; running: boolean };
export type ArenaPick = Corner | "versus" | null;

/** Light that adds to what is behind it and never darkens it, nor eats the camera picture. */
function additive(material: THREE.ShaderMaterial) {
  material.transparent = true;
  material.depthWrite = false;
  material.blending = THREE.CustomBlending;
  material.blendEquation = THREE.AddEquation;
  material.blendSrc = THREE.SrcAlphaFactor;
  material.blendDst = THREE.OneFactor;
  material.blendSrcAlpha = THREE.ZeroFactor;
  material.blendDstAlpha = THREE.OneFactor;
  return material;
}

const basicVertex = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const postFragment = /* glsl */ `
  uniform vec3 colour;
  uniform float strength;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float facing = abs(dot(normalize(vNormal), normalize(vView)));
    float core = pow(facing, 3.0);
    float fade = mix(0.35, 1.0, vUv.y) * smoothstep(0.0, 0.04, vUv.y);
    float cap = exp(-(1.0 - vUv.y) * 30.0) * 1.5;
    gl_FragColor = vec4(colour * (1.6 + cap), (core * fade + cap) * strength);
  }
`;

const fenceFragment = /* glsl */ `
  uniform float strength;
  uniform float rise;
  uniform float time;
  uniform float span;
  uniform float angle;
  uniform float sweep;
  uniform vec3 gold;
  varying vec2 vUv;
  void main() {
    if (vUv.y > rise) discard;
    vec2 g = vec2(vUv.x * span, vUv.y * ${FENCE_HEIGHT.toFixed(2)}) * 9.0;
    float d1 = abs(fract(g.x + g.y) - 0.5);
    float d2 = abs(fract(g.x - g.y) - 0.5);
    float d = min(d1, d2);
    float line = 1.0 - smoothstep(0.0, fwidth(g.x + g.y) * 1.2 + 1e-4, d);
    float fade = pow(1.0 - vUv.y, 1.7);
    float rail = exp(-(rise - vUv.y) * 70.0) + exp(-vUv.y * 50.0) * 0.6;
    float a = angle + (vUv.x - 0.5) * 0.785;
    float diff = mod(a - sweep + 3.14159, 6.28318) - 3.14159;
    float highlight = exp(-diff * diff * 10.0);
    vec3 cool = vec3(0.55, 0.7, 1.0);
    vec3 colour = mix(cool, gold * 1.4, highlight);
    float alpha = line * fade * (0.16 + highlight * 0.7) + rail * (0.45 + highlight * 0.6);
    gl_FragColor = vec4(colour, alpha * strength);
  }
`;

const coneFragment = /* glsl */ `
  uniform vec3 colour;
  uniform float strength;
  uniform float time;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float facing = abs(dot(normalize(vNormal), normalize(vView)));
    float body = pow(facing, 2.2);
    // Brighter near the lamp, thinning out towards the floor, with haze drifting through.
    float along = vUv.y;
    float haze = 0.75 + 0.25 * sin(along * 14.0 - time * 0.8 + vUv.x * 40.0);
    float a = body * mix(0.25, 1.0, along) * smoothstep(0.0, 0.25, along) * haze;
    a *= smoothstep(1.0, 0.92, along);
    gl_FragColor = vec4(colour, a * strength);
  }
`;

const beamFragment = /* glsl */ `
  uniform vec3 colour;
  uniform float strength;
  uniform float time;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float facing = abs(dot(normalize(vNormal), normalize(vView)));
    float streak = 0.6 + 0.4 * sin(vUv.x * 60.0 + time * 0.7) * sin(vUv.x * 23.0 - time * 0.4);
    float scan = 0.7 + 0.3 * step(0.5, fract(vUv.y * 24.0 - time * 1.2));
    float a = pow(facing, 1.6) * pow(1.0 - vUv.y, 1.8) * streak * scan;
    gl_FragColor = vec4(colour, a * strength);
  }
`;

const ringFragment = /* glsl */ `
  uniform vec3 colour;
  uniform float strength;
  uniform float time;
  uniform float phase;
  varying vec2 vUv;
  void main() {
    // RingGeometry's uv runs across the ring's square; the radius is what matters.
    float r = length(vUv - 0.5) * 2.0;
    float band = exp(-abs(r - 0.93) * 60.0) * 1.4 + exp(-abs(r - 0.78) * 90.0) * 0.6;
    float a = atan(vUv.y - 0.5, vUv.x - 0.5);
    float ticks = step(0.7, fract(a * 6.0 / 3.14159 + time * 0.15)) * exp(-abs(r - 0.86) * 40.0) * 0.6;
    float pulse = 0.8 + 0.2 * sin(time * 2.2 + phase);
    gl_FragColor = vec4(colour * 1.4, (band + ticks) * pulse * strength);
  }
`;

const curtainFragment = /* glsl */ `
  uniform vec3 colour;
  uniform float strength;
  uniform float time;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float facing = abs(dot(normalize(vNormal), normalize(vView)));
    float streak = 0.5 + 0.5 * sin(vUv.x * 90.0 + sin(vUv.x * 13.0) * 3.0);
    float rise = step(0.55, fract(vUv.y * 5.0 - time * 0.9));
    float a = pow(1.0 - vUv.y, 2.4) * (0.35 + 0.65 * streak) * (0.6 + 0.4 * rise) * (0.4 + 0.6 * (1.0 - facing));
    gl_FragColor = vec4(colour * 1.3, a * strength);
  }
`;

const textVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const wallFragment = /* glsl */ `
  uniform sampler2D map;
  uniform float strength;
  uniform float time;
  uniform float flash;
  varying vec2 vUv;
  void main() {
    vec4 c = texture2D(map, vUv);
    float flicker = 0.92 + 0.08 * sin(time * 31.0 + vUv.y * 4.0) * sin(time * 7.0);
    vec3 colour = c.rgb * (1.0 + flash * 1.5) * flicker;
    gl_FragColor = vec4(colour, c.a * strength);
  }
`;

const plateFragment = /* glsl */ `
  uniform sampler2D map;
  uniform float reveal;
  uniform float fromRight;
  uniform float time;
  varying vec2 vUv;
  void main() {
    float x = fromRight > 0.5 ? 1.0 - vUv.x : vUv.x;
    if (x > reveal * 1.2) discard;
    vec4 c = texture2D(map, vUv);
    float edge = exp(-abs(x - reveal * 1.2) * 40.0) * step(reveal, 0.999);
    c.rgb += vec3(0.9, 0.95, 1.0) * edge;
    c.a = max(c.a, edge * 0.8);
    c.rgb *= 0.97 + 0.03 * sin(time * 40.0 + vUv.y * 300.0);
    gl_FragColor = c;
  }
`;

const tapeFragment = /* glsl */ `
  uniform sampler2D map;
  uniform float reveal;
  uniform float rows;
  uniform float rowTop[${MAX_TAPE_ROWS}];
  uniform float rowBottom[${MAX_TAPE_ROWS}];
  uniform float rowBar[${MAX_TAPE_ROWS}];
  uniform float rowReveal[${MAX_TAPE_ROWS}];
  uniform float time;
  varying vec2 vUv;
  void main() {
    float y = 1.0 - vUv.y;
    if (abs(y - 0.5) > reveal * 0.5) discard;
    vec2 uv = vUv;
    float shown = 1.0;
    float flash = 0.0;
    for (int i = 0; i < ${MAX_TAPE_ROWS}; i++) {
      if (float(i) >= rows) break;
      if (y >= rowTop[i] && y < rowBottom[i]) {
        float r = rowReveal[i];
        // The numbers slide in from their corner; the bars grow out from the middle.
        float side = vUv.x < 0.5 ? -1.0 : 1.0;
        uv.x = 0.5 + (vUv.x - 0.5) / max(r, 0.001) * (0.75 + 0.25 * r);
        if (abs(y - rowBar[i]) < 0.03) {
          uv.x = vUv.x;
          shown = step(abs(vUv.x - 0.5), r * 0.5);
        } else {
          shown = r;
        }
        flash = exp(-abs(r - 0.5) * 8.0) * (1.0 - r) * 2.0;
        if (uv.x < 0.0 || uv.x > 1.0) shown = 0.0;
      }
    }
    vec4 c = texture2D(map, uv);
    vec4 frame = texture2D(map, vUv);
    // The glass and its border are there from the start; only the type waits.
    c = mix(vec4(frame.rgb * 0.0 + vec3(0.03, 0.035, 0.05), frame.a), c, shown);
    c.rgb += vec3(1.0, 0.9, 0.6) * flash * 0.25;
    float edge = exp(-abs(abs(y - 0.5) - reveal * 0.5) * 80.0) * step(reveal, 0.999);
    c.rgb += vec3(1.0, 0.85, 0.4) * edge;
    c.a = max(c.a, edge);
    gl_FragColor = c;
  }
`;

const spriteFragment = /* glsl */ `
  uniform vec3 colour;
  uniform float strength;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv - 0.5;
    float a = exp(-dot(p, p) * 14.0);
    gl_FragColor = vec4(colour, a * strength);
  }
`;

const versusFragment = /* glsl */ `
  uniform sampler2D map;
  uniform float strength;
  uniform float time;
  varying vec2 vUv;
  void main() {
    vec4 c = texture2D(map, vUv);
    float flicker = 0.93 + 0.07 * sin(time * 23.0) * sin(time * 5.3);
    gl_FragColor = vec4(c.rgb * 1.15 * flicker, c.a * strength);
  }
`;

const particleVertex = /* glsl */ `
  attribute vec3 seed;
  uniform float time;
  uniform float pointScale;
  uniform float kind;
  uniform vec3 centre;
  uniform float spread;
  uniform float rise;
  varying float vAlpha;
  void main() {
    vec3 p;
    float alpha;
    float size;
    if (kind < 0.5) {
      // Rising from a plinth into the dissolving body.
      float t = fract(seed.x + time * (0.12 + seed.y * 0.18));
      float r = mix(0.62, 0.18, t) * spread;
      float a = seed.z * 6.2831 + t * 2.0;
      p = centre + vec3(cos(a) * r, t * rise, sin(a) * r * 0.7);
      alpha = sin(3.14159 * t) * (0.5 + 0.5 * seed.y);
      size = 0.022 + 0.02 * seed.y;
    } else {
      // Haze turning slowly in a spotlight.
      float t = fract(seed.x + time * 0.02);
      float h = seed.y;
      float a = seed.z * 6.2831 + time * 0.05;
      float r = sqrt(fract(seed.x * 7.13)) * mix(0.12, 0.9, 1.0 - h) * spread;
      p = centre + vec3(cos(a) * r, h * rise, sin(a) * r);
      alpha = 0.35 * sin(3.14159 * fract(t + seed.z));
      size = 0.018 + 0.014 * fract(seed.z * 3.7);
    }
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    // Never a blot across the lens: capped in size, and gone before it gets close.
    gl_PointSize = clamp(size * pointScale / max(-mv.z, 0.05), 1.0, 18.0);
    vAlpha = alpha * smoothstep(1.5, 3.0, -mv.z / max(length(modelViewMatrix[0].xyz), 0.001));
  }
`;

const particleFragment = /* glsl */ `
  uniform vec3 colour;
  uniform float strength;
  varying float vAlpha;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float a = exp(-dot(p, p) * 18.0);
    gl_FragColor = vec4(colour * 1.5, a * vAlpha * strength);
  }
`;

function shader(fragment: string, uniforms: Record<string, THREE.IUniform>, vertex = basicVertex) {
  return new THREE.ShaderMaterial({ vertexShader: vertex, fragmentShader: fragment, uniforms });
}

function seeds(count: number): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const seed = new Float32Array(count * 3);
  let s = 12345;
  const random = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  for (let i = 0; i < seed.length; i++) seed[i] = random();
  geometry.setAttribute("seed", new THREE.BufferAttribute(seed, 3));
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  // Positions are worked out on the GPU; never cull them on the empty box.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 100);
  return geometry;
}

function particles(count: number, kind: 0 | 1, colour: THREE.Color) {
  const material = additive(
    new THREE.ShaderMaterial({
      vertexShader: particleVertex,
      fragmentShader: particleFragment,
      uniforms: {
        time: { value: 0 },
        pointScale: { value: 500 },
        kind: { value: kind },
        centre: { value: new THREE.Vector3() },
        spread: { value: 1 },
        rise: { value: 1 },
        colour: { value: colour },
        strength: { value: 0 },
      },
    }),
  );
  const points = new THREE.Points(seeds(count), material);
  points.frustumCulled = false;
  points.renderOrder = 8;
  return points;
}

function dispose(object: THREE.Object3D) {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) {
      const uniforms = (material as THREE.ShaderMaterial).uniforms;
      if (uniforms?.map?.value instanceof THREE.Texture) uniforms.map.value.dispose();
      material.dispose();
    }
  });
}

type Corners<T> = Record<Corner, T>;

type Cast = {
  group: THREE.Group;
  /** Busts, or figures where both corners have one made: never one of each. */
  busts: Corners<Bust> | null;
  figures: Corners<Figure> | null;
  walls: Corners<THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>>;
  plates: Corners<THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>>;
  tape: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null;
  layout: TapeLayout | null;
  stories: Corners<THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>>;
  art: THREE.Texture;
  sponsor: boolean;
};

export class QrScene {
  private readonly compositor: Compositor;
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.05, 400);
  private readonly anchor = new THREE.Group();
  private readonly stage = new THREE.Group();
  private readonly fixtures = new THREE.Group();
  private readonly posts: { mesh: THREE.Mesh; material: THREE.ShaderMaterial; at: THREE.Vector2 }[] = [];
  private readonly fences: { mesh: THREE.Mesh; material: THREE.ShaderMaterial; normal: THREE.Vector2 }[] = [];
  private readonly spots: Corners<{ group: THREE.Group; material: THREE.ShaderMaterial; haze: THREE.Points }>;
  private readonly beam: THREE.ShaderMaterial;
  private readonly rings: Corners<{ mesh: THREE.Mesh; material: THREE.ShaderMaterial }>;
  private readonly curtains: Corners<{ mesh: THREE.Mesh; material: THREE.ShaderMaterial }>;
  private readonly risers: Corners<THREE.Points>;
  private readonly glows: Corners<{ mesh: THREE.Mesh; material: THREE.ShaderMaterial }>;
  private readonly versus: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly versusGlow: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private cast: Cast | null = null;
  private fonts: Promise<Fonts> | null = null;
  private entranceStart: number | null = null;
  private pendingEntrance = false;
  /** Screen width over picture height in camera mode; null on the on-screen stage, which is built at full size. */
  private fit: number | null = null;
  private frozen: number | null = null;
  private readonly reducedMotion: boolean;
  private tape: { video: HTMLVideoElement; mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>; shown: number; want: boolean } | null = null;
  private readonly inverse = new THREE.Matrix4();
  private readonly eye = new THREE.Vector3();
  private readonly eyeFlat = new THREE.Vector2();
  private readonly spotTarget = new THREE.Vector3();
  private readonly down = new THREE.Vector3(0, -1, 0);
  private readonly buffer = new THREE.Vector2();
  private loading = 0;
  private selected: Corner | null = null;
  private readonly focus: Corners<number> = { red: 0, blue: 0 };
  private lastNow = 0;
  private readonly raycaster = new THREE.Raycaster();
  /** What lights a figure as a body: the busts are their own light and ignore these. */
  private readonly lights = new THREE.Group();
  private readonly hip = new THREE.Vector3();
  private readonly rim = new THREE.Vector3();
  private readonly normalMatrix = new THREE.Matrix3();
  private readonly flip = new THREE.Matrix4().makeScale(1, -1, 1);

  constructor(canvas: HTMLCanvasElement) {
    this.compositor = new Compositor(canvas);
    this.renderer = this.compositor.renderer;
    this.reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.anchor.matrixAutoUpdate = false;
    this.anchor.visible = false;
    // The stage's y is the card's normal (the code's z): upright in the stage
    // is perpendicular to the card.
    this.stage.rotation.x = Math.PI / 2;
    this.anchor.add(this.stage);
    this.scene.add(this.anchor);
    this.stage.add(this.fixtures);

    // An arena's rig for the figures: a warm key from above and in front, a
    // cooler one straight down, and enough fill that a shadow is skin, not a hole.
    const key = new THREE.DirectionalLight(0xfff0dc, 4.0);
    key.position.set(0.4, 5, 3.2);
    const top = new THREE.DirectionalLight(0xdfe8ff, 1.5);
    top.position.set(0, 6, -0.8);
    const fill = new THREE.AmbientLight(0xffe2d2, 0.75);
    this.lights.add(key, key.target, top, top.target, fill);
    this.lights.visible = false;
    this.stage.add(this.lights);

    // Eight posts of light at the octagon's corners, and the fence between them.
    const corners = octagon(OCTAGON_RADIUS);
    for (const corner of corners) {
      const geometry = new THREE.CylinderGeometry(0.022, 0.03, 1, 10, 1, true);
      geometry.translate(0, 0.5, 0);
      const material = additive(shader(postFragment, { colour: { value: new THREE.Color(1, 0.9, 0.7) }, strength: { value: 0 } }));
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(corner.x, 0, corner.z);
      mesh.renderOrder = 3;
      this.posts.push({ mesh, material, at: new THREE.Vector2(corner.x, corner.z).normalize() });
      this.fixtures.add(mesh);
    }
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % corners.length]!;
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      const geometry = new THREE.PlaneGeometry(length, FENCE_HEIGHT);
      geometry.translate(0, FENCE_HEIGHT / 2, 0);
      const material = additive(
        shader(fenceFragment, {
          strength: { value: 0 },
          rise: { value: 0 },
          time: { value: 0 },
          span: { value: length },
          angle: { value: Math.atan2((a.z + b.z) / 2, (a.x + b.x) / 2) },
          sweep: { value: 0 },
          gold: { value: GOLD },
        }),
      );
      material.side = THREE.DoubleSide;
      material.extensions = { derivatives: true } as THREE.ShaderMaterial["extensions"];
      const mesh = new THREE.Mesh(geometry, material);
      const mx = (a.x + b.x) / 2;
      const mz = (a.z + b.z) / 2;
      mesh.position.set(mx, 0, mz);
      mesh.rotation.y = Math.atan2(mx, mz);
      mesh.renderOrder = 2;
      this.fences.push({ mesh, material, normal: new THREE.Vector2(mx, mz).normalize() });
      this.fixtures.add(mesh);
    });

    const spot = () => {
      const length = SPOT_HEIGHT * 1.15;
      const geometry = new THREE.CylinderGeometry(0.05, 0.95, length, 40, 1, true);
      geometry.translate(0, -length / 2, 0);
      const material = additive(
        shader(coneFragment, { colour: { value: new THREE.Color(1, 0.95, 0.86) }, strength: { value: 0 }, time: { value: 0 } }),
      );
      const cone = new THREE.Mesh(geometry, material);
      cone.renderOrder = 1;
      const group = new THREE.Group();
      group.add(cone);
      const haze = particles(60, 1, new THREE.Color(1, 0.94, 0.85));
      this.fixtures.add(group, haze);
      return { group, material, haze };
    };
    this.spots = { red: spot(), blue: spot() };

    const beamGeometry = new THREE.CylinderGeometry(0.42, 0.85, 2.8, 40, 1, true);
    beamGeometry.translate(0, 1.4, 0);
    this.beam = additive(shader(beamFragment, { colour: { value: new THREE.Color(1, 0.88, 0.6) }, strength: { value: 0 }, time: { value: 0 } }));
    const beam = new THREE.Mesh(beamGeometry, this.beam);
    beam.renderOrder = 1;
    this.fixtures.add(beam);

    const ring = (corner: Corner) => {
      const geometry = new THREE.PlaneGeometry(1.5, 1.5);
      const material = additive(shader(ringFragment, { colour: { value: CORNER[corner] }, strength: { value: 0 }, time: { value: 0 }, phase: { value: corner === "red" ? 0 : 2 } }));
      const mesh = new THREE.Mesh(geometry, material);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.01;
      mesh.renderOrder = 2;
      this.fixtures.add(mesh);
      return { mesh, material };
    };
    this.rings = { red: ring("red"), blue: ring("blue") };

    const curtain = (corner: Corner) => {
      const geometry = new THREE.CylinderGeometry(0.62, 0.68, 0.55, 48, 1, true);
      geometry.translate(0, 0.275, 0);
      const material = additive(shader(curtainFragment, { colour: { value: CORNER[corner] }, strength: { value: 0 }, time: { value: 0 } }));
      material.side = THREE.DoubleSide;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = 4;
      this.fixtures.add(mesh);
      return { mesh, material };
    };
    this.curtains = { red: curtain("red"), blue: curtain("blue") };

    this.risers = {
      red: particles(90, 0, CORNER.red.clone().lerp(new THREE.Color(1, 1, 1), 0.35)),
      blue: particles(90, 0, CORNER.blue.clone().lerp(new THREE.Color(1, 1, 1), 0.35)),
    };
    this.fixtures.add(this.risers.red, this.risers.blue);

    const glow = (corner: Corner) => {
      const geometry = new THREE.PlaneGeometry(2.6, 3.0);
      geometry.translate(0, 1.3, 0);
      const material = additive(shader(spriteFragment, { colour: { value: CORNER[corner] }, strength: { value: 0 } }, textVertex));
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = 0;
      this.fixtures.add(mesh);
      return { mesh, material };
    };
    this.glows = { red: glow("red"), blue: glow("blue") };

    this.versus = new THREE.Mesh(
      new THREE.PlaneGeometry(0.7, 0.7),
      additive(shader(versusFragment, { map: { value: null }, strength: { value: 0 }, time: { value: 0 } }, textVertex)),
    );
    this.versus.renderOrder = 9;
    this.versusGlow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.3, 1.3),
      additive(shader(spriteFragment, { colour: { value: GOLD }, strength: { value: 0 } }, textVertex)),
    );
    this.versusGlow.renderOrder = 8;
    this.fixtures.add(this.versus, this.versusGlow);
  }

  /** The canvas's CSS size and the camera's vertical field of view. */
  resize(width: number, height: number, verticalFov: number) {
    this.compositor.resize(width, height);
    this.setFov(verticalFov, width / height);
  }

  setFov(verticalFov: number, aspect = this.compositor.width / this.compositor.height) {
    this.camera.fov = verticalFov;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** The code's model-view matrix (lib/qr-pose.ts) for the frame being drawn, or null where there is none. */
  setAnchor(matrix: readonly number[] | null) {
    if (!matrix) {
      this.anchor.visible = false;
      return;
    }
    this.anchor.matrix.fromArray(matrix as number[]);
    this.anchor.matrixWorldNeedsUpdate = true;
    this.anchor.visible = true;
  }

  /** The camera frame to draw underneath, "black" while there is none yet, or null for the virtual table. */
  setVideo(texture: THREE.Texture | "black" | null) {
    this.compositor.setVideo(texture);
  }

  setGrid(on: boolean) {
    this.compositor.setGrid(on);
  }

  /** Pins the entrance at a moment, for screenshots. Null lets it run. */
  freeze(seconds: number | null) {
    this.frozen = seconds;
  }

  /** Builds the bout's fighters and type, and starts the entrance again once they are ready. */
  async setBout(bout: FaceOffBout, eventName: string): Promise<void> {
    const ticket = ++this.loading;
    this.fonts ??= appFonts();
    const fonts = await this.fonts;
    const renderer = this.renderer;
    const figures = await this.loadFigures(bout);
    const busts = figures
      ? null
      : await Promise.all([
          buildBust(bout.red.portrait.src, "red", CORNER.red, renderer),
          buildBust(bout.blue.portrait.src, "blue", CORNER.blue, renderer),
        ]).then(([red, blue]) => ({ red, blue }));
    if (ticket !== this.loading) {
      for (const made of [figures, busts]) {
        made?.red.dispose();
        made?.blue.dispose();
      }
      return;
    }
    const group = new THREE.Group();
    const wall = (corner: Corner) => {
      const panel = surnameWall(bout[corner], fonts, renderer);
      const width = WALL_WIDTH;
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(width, width / panel.aspect),
        additive(shader(wallFragment, { map: { value: panel.map }, strength: { value: 0 }, time: { value: 0 }, flash: { value: 0 } }, textVertex)),
      );
      mesh.renderOrder = 0;
      group.add(mesh);
      return mesh;
    };
    const plate = (corner: Corner) => {
      const panel = namePlate(bout[corner], fonts, renderer);
      const width = 0.95;
      const material = shader(plateFragment, { map: { value: panel.map }, reveal: { value: 0 }, fromRight: { value: corner === "red" ? 1 : 0 }, time: { value: 0 } }, textVertex);
      material.transparent = true;
      material.depthWrite = false;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, width / panel.aspect), material);
      mesh.renderOrder = 10;
      group.add(mesh);
      return mesh;
    };
    let tape: Cast["tape"] = null;
    let layout: TapeLayout | null = null;
    layout = tapePanel(bout, fonts, renderer);
    {
      const width = 1.22;
      const rows = layout.rows.slice(0, MAX_TAPE_ROWS);
      const pad = (values: number[]) => [...values, ...Array(MAX_TAPE_ROWS).fill(0)].slice(0, MAX_TAPE_ROWS);
      const material = shader(
        tapeFragment,
        {
          map: { value: layout.map },
          reveal: { value: 0 },
          rows: { value: rows.length },
          rowTop: { value: pad(rows.map((row) => row.top)) },
          rowBottom: { value: pad(rows.map((row) => row.bottom)) },
          rowBar: { value: pad(rows.map((row) => row.bar)) },
          rowReveal: { value: pad([]) },
          time: { value: 0 },
        },
        textVertex,
      );
      material.transparent = true;
      material.depthWrite = false;
      tape = new THREE.Mesh(new THREE.PlaneGeometry(width, width / layout.aspect), material);
      tape.renderOrder = 11;
      group.add(tape);
    }
    const story = (corner: Corner) => {
      const panel = storyCard(bout[corner], fonts, renderer);
      const width = 2.1;
      const material = shader(plateFragment, { map: { value: panel.map }, reveal: { value: 0 }, fromRight: { value: corner === "red" ? 0 : 1 }, time: { value: 0 } }, textVertex);
      material.transparent = true;
      material.depthWrite = false;
      material.depthTest = false;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, width / panel.aspect), material);
      mesh.renderOrder = 20;
      mesh.visible = false;
      group.add(mesh);
      return mesh;
    };
    for (const made of [figures, busts]) {
      if (made) group.add(made.red.group, made.blue.group);
    }
    const cast: Cast = {
      stories: { red: story("red"), blue: story("blue") },
      group,
      busts,
      figures,
      walls: { red: wall("red"), blue: wall("blue") },
      plates: { red: plate("red"), blue: plate("blue") },
      tape,
      layout,
      art: tableArt(eventName, bout.sponsor, fonts, renderer),
      sponsor: !!bout.sponsor,
    };
    (this.versus.material.uniforms.map!.value as THREE.Texture | null) ??= versusMark(fonts, renderer).map;

    const previous = this.cast;
    if (previous) {
      this.stage.remove(previous.group);
      for (const made of [previous.figures, previous.busts]) {
        made?.red.dispose();
        made?.blue.dispose();
      }
      dispose(previous.group);
      previous.art.dispose();
    }
    this.cast = cast;
    this.lights.visible = !!figures;
    this.selected = null;
    this.focus.red = 0;
    this.focus.blue = 0;
    this.stage.add(group);
    this.compositor.setArt(cast.art, ART_HALF);
    this.pendingEntrance = true;
    this.entranceStart = null;
  }

  /**
   * Both corners' figures, where both have one made, or null for busts. Loaded
   * only then, so a bout of busts never fetches the loader; and a figure that
   * fails to arrive is a bout of busts, not a broken page.
   */
  private async loadFigures(bout: FaceOffBout): Promise<Corners<Figure> | null> {
    const files = figuresFor(bout);
    if (!files) return null;
    try {
      const { loadFigure } = await import("@/components/face-off/figure");
      const tallest = Math.max(bout.red.heightCm ?? 0, bout.blue.heightCm ?? 0, 150) / 100;
      const unit = FIGURE_HEIGHT / tallest;
      const [red, blue] = await Promise.all([loadFigure(files.red, CORNER.red, unit), loadFigure(files.blue, CORNER.blue, unit)]);
      for (const [figure, side] of [
        [red, -1],
        [blue, 1],
      ] as const) {
        // Facing each other along the card's bottom edge, each turned open a little towards whoever is looking.
        figure.group.position.set(side * FIGURE_APART_M * unit, 0, -0.12);
        figure.group.rotation.y = -side * (Math.PI / 2 - FIGURE_OPEN);
      }
      return { red, blue };
    } catch {
      return null;
    }
  }

  /** Plays the bout's tale of the tape on a screen above the fighters, or takes it away. */
  setTape(src: string | null) {
    if (!src) {
      if (this.tape) {
        this.tape.want = false;
        this.tape.video.pause();
      }
      return;
    }
    if (this.tape && this.tape.video.dataset.src === src) {
      this.tape.want = true;
      void this.tape.video.play().catch(() => {});
      return;
    }
    this.clearTape();
    const video = document.createElement("video");
    video.dataset.src = src;
    video.src = src;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    void video.play().catch(() => {});
    const texture = new THREE.VideoTexture(video);
    texture.colorSpace = THREE.NoColorSpace;
    const height = 2.2;
    const geometry = new THREE.PlaneGeometry((height * 9) / 16, height);
    geometry.translate(0, height / 2, 0);
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }),
    );
    mesh.position.set(0, 0.6, -1.2);
    mesh.renderOrder = 12;
    this.stage.add(mesh);
    this.tape = { video, mesh, shown: 0, want: true };
  }

  private clearTape() {
    if (!this.tape) return;
    this.tape.video.pause();
    this.tape.video.removeAttribute("src");
    this.tape.video.load();
    this.stage.remove(this.tape.mesh);
    dispose(this.tape.mesh);
    this.tape = null;
  }

  /**
   * What is under a point on the canvas (in its CSS pixels): a fighter, the
   * "V", or nothing. Only once they are there to be tapped.
   */
  pick(x: number, y: number): ArenaPick {
    const cast = this.cast;
    if (!cast || !this.anchor.visible || !this.stage.visible) return null;
    const ndc = new THREE.Vector2((x / this.compositor.width) * 2 - 1, 1 - (y / this.compositor.height) * 2);
    this.raycaster.setFromCamera(ndc, this.camera);
    const targets: { object: THREE.Object3D; pick: ArenaPick }[] = [
      { object: cast.figures?.red.target ?? cast.busts!.red.group, pick: "red" },
      { object: cast.figures?.blue.target ?? cast.busts!.blue.group, pick: "blue" },
      { object: this.versusGlow, pick: "versus" },
    ];
    let best: { distance: number; pick: ArenaPick } | null = null;
    for (const target of targets) {
      const hit = this.raycaster.intersectObject(target.object, true)[0];
      if (hit && (!best || hit.distance < best.distance)) best = { distance: hit.distance, pick: target.pick };
    }
    return best?.pick ?? null;
  }

  /** Whether the bout on stage is two full figures rather than two busts. */
  get standing(): boolean {
    return !!this.cast?.figures;
  }

  /** Brings a fighter forward with their story beside them, or puts them back. */
  select(corner: Corner | null) {
    this.selected = corner;
  }

  get selection(): Corner | null {
    return this.selected;
  }

  /**
   * The frame just drawn, as a picture: the camera and the hologram together,
   * cropped to what the screen shows. Drawn again first, in the same task, so
   * the drawing buffer is still there to be read.
   */
  capture(now: number, present: number, crop: { x: number; y: number; width: number; height: number }): HTMLCanvasElement {
    this.render(now, present);
    const source = this.renderer.domElement;
    const scale = source.width / this.compositor.width;
    const out = document.createElement("canvas");
    out.width = Math.round(crop.width * scale);
    out.height = Math.round(crop.height * scale);
    out.getContext("2d")!.drawImage(source, crop.x * scale, crop.y * scale, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  }

  /** See `fit`. */
  setFit(visibleAspect: number | null) {
    this.fit = visibleAspect;
    if (visibleAspect === null) this.stage.scale.setScalar(1);
  }

  /** Starts the entrance again the next time the stage is visible. */
  replay() {
    this.pendingEntrance = true;
    this.entranceStart = null;
  }

  /** Draws one frame. `present` is how present the anchored scene is (tracking held, faded or lost). */
  render(now: number, present: number): FrameResult {
    if (this.pendingEntrance && present > 0 && this.cast) {
      this.pendingEntrance = false;
      this.entranceStart = now;
      if (this.fit !== null) {
        // Measured to the fighters' chests rather than the card: seen from
        // above they stand up towards the phone and look bigger than the code.
        const e = this.anchor.matrix.elements;
        const depthAt = (height: number) => -(e[14]! + e[10]! * height);
        const first = arenaScale(depthAt(0), this.camera.fov, this.fit);
        // Figures are seen from above and foreshortened; a little larger, with the cage running off the sides.
        const larger = this.cast.figures ? 1.15 : 1;
        this.stage.scale.setScalar(arenaScale(depthAt(BUST_HEIGHT * 0.35 * first), this.camera.fov, this.fit) * larger);
      }
    }
    const running = this.entranceStart === null ? 0 : (now - this.entranceStart) / 1000;
    const seconds = this.frozen ?? (this.reducedMotion ? 99 : running);
    const a = arenaAt(seconds);
    const time = this.reducedMotion ? 0 : (this.frozen ?? now / 1000);
    const visible = present > 0.001 && this.anchor.visible && !!this.cast;
    const dt = Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    for (const corner of ["red", "blue"] as const) {
      const want = this.selected === corner ? 1 : 0;
      this.focus[corner] += (want - this.focus[corner]) * (1 - Math.exp(-dt * 7));
    }

    this.scene.updateMatrixWorld();
    this.inverse.copy(this.stage.matrixWorld).invert();
    this.eye.set(0, 0, 0).applyMatrix4(this.inverse);

    const P = present;
    const eyeFlat = this.eyeFlat.set(this.eye.x, this.eye.z).normalize();
    for (const post of this.posts) {
      post.mesh.scale.y = Math.max(0.001, a.posts * FENCE_HEIGHT * 1.08);
      // The posts nearest the phone would flare across the picture; only the far side of the cage has them.
      post.material.uniforms.strength!.value = a.posts * P * (1 - Math.min(1, Math.max(0, (post.at.dot(eyeFlat) + 0.1) * 2.5)));
    }
    const sweep = time * 0.7;
    for (const fence of this.fences) {
      const u = fence.material.uniforms;
      // The panels between the viewer and the fighters are kept faint.
      const towards = fence.normal.dot(eyeFlat);
      u.strength!.value = a.fence * P * (towards > 0.3 ? 0.4 : 1);
      u.rise!.value = a.fence;
      u.time!.value = time;
      u.sweep!.value = sweep;
    }

    const figures = this.cast?.figures ?? null;
    const xs: Corners<number> = { red: cornerX("red", a.push), blue: cornerX("blue", a.push) };
    if (figures) {
      // The clip moves the body, so where a figure stands is read back from its hips.
      for (const corner of ["red", "blue"] as const) {
        const figure = figures[corner];
        const at = figureClipAt(seconds, corner, figure.clips);
        figure.pose(at.clip, at.time);
        figure.group.position.z = -0.12 + this.focus[corner] * 0.3;
        figure.group.updateMatrixWorld(true);
        xs[corner] = this.hip.copy(figure.hips(this.hip)).applyMatrix4(this.inverse).x;
      }
    }
    for (const corner of ["red", "blue"] as const) {
      const x = xs[corner];
      const side = corner === "red" ? -1 : 1;
      const reveal = corner === "red" ? a.red : a.blue;
      // The spotlights swing in from outside the cage and settle on each corner.
      const s = this.spots[corner];
      const swing = (1 - a.spots) * 1.1 * side;
      // Hung behind and above the fighters, so a beam never passes near the phone.
      s.group.position.set(x * 0.8 + side * 0.6, SPOT_HEIGHT, -2.2);
      const dir = this.spotTarget.set(x + swing * 2.2, 0, 0.2 + Math.abs(swing) * 0.8).sub(s.group.position).normalize();
      s.group.quaternion.setFromUnitVectors(this.down, dir);
      s.material.uniforms.strength!.value = Math.min(1, a.spots * 1.4) * (0.22 + 0.06 * Math.sin(time * 1.3 + side)) * P;
      s.material.uniforms.time!.value = time;
      const hu = s.haze.material as THREE.ShaderMaterial;
      hu.uniforms.centre!.value.set(x, 0, 0);
      hu.uniforms.rise!.value = SPOT_HEIGHT * 0.5;
      hu.uniforms.time!.value = time;
      hu.uniforms.strength!.value = a.spots * P;

      const ring = this.rings[corner];
      ring.mesh.position.x = x;
      ring.material.uniforms.strength!.value = Math.min(1, a.posts + reveal) * P * (figures ? 0.55 : 1);
      ring.material.uniforms.time!.value = time;
      const curtain = this.curtains[corner];
      curtain.mesh.position.x = x;
      // A figure stands on its own feet: the curtain of light is only there while it arrives.
      const arriving = figures ? Math.min(1, reveal * (1 - reveal) * 4) : 1;
      curtain.material.uniforms.strength!.value = reveal * P * arriving;
      curtain.material.uniforms.time!.value = time;
      const riser = this.risers[corner].material as THREE.ShaderMaterial;
      riser.uniforms.centre!.value.set(x, 0, 0);
      riser.uniforms.rise!.value = BUST_HEIGHT * 0.55;
      riser.uniforms.time!.value = time;
      riser.uniforms.strength!.value = Math.min(1, reveal * 2) * P * arriving;
      const glow = this.glows[corner];
      glow.mesh.position.set(x, 0, -0.35);
      glow.mesh.rotation.y = Math.atan2(this.eye.x - x, this.eye.z);
      glow.material.uniforms.strength!.value = reveal * (figures ? 0.2 : 0.32) * P;
    }

    this.beam.uniforms.strength!.value =
      (Math.min(1, a.posts * 1.5) * 0.35 + Math.max(a.red * (1 - a.red), a.blue * (1 - a.blue)) * 2.2) * P * (1 - 0.6 * a.push);
    this.beam.uniforms.time!.value = time;

    const cast = this.cast;
    if (cast) {
      if (cast.figures) {
        this.flip.makeScale(1, -1, 1);
        for (const corner of ["red", "blue"] as const) {
          const figure = cast.figures[corner];
          const side = corner === "red" ? -1 : 1;
          const reveal = corner === "red" ? a.red : a.blue;
          const other = corner === "red" ? "blue" : "red";
          const u = figure.uniforms;
          u.stageInverse.value.copy(this.inverse);
          u.mirror.value.copy(this.stage.matrixWorld).multiply(this.flip).multiply(this.inverse);
          u.revealHeight.value = reveal >= 1 ? 1e6 : reveal * FIGURE_HEIGHT * 1.12;
          // Each corner's own colour, from behind and outside it. The camera never moves, so world space is view space.
          this.normalMatrix.getNormalMatrix(this.stage.matrixWorld);
          u.rimDirection.value.copy(this.rim.set(side * 1.0, 0.45, -0.9).applyMatrix3(this.normalMatrix).normalize());
          u.rimStrength.value = 1.15 + 0.7 * this.focus[corner];
          u.kitRim.value = 0.45;
          u.exposure.value = (0.25 + 0.75 * a.spots) * (1 + 0.25 * this.focus[corner]);
          u.reflection.value = 0.3 * a.iris;
          figure.group.visible = reveal > 0;
          figure.setOpacity(P * (1 - 0.6 * this.focus[other]));
        }
      }
      for (const corner of ["red", "blue"] as const) {
        const side = corner === "red" ? -1 : 1;
        const x = xs[corner];
        const idle = idleMotion(time, corner);
        const reveal = corner === "red" ? a.red : a.blue;
        const bust = cast.busts?.[corner];
        if (bust) {
          bust.group.position.set(x, 0, 0);
          // A phone looks down on a table card from well above, and a bust stood
          // bolt upright is then mostly the top of a head. Each one leans back,
          // its face turned up towards the phone, so the faces meet the eye.
          const elevation = Math.atan2(this.eye.y, Math.hypot(this.eye.x, this.eye.z));
          const tilt = Math.min(0.7, Math.max(0, (elevation - 0.2) * 0.85));
          bust.group.rotation.set(-tilt, -side * TURN_IN * a.turn, 0, "YXZ");
          const u = bust.material.uniforms;
          u.time!.value = time;
          u.reveal!.value = reveal;
          u.glitch!.value = this.reducedMotion ? 0 : glitchAt(seconds, corner);
          const other = corner === "red" ? "blue" : "red";
          u.opacity!.value = P * (1 - 0.65 * this.focus[other]);
          u.stepIn!.value = this.focus[corner];
          u.boost!.value = this.focus[corner];
          u.breath!.value = idle.breath;
          u.lean!.value = idle.lean * a.push;
          u.sway!.value = idle.sway;
        }

        const wall = cast.walls[corner];
        const slam = a.walls;
        // Above a figure's head, where a bust's wall stands behind its shoulders.
        wall.position.set(side * WALL_X, cast.figures ? 2.72 : 2.05, -1.6);
        wall.rotation.y = -side * 0.12;
        wall.scale.setScalar(1 + (1 - Math.min(slam, 1)) * 0.5);
        wall.material.uniforms.strength!.value = Math.min(1, slam) * 0.95 * P;
        wall.material.uniforms.flash!.value = Math.max(0, 1 - Math.abs(slam - 1) * 6) * (seconds < 3.6 ? 1 : 0);
        wall.material.uniforms.time!.value = time;

        const plate = cast.plates[corner];
        plate.position.set(side * (cast.figures ? 1.3 : 1.42), 0.16, cast.figures ? 0.75 : 1.25);
        plate.rotation.set(-0.55, -side * 0.38, 0, "YXZ");
        plate.material.uniforms.reveal!.value = a.plates;
        plate.material.uniforms.time!.value = time;
        plate.visible = a.plates > 0;
      }
      for (const corner of ["red", "blue"] as const) {
        const story = cast.stories[corner];
        const f = this.focus[corner];
        story.visible = f > 0.01;
        if (!story.visible) continue;
        // Beside the fighter who was tapped, over the other one's corner, facing the phone.
        const side = corner === "red" ? 1 : -1;
        // Smaller and nearer the middle beside a figure, where the view is closer in.
        const sx = side * (cast.figures ? 0.4 : 0.7);
        story.scale.setScalar(cast.figures ? 0.7 : 1);
        story.position.set(sx, 1.15, 1.1);
        const dx = this.eye.x - sx;
        const dz = this.eye.z - 1.1;
        story.rotation.set(-Math.atan2(this.eye.y - 1.15, Math.hypot(dx, dz)), Math.atan2(dx, dz), 0, "YXZ");
        story.material.uniforms.reveal!.value = f;
        story.material.uniforms.time!.value = time;
      }
      if (cast.tape && cast.layout) {
        const height = ((cast.figures ? 0.84 : 1) * 1.22) / cast.layout.aspect;
        cast.tape.scale.setScalar(cast.figures ? 0.84 : 1);
        // Stood up in front of busts; laid back on the canvas in front of figures, whose legs it would otherwise hide.
        const tilt = cast.figures ? 1.0 : 0.18;
        const foot = cast.figures ? 1.0 : 0.95 + (height / 2) * Math.sin(0.18);
        cast.tape.position.set(0, 0.06 + (height / 2) * Math.cos(tilt), foot - (height / 2) * Math.sin(tilt));
        cast.tape.rotation.set(-tilt, 0, 0);
        const u = cast.tape.material.uniforms;
        // Stepped back out of the way while a fighter's story is open.
        u.reveal!.value = Math.min(1, a.tape * 3) * (1 - Math.max(this.focus.red, this.focus.blue));
        const reveals = u.rowReveal!.value as number[];
        for (let i = 0; i < MAX_TAPE_ROWS; i++) reveals[i] = tapeRow(seconds, i);
        u.time!.value = time;
        cast.tape.visible = a.tape > 0;
      }
    }

    // Between the heads and a little behind them, so from the side the nearer
    // fighter's head hides it rather than it sitting on their face.
    this.versus.position.set(0, figures ? 2.7 : 2.05, -0.55);
    this.versus.rotation.y = Math.atan2(this.eye.x, this.eye.z + 0.55);
    this.versus.scale.setScalar(Math.max(0.001, a.versus));
    this.versus.material.uniforms.strength!.value = Math.min(1, a.versus) * P;
    this.versus.material.uniforms.time!.value = time;
    this.versusGlow.position.copy(this.versus.position);
    this.versusGlow.rotation.copy(this.versus.rotation);
    this.versusGlow.material.uniforms.strength!.value = Math.min(1, a.versus) * (0.35 + 0.1 * Math.sin(time * 2.1)) * P;

    // Points are sized in the scene target's pixels.
    const targetHeight = this.renderer.getDrawingBufferSize(this.buffer).y * 0.75;
    const pointScale = (targetHeight / (2 * Math.tan((this.camera.fov * Math.PI) / 360))) * this.stage.scale.x;
    for (const points of [this.risers.red, this.risers.blue, this.spots.red.haze, this.spots.blue.haze]) {
      (points.material as THREE.ShaderMaterial).uniforms.pointScale!.value = pointScale;
    }

    if (this.tape) {
      const target = this.tape.want ? 1 : 0;
      this.tape.shown += (target - this.tape.shown) * 0.12;
      const shown = this.tape.shown;
      this.tape.mesh.visible = shown > 0.01;
      this.tape.mesh.material.opacity = shown * P;
      this.tape.mesh.scale.setScalar(0.85 + shown * 0.15);
      this.tape.mesh.rotation.y = Math.atan2(this.eye.x, this.eye.z + 1.2);
    }

    this.compositor.setTable({
      lights: a.lights * Math.min(1, P * 1.2),
      brackets: a.brackets,
      scan: a.scan,
      lens: a.lights,
      iris: a.iris,
      title: a.title,
      sponsor: cast?.sponsor ? a.title : 0,
      poolRed: [xs.red, 0, (a.spots * 0.6 + a.red * 0.6) * 1.0],
      poolBlue: [xs.blue, 0, (a.spots * 0.6 + a.blue * 0.6) * 1.0],
      poolCentre: a.lights * 0.4 + a.versus * 0.3,
      shadows: [xs.red, xs.blue],
      shadowStrength: Math.max(a.red, a.blue) * 0.6,
    });

    this.stage.visible = visible;
    const shake = this.reducedMotion ? { x: 0, y: 0, strength: 0 } : shakeAt(seconds);
    const glitch = this.reducedMotion ? 0 : Math.max(glitchAt(seconds, "red"), glitchAt(seconds, "blue"));
    this.compositor.render(this.scene, this.camera, this.stage, {
      present: visible ? P : 0,
      time,
      shake,
      chroma: shake.strength * 4 + glitch * 1.5,
    });
    return { arena: a, seconds, running: visible && this.entranceStart !== null && this.frozen === null };
  }

  dispose() {
    this.clearTape();
    if (this.cast) {
      for (const made of [this.cast.figures, this.cast.busts]) {
        made?.red.dispose();
        made?.blue.dispose();
      }
      this.cast.art.dispose();
    }
    dispose(this.scene);
    this.compositor.dispose();
  }
}

/**
 * The on-screen stage: the card on a dark table, seen from a little above,
 * turning slowly, or turned by hand. `yaw` and `elevation` in radians.
 */
export function stageMatrix(yaw: number, elevation: number, verticalFov: number, aspect: number, standing = false, close = 0): number[] {
  const halfV = Math.tan((verticalFov * Math.PI) / 360);
  const halfH = halfV * aspect;
  // Two figures squared up are a narrower picture than two busts side by side, so the view comes in.
  const target = standing ? new THREE.Vector3(0, 1.12, 0.5) : new THREE.Vector3(0, 1.0, 0.5);
  // Close enough that the fighters fill a phone held upright, the cage running off its sides.
  const distance = standing ? Math.max(1.42 / halfH, 1.9 / halfV) + 0.5 : Math.max(1.95 / halfH, 1.9 / halfV) + 0.8;
  if (close) target.set(close * 0.42, 2.0, 0.15);
  const eye = new THREE.Vector3(
    Math.sin(yaw) * Math.cos(elevation),
    Math.sin(elevation),
    Math.cos(yaw) * Math.cos(elevation),
  )
    .multiplyScalar(close ? 2.1 : distance)
    .add(target);
  const camera = new THREE.Matrix4().lookAt(eye, target, new THREE.Vector3(0, 1, 0));
  camera.setPosition(eye);
  const view = camera.invert();
  // The anchor is in the code's frame; the stage sits a quarter turn from it.
  return view.multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2)).toArray();
}
