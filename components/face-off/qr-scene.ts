/**
 * The fighters standing on the show's QR code, in three.js. Browser only.
 *
 * Everything sits in a stage whose y axis is the card's normal and whose unit
 * is the code's width, so it is the same scene whether the code is on a table
 * card, a poster or a phone screen. The camera never moves: each frame the
 * stage is given the code's pose as a model-view matrix (lib/qr-pose.ts), and
 * the projection matches the phone's camera, so the picture underneath and the
 * fighters on top agree about where the card is.
 *
 * All colours are passed through untouched (no colour-space conversion either
 * way), so a corner red here is the corner red on the rest of the site.
 */
import * as THREE from "three";
import { entranceAt, figureYaw, idleAt, type Entrance } from "@/lib/face-off";
import type { Corner } from "@/lib/types";

/**
 * How tall a fighter stands, in code widths: on a 9cm table-card code, about
 * 12cm. Most pictures are head and torso, so the width is capped too, or a wide
 * crop would stand a giant on the card and push the other corner off screen.
 */
const FIGURE_HEIGHT = 1.35;
const FIGURE_MAX_WIDTH = 0.82;
/** Centre of each fighter from the middle of the code, before and after the stare-down. */
const APART_X = 0.62;
const CLOSE_X = 0.43;
/** How far below the card a fighter starts, as a share of their height. */
const SUNK = 1.05;

const CORNER = {
  red: new THREE.Color("#ff3341"),
  blue: new THREE.Color("#3a8dff"),
} as const;

export type ScreenPoint = { x: number; y: number; visible: boolean };
export type FrameResult = {
  entrance: Entrance;
  red: ScreenPoint;
  blue: ScreenPoint;
  versus: ScreenPoint;
};

export type SceneFighter = { corner: Corner; src: string; cutout: boolean };

const vertex = /* glsl */ `
  varying vec2 vUv;
  varying float vY;
  void main() {
    vUv = uv;
    vY = position.y;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// The figure: the picture, faded at the foot so it rises out of the light
// rather than standing on a hard edge, lit from its own corner's side, and
// clipped at the card so it comes up through it.
const figureFragment = /* glsl */ `
  uniform sampler2D map;
  uniform float opacity;
  uniform float lift;
  uniform float scaleY;
  uniform float feet;
  uniform vec3 rim;
  uniform float rimSide;
  uniform float rimStrength;
  varying vec2 vUv;
  varying float vY;
  void main() {
    if (vY * scaleY + lift < 0.0) discard;
    vec4 c = texture2D(map, vUv);
    float a = c.a * smoothstep(0.0, feet, vUv.y) * opacity;
    if (a < 0.02) discard;
    float side = rimSide > 0.0 ? vUv.x : 1.0 - vUv.x;
    vec3 colour = c.rgb * 0.94 + rim * pow(side, 7.0) * rimStrength;
    gl_FragColor = vec4(colour, a);
  }
`;

// The corner glow: the picture's silhouette grown outwards, in the corner's colour.
const haloFragment = /* glsl */ `
  uniform sampler2D map;
  uniform vec3 colour;
  uniform float opacity;
  uniform vec2 pad;
  uniform float radius;
  uniform float lift;
  uniform float scaleY;
  varying vec2 vUv;
  varying float vY;
  float alphaAt(vec2 uv) {
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
    return texture2D(map, uv).a;
  }
  void main() {
    if (vY * scaleY + lift < 0.0) discard;
    vec2 uv = (vUv - 0.5) * pad + 0.5;
    float a = 0.0;
    for (int i = 0; i < 12; i++) {
      float angle = float(i) * 0.5235988;
      vec2 offset = vec2(cos(angle), sin(angle)) * radius;
      a += alphaAt(uv + offset) + alphaAt(uv + offset * 0.45);
    }
    a = a / 24.0 * smoothstep(-0.05, 0.3, uv.y) * opacity;
    gl_FragColor = vec4(colour, a);
  }
`;

function canvasTexture(size: number, draw: (context: CanvasRenderingContext2D, size: number) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  draw(canvas.getContext("2d")!, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
}

function radial(inner: string, outer: string) {
  return canvasTexture(128, (context, size) => {
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(1, outer);
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  });
}

/** Lock-on brackets and a soft frame round the code. */
function ringTexture() {
  return canvasTexture(256, (context, size) => {
    const inset = size * 0.12;
    const span = size - inset * 2;
    const arm = span * 0.22;
    context.strokeStyle = "#f0c04a";
    context.lineCap = "square";
    context.shadowColor = "#f0c04a";
    context.shadowBlur = 14;
    context.lineWidth = 7;
    for (const [x, y, dx, dy] of [
      [inset, inset, 1, 1],
      [size - inset, inset, -1, 1],
      [size - inset, size - inset, -1, -1],
      [inset, size - inset, 1, -1],
    ] as const) {
      context.beginPath();
      context.moveTo(x + dx * arm, y);
      context.lineTo(x, y);
      context.lineTo(x, y + dy * arm);
      context.stroke();
    }
    context.globalAlpha = 0.35;
    context.lineWidth = 2;
    context.strokeRect(inset, inset, span, span);
  });
}

/** A shaft of light, bright at the card and gone by head height. */
function columnTexture() {
  return canvasTexture(128, (context, size) => {
    const vertical = context.createLinearGradient(0, size, 0, 0);
    vertical.addColorStop(0, "rgba(255,236,190,1)");
    vertical.addColorStop(0.35, "rgba(240,192,74,0.55)");
    vertical.addColorStop(1, "rgba(240,192,74,0)");
    context.fillStyle = vertical;
    context.fillRect(0, 0, size, size);
    context.globalCompositeOperation = "destination-in";
    const horizontal = context.createLinearGradient(0, 0, size, 0);
    horizontal.addColorStop(0, "rgba(0,0,0,0)");
    horizontal.addColorStop(0.5, "rgba(0,0,0,1)");
    horizontal.addColorStop(1, "rgba(0,0,0,0)");
    context.fillStyle = horizontal;
    context.fillRect(0, 0, size, size);
  });
}

function flat(texture: THREE.Texture, width: number, depth: number, blending: THREE.Blending) {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, depth),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending,
      opacity: 0,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

type Figure = {
  corner: Corner;
  group: THREE.Group;
  body: THREE.ShaderMaterial;
  halo: THREE.ShaderMaterial;
  shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  pool: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  height: number;
};

function dispose(object: THREE.Object3D) {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (!material) continue;
      const withMap = material as THREE.MeshBasicMaterial & { uniforms?: { map?: { value: THREE.Texture } } };
      withMap.map?.dispose();
      withMap.uniforms?.map?.value?.dispose();
      material.dispose();
    }
  });
}

export class QrScene {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.01, 200);
  private readonly anchor = new THREE.Group();
  private readonly stage = new THREE.Group();
  private readonly fixtures = new THREE.Group();
  private readonly ring: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly column: THREE.Group;
  private readonly columnMaterial: THREE.MeshBasicMaterial;
  private readonly centrePool: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly floor: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private figures: Figure[] = [];
  private cast = new THREE.Group();
  private entranceStart: number | null = null;
  private pendingEntrance = false;
  private readonly reducedMotion: boolean;
  private width = 1;
  private height = 1;
  private tape: {
    video: HTMLVideoElement;
    mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
    shown: number;
    want: boolean;
  } | null = null;
  private readonly scratch = new THREE.Vector3();
  private readonly inverse = new THREE.Matrix4();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: false });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    this.reducedMotion =
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.anchor.matrixAutoUpdate = false;
    this.anchor.visible = false;
    // The stage's y is the card's normal (the code's z), so a fighter stood
    // upright in the stage stands perpendicular to the card.
    this.stage.rotation.x = Math.PI / 2;
    this.anchor.add(this.stage);
    this.scene.add(this.anchor);

    this.floor = flat(radial("rgba(20,22,28,0.92)", "rgba(7,8,10,0)"), 4.2, 3.2, THREE.NormalBlending);
    this.floor.visible = false;
    this.ring = flat(ringTexture(), 1.5, 1.5, THREE.AdditiveBlending);
    this.centrePool = flat(radial("rgba(240,192,74,0.9)", "rgba(240,192,74,0)"), 2.2, 2.2, THREE.AdditiveBlending);
    this.floor.position.y = -0.002;
    this.ring.position.y = 0.002;
    this.centrePool.position.y = 0.003;
    this.columnMaterial = new THREE.MeshBasicMaterial({
      map: columnTexture(),
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      opacity: 0,
    });
    this.column = new THREE.Group();
    for (const turn of [0, Math.PI / 2]) {
      const geometry = new THREE.PlaneGeometry(1.1, 2.8);
      geometry.translate(0, 1.4, 0);
      const plane = new THREE.Mesh(geometry, this.columnMaterial);
      plane.rotation.y = turn;
      this.column.add(plane);
    }
    this.fixtures.add(this.floor, this.centrePool, this.ring, this.column);
    this.stage.add(this.fixtures, this.cast);
  }

  /** The canvas's CSS size and the camera's vertical field of view. */
  resize(width: number, height: number, verticalFov: number) {
    this.width = width;
    this.height = height;
    const pixels = width * height;
    // A cover-fitted camera picture can be far bigger than the screen; past
    // about two and a half million pixels a phone spends its frame on fill.
    const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(2_500_000 / Math.max(pixels, 1)));
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.setFov(verticalFov, width / height);
  }

  setFov(verticalFov: number, aspect = this.width / this.height) {
    this.camera.fov = verticalFov;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** The code's model-view matrix (lib/qr-pose.ts), or null where there is none to draw on. */
  setAnchor(matrix: readonly number[] | null) {
    if (!matrix) {
      this.anchor.visible = false;
      return;
    }
    this.anchor.matrix.fromArray(matrix as number[]);
    this.anchor.matrixWorldNeedsUpdate = true;
    this.anchor.visible = true;
  }

  /** The on-screen stage: a floor to stand on, since there is no card under them. */
  setFloor(on: boolean) {
    this.floor.visible = on;
    this.floor.material.opacity = on ? 1 : 0;
  }

  async setFighters(fighters: [SceneFighter, SceneFighter]): Promise<void> {
    const loader = new THREE.TextureLoader();
    const textures = await Promise.all(fighters.map((fighter) => loader.loadAsync(fighter.src)));
    const cast = new THREE.Group();
    const figures = fighters.map((fighter, i) => this.figure(fighter, textures[i]!));
    for (const figure of figures) cast.add(figure.group, figure.shadow, figure.pool);
    this.stage.remove(this.cast);
    dispose(this.cast);
    this.cast = cast;
    this.figures = figures;
    this.stage.add(cast);
    this.pendingEntrance = true;
    this.entranceStart = null;
  }

  private figure(fighter: SceneFighter, texture: THREE.Texture): Figure {
    texture.colorSpace = THREE.NoColorSpace;
    texture.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    const image = texture.image as HTMLImageElement;
    const aspect = image.width / image.height || 0.66;
    let height = FIGURE_HEIGHT;
    let width = height * aspect;
    if (width > FIGURE_MAX_WIDTH) {
      width = FIGURE_MAX_WIDTH;
      height = width / aspect;
    }
    const red = fighter.corner === "red";
    const colour = CORNER[fighter.corner];

    const geometry = new THREE.PlaneGeometry(width, height);
    geometry.translate(0, height / 2, 0);
    const body = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: figureFragment,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        map: { value: texture },
        opacity: { value: 0 },
        lift: { value: 0 },
        scaleY: { value: 1 },
        // A photograph is a rectangle and fades out over more of its height.
        feet: { value: fighter.cutout ? 0.1 : 0.3 },
        rim: { value: colour },
        rimSide: { value: red ? -1 : 1 },
        rimStrength: { value: 0.35 },
      },
    });
    const pad = new THREE.Vector2(1.16, 1.08);
    const haloGeometry = new THREE.PlaneGeometry(width * pad.x, height * pad.y);
    haloGeometry.translate(0, height / 2, 0);
    const halo = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: haloFragment,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        map: { value: texture },
        colour: { value: colour },
        opacity: { value: 0 },
        pad: { value: pad },
        radius: { value: 0.028 },
        lift: { value: 0 },
        scaleY: { value: 1 },
      },
    });

    const haloMesh = new THREE.Mesh(haloGeometry, halo);
    haloMesh.position.z = -0.02;
    haloMesh.renderOrder = 1;
    const bodyMesh = new THREE.Mesh(geometry, body);
    bodyMesh.renderOrder = 2;
    const turn = new THREE.Group();
    turn.add(haloMesh, bodyMesh);
    const group = new THREE.Group();
    group.add(turn);

    const shadow = flat(radial("rgba(0,0,0,0.75)", "rgba(0,0,0,0)"), width * 1.1, width * 0.55, THREE.NormalBlending);
    shadow.position.y = 0.004;
    const pool = flat(
      radial(`rgba(${Math.round(colour.r * 255)},${Math.round(colour.g * 255)},${Math.round(colour.b * 255)},0.9)`, "rgba(0,0,0,0)"),
      width * 1.6,
      width * 0.9,
      THREE.AdditiveBlending,
    );
    pool.position.y = 0.005;
    return { corner: fighter.corner, group, body, halo, shadow, pool, height };
  }

  /** Plays the bout's tale of the tape on a panel behind the fighters, or takes it away. */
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
    const height = 2.0;
    const geometry = new THREE.PlaneGeometry((height * 9) / 16, height);
    geometry.translate(0, height / 2, 0);
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }),
    );
    mesh.position.set(0, 0.25, -0.95);
    mesh.renderOrder = 0;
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

  /** Starts the entrance again the next time the stage is visible. */
  replay() {
    this.pendingEntrance = true;
    this.entranceStart = null;
  }

  private project(x: number, y: number, z: number): ScreenPoint {
    this.scratch.set(x, y, z).applyMatrix4(this.stage.matrixWorld).project(this.camera);
    return {
      x: ((this.scratch.x + 1) / 2) * this.width,
      y: ((1 - this.scratch.y) / 2) * this.height,
      visible: this.anchor.visible && this.scratch.z < 1 && this.scratch.z > -1,
    };
  }

  /** Draws one frame. `opacity` is how present the scene is (tracking held, faded or lost). */
  render(now: number, opacity: number): FrameResult {
    if (this.pendingEntrance && opacity > 0 && this.figures.length) {
      this.pendingEntrance = false;
      this.entranceStart = now;
    }
    const seconds = this.entranceStart === null ? 0 : (now - this.entranceStart) / 1000;
    const entrance = entranceAt(this.reducedMotion ? 99 : seconds);
    const clock = this.reducedMotion ? 0 : now / 1000;
    const visible = opacity > 0.001 && this.anchor.visible;

    this.scene.updateMatrixWorld();
    this.inverse.copy(this.stage.matrixWorld).invert();
    const eye = new THREE.Vector3(0, 0, 0).applyMatrix4(this.inverse);

    this.ring.material.opacity = (entrance.ring * 0.9 + 0.12) * opacity;
    this.columnMaterial.opacity = entrance.column * 0.85 * opacity;
    this.centrePool.material.opacity = (entrance.column * 0.8 + 0.1) * opacity;
    if (this.floor.visible) this.floor.material.opacity = opacity;
    this.column.rotation.y = Math.atan2(eye.x, eye.z);

    const points: Record<Corner, ScreenPoint> = {
      red: { x: 0, y: 0, visible: false },
      blue: { x: 0, y: 0, visible: false },
    };
    for (const figure of this.figures) {
      const red = figure.corner === "red";
      const rise = red ? entrance.red : entrance.blue;
      const idle = idleAt(clock, figure.corner);
      const x = (red ? -1 : 1) * (APART_X + (CLOSE_X - APART_X) * entrance.push);
      const lift = (rise - 1) * figure.height * SUNK;
      const scaleY = 1 + idle.breath;
      figure.group.position.set(x, lift, 0);
      figure.group.scale.set(1 + entrance.push * 0.06, scaleY * (1 + entrance.push * 0.06), 1);
      figure.group.rotation.z = idle.sway * (red ? 1 : -1) * 0.5;
      const turn = figure.group.children[0]!;
      turn.rotation.y = figureYaw(Math.atan2(eye.x - x, eye.z), figure.corner);

      const present = Math.min(1, Math.max(0, rise * 1.4)) * opacity;
      for (const material of [figure.body, figure.halo]) {
        material.uniforms.lift!.value = lift;
        material.uniforms.scaleY!.value = figure.group.scale.y;
      }
      figure.body.uniforms.opacity!.value = present;
      figure.halo.uniforms.opacity!.value = present * (0.75 + Math.sin(clock * 2.4 + (red ? 0 : 1.3)) * 0.15);
      figure.body.uniforms.rimStrength!.value = 0.25 + entrance.push * 0.2;
      figure.shadow.position.x = x;
      figure.pool.position.x = x;
      figure.shadow.material.opacity = Math.min(1, Math.max(0, rise)) * 0.8 * opacity;
      figure.pool.material.opacity = (0.35 + entrance.column * 0.5) * Math.min(1, rise + 0.3) * opacity;

      const top = lift + figure.height * figure.group.scale.y;
      points[figure.corner] = this.project(x + (red ? -0.05 : 0.05), top + 0.06, 0);
    }

    if (this.tape) {
      const target = this.tape.want ? 1 : 0;
      this.tape.shown += (target - this.tape.shown) * 0.12;
      const shown = this.tape.shown;
      this.tape.mesh.visible = shown > 0.01;
      this.tape.mesh.material.opacity = shown * opacity;
      this.tape.mesh.scale.setScalar(0.85 + shown * 0.15);
      this.tape.mesh.rotation.y = Math.atan2(eye.x, eye.z + 0.95);
    }

    this.stage.visible = visible;
    this.renderer.render(this.scene, this.camera);
    return {
      entrance,
      red: { ...points.red, visible: points.red.visible && visible },
      blue: { ...points.blue, visible: points.blue.visible && visible },
      versus: { ...this.project(0, FIGURE_HEIGHT * 0.62, 0), visible: visible && entrance.versus },
    };
  }

  dispose() {
    this.clearTape();
    dispose(this.scene);
    this.renderer.dispose();
  }
}

/** Pose for the on-screen stage: the card on a table, seen from a little above, turning slowly. */
export function stageMatrix(seconds: number, verticalFov: number, aspect: number): number[] {
  const elevation = 0.42;
  const yaw = Math.sin(seconds * 0.35) * 0.22;
  const halfV = Math.tan((verticalFov * Math.PI) / 360);
  const halfH = halfV * aspect;
  // Far enough back that both fighters and their names fit across a phone held upright.
  const distance = Math.max(1.35 / halfV, 1.3 / halfH);
  const tilt = new THREE.Matrix4().makeRotationX(elevation);
  // The code faces up out of the table: its y away from the viewer, its normal up.
  const lay = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 0, -1),
    new THREE.Vector3(0, 1, 0),
  );
  const spin = new THREE.Matrix4().makeRotationZ(yaw);
  const centreHeight = FIGURE_HEIGHT * 0.5;
  const matrix = new THREE.Matrix4()
    .makeTranslation(0, -centreHeight * Math.cos(elevation), -distance)
    .multiply(tilt)
    .multiply(lay)
    .multiply(spin);
  return matrix.toArray();
}
