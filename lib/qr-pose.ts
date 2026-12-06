/**
 * Where the phone is, from where the four corners of a QR code landed in the
 * camera's picture. Pure arithmetic, no three.js and no DOM, so every step can
 * be checked against a camera we made up and know the answer for.
 *
 * Units: the code is one unit square, centred on the origin, x to the right and
 * y up the code as printed, so z = x × y comes out of the card towards whoever
 * is looking at it. Camera coordinates are the computer-vision ones — x right,
 * y down, z forward — and `modelViewMatrix` turns them into three.js's.
 */

export type Point = { x: number; y: number };
/** Top-left, top-right, bottom-right, bottom-left, in the code's own orientation. */
export type Quad = readonly [Point, Point, Point, Point];
/** Row-major 3x3. */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];
export type Vec3 = readonly [number, number, number];

export type Intrinsics = { f: number; cx: number; cy: number };
/** Rotation as its three columns (the code's x, y and normal in camera space) and translation. */
export type Pose = { r1: Vec3; r2: Vec3; r3: Vec3; t: Vec3 };

/** The code's corners in its own units, in the same order as a detector reports them. */
export const UNIT_SQUARE: Quad = [
  { x: -0.5, y: 0.5 },
  { x: 0.5, y: 0.5 },
  { x: 0.5, y: -0.5 },
  { x: -0.5, y: -0.5 },
];

/** Solves A·x = b in place by Gaussian elimination with partial pivoting. Null if singular. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    }
    if (Math.abs(a[pivot]![col]!) < 1e-12) return null;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    for (let row = col + 1; row < n; row++) {
      const factor = a[row]![col]! / a[col]![col]!;
      for (let k = col; k < n; k++) a[row]![k]! -= factor * a[col]![k]!;
      b[row]! -= factor * b[col]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = b[row]!;
    for (let k = row + 1; k < n; k++) sum -= a[row]![k]! * x[k]!;
    x[row] = sum / a[row]![row]!;
  }
  return x;
}

/** The homography taking each `from` point to the matching `to` point, with h33 = 1. */
export function homography(from: Quad, to: Quad): Mat3 | null {
  const a: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i]!;
    const { x: u, y: v } = to[i]!;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve(a, b);
  if (!h || h.some((value) => !Number.isFinite(value))) return null;
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
}

export function applyHomography(h: Mat3, point: Point): Point {
  const w = h[6] * point.x + h[7] * point.y + h[8];
  return {
    x: (h[0] * point.x + h[1] * point.y + h[2]) / w,
    y: (h[3] * point.x + h[4] * point.y + h[5]) / w,
  };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => scale(a, 1 / norm(a));

/**
 * The code's pose in camera space from the homography of its unit square.
 *
 * K⁻¹H is [r1 r2 t] up to scale. The two rotation columns never come out quite
 * orthogonal from a real detection, so they are squared up symmetrically about
 * their bisector — correcting one towards the other would tilt the fighters
 * whichever way the error happened to fall.
 */
export function poseFromHomography(h: Mat3, k: Intrinsics): Pose | null {
  const back = (x: number, y: number, z: number): Vec3 => [
    (x - k.cx * z) / k.f,
    (y - k.cy * z) / k.f,
    z,
  ];
  const c1 = back(h[0], h[3], h[6]);
  const c2 = back(h[1], h[4], h[7]);
  const c3 = back(h[2], h[5], h[8]);
  const n1 = norm(c1);
  const n2 = norm(c2);
  if (n1 < 1e-12 || n2 < 1e-12) return null;
  let lambda = 2 / (n1 + n2);
  // The code is in front of the camera, never behind it.
  if (c3[2] * lambda < 0) lambda = -lambda;

  const a = unit(scale(c1, lambda));
  const b = unit(scale(c2, lambda));
  const bisector = unit(add(a, b));
  const towardsB = unit(cross(cross(a, b), bisector));
  const r1 = scale(add(bisector, scale(towardsB, -1)), Math.SQRT1_2);
  const r2 = scale(add(bisector, towardsB), Math.SQRT1_2);
  const r3 = cross(r1, r2);
  const t = scale(c3, lambda);
  if (![...r1, ...r2, ...t].every(Number.isFinite)) return null;
  return { r1, r2, r3, t };
}

/** Pose straight from four detected corners. */
export function poseFromCorners(corners: Quad, k: Intrinsics): Pose | null {
  const h = homography(UNIT_SQUARE, corners);
  return h ? poseFromHomography(h, k) : null;
}

/**
 * The focal length in pixels for a camera whose longer side sees `fovDeg`.
 *
 * Browsers do not report a camera's field of view. A phone's main camera is a
 * 24–28mm equivalent, which is about 62° across the long side once video
 * stabilisation has cropped in; the estimate below corrects it where the
 * picture allows.
 */
export const ASSUMED_LONG_SIDE_FOV_DEG = 62;

export function assumedIntrinsics(
  width: number,
  height: number,
  fovDeg = ASSUMED_LONG_SIDE_FOV_DEG,
): Intrinsics {
  const f = Math.max(width, height) / 2 / Math.tan((fovDeg * Math.PI) / 360);
  return { f, cx: width / 2, cy: height / 2 };
}

/**
 * The focal length a single view of a square implies, or null where the view
 * cannot say.
 *
 * Two constraints on K⁻¹H, the columns being orthogonal and the same length,
 * each give f² directly. Both divide by the perspective terms, which vanish when
 * the code is seen square-on — exactly when the focal length makes no visible
 * difference — so a view without enough tilt returns null rather than noise.
 */
export function estimateFocal(h: Mat3, cx: number, cy: number): number | null {
  const g11 = h[0] - cx * h[6];
  const g12 = h[1] - cx * h[7];
  const g21 = h[3] - cy * h[6];
  const g22 = h[4] - cy * h[7];
  const g31 = h[6];
  const g32 = h[7];
  const scaleOf = Math.hypot(g11, g21, g12, g22);
  if (scaleOf < 1e-12) return null;

  const estimates: { f2: number; weight: number }[] = [];
  const orthogonal = g31 * g32;
  const equal = g31 * g31 - g32 * g32;
  // Relative to the size of the code's edges, so the threshold means a tilt.
  const tilt = (value: number) => Math.abs(value) * scaleOf;
  if (tilt(orthogonal) > 1e-4) {
    estimates.push({ f2: -(g11 * g12 + g21 * g22) / orthogonal, weight: Math.abs(orthogonal) });
  }
  if (tilt(equal) > 1e-4) {
    estimates.push({
      f2: (g12 * g12 + g22 * g22 - g11 * g11 - g21 * g21) / equal,
      weight: Math.abs(equal),
    });
  }
  const usable = estimates.filter((estimate) => estimate.f2 > 0 && Number.isFinite(estimate.f2));
  if (usable.length === 0) return null;
  const total = usable.reduce((sum, estimate) => sum + estimate.weight, 0);
  const f2 = usable.reduce((sum, estimate) => sum + estimate.f2 * estimate.weight, 0) / total;
  return Math.sqrt(f2);
}

/**
 * The pose as a three.js model-view matrix, column-major as `Matrix4.fromArray`
 * takes it. three's camera looks down −z with y up, so y and z flip.
 */
export function modelViewMatrix(pose: Pose): number[] {
  const { r1, r2, r3, t } = pose;
  return [
    r1[0], -r1[1], -r1[2], 0,
    r2[0], -r2[1], -r2[2], 0,
    r3[0], -r3[1], -r3[2], 0,
    t[0], -t[1], -t[2], 1,
  ];
}

/** The vertical field of view, in degrees, that matches these intrinsics in a three.js camera. */
export function verticalFovDeg(k: Intrinsics, height: number): number {
  return (2 * Math.atan(height / 2 / k.f) * 180) / Math.PI;
}

/** Where a point on the code lands in the picture. The inverse of all the above, for tests. */
export function project(pose: Pose, k: Intrinsics, x: number, y: number, z = 0): Point {
  const p = add(add(add(scale(pose.r1, x), scale(pose.r2, y)), scale(pose.r3, z)), pose.t);
  return { x: k.f * (p[0] / p[2]) + k.cx, y: k.f * (p[1] / p[2]) + k.cy };
}

/** Angle in degrees between the code's normal and the line of sight. Square-on is 0. */
export function viewingAngleDeg(pose: Pose): number {
  const towardsCamera = unit(scale(pose.t, -1));
  return (Math.acos(Math.min(1, Math.abs(dot(pose.r3, towardsCamera)))) * 180) / Math.PI;
}

// ---------------------------------------------------------------- smoothing

/**
 * The One Euro filter (Casiez, Roussel and Vogel, 2012): a low-pass whose cutoff
 * rises with speed. Held still, a corner's detection noise is smoothed away;
 * moved quickly, it follows with little lag. A fixed low-pass has to choose one
 * of those, and a figure that either shivers or trails behind the card reads as
 * broken either way.
 */
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private last = 0;

  constructor(
    private readonly minCutoff: number,
    private readonly beta: number,
    private readonly dCutoff = 1,
  ) {}

  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** `seconds` is a timestamp, not an interval. */
  filter(value: number, seconds: number): number {
    if (this.x === null) {
      this.x = value;
      this.dx = 0;
      this.last = seconds;
      return value;
    }
    const dt = Math.max(seconds - this.last, 1e-3);
    this.last = seconds;
    const rawDx = (value - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  reset(): void {
    this.x = null;
    this.dx = 0;
  }
}

/**
 * Eight One Euro filters, one per corner coordinate.
 *
 * The corners are smoothed rather than the pose: they are the thing the noise is
 * actually in, they are plain numbers that average honestly, and a pose rebuilt
 * from smoothed corners is a real pose — averaging rotations component by
 * component is not.
 */
export class CornerFilter {
  private readonly filters: OneEuro[];

  constructor(minCutoff = 1.2, beta = 0.02) {
    this.filters = Array.from({ length: 8 }, () => new OneEuro(minCutoff, beta));
  }

  filter(corners: Quad, seconds: number): Quad {
    const out = corners.map((corner, i) => ({
      x: this.filters[i * 2]!.filter(corner.x, seconds),
      y: this.filters[i * 2 + 1]!.filter(corner.y, seconds),
    }));
    return [out[0]!, out[1]!, out[2]!, out[3]!];
  }

  reset(): void {
    for (const filter of this.filters) filter.reset();
  }
}

// ---------------------------------------------------------------- holding on

/**
 * How long the fighters stay where they were after the code stops being read.
 * Detection drops for a frame or ten whenever the phone moves quickly or tilts
 * far over; letting go at once is flicker, which is worse than a moment's lag.
 */
export const HOLD_MS = 1200;
export const FADE_OUT_MS = 400;
export const FADE_IN_MS = 160;
/** Lost for longer than this and the corner filter starts again rather than gliding across. */
export const SNAP_AFTER_MS = 300;

/**
 * How visible the anchored scene is, from how long ago the code was last read
 * and how long ago it was first read again after a gap. Null `sinceSeen` is
 * "never seen".
 */
export function trackingOpacity(sinceSeen: number | null, sinceAcquired: number): number {
  if (sinceSeen === null) return 0;
  const fadeIn = Math.min(1, Math.max(0, sinceAcquired / FADE_IN_MS));
  if (sinceSeen <= HOLD_MS) return fadeIn;
  const fadeOut = 1 - (sinceSeen - HOLD_MS) / FADE_OUT_MS;
  return Math.max(0, Math.min(fadeIn, fadeOut));
}

/**
 * The part of the picture worth searching next time, in picture pixels: the
 * last code's bounding box grown on every side, so a code that moved between
 * frames is still inside it. Searching a crop is both faster and finer than
 * searching the whole picture shrunk down.
 */
export function searchRegion(
  corners: Quad,
  width: number,
  height: number,
  grow = 0.6,
): { x: number; y: number; width: number; height: number } {
  const xs = corners.map((corner) => corner.x);
  const ys = corners.map((corner) => corner.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const pad = Math.max(maxX - minX, maxY - minY) * grow;
  const x = Math.max(0, Math.floor(minX - pad));
  const y = Math.max(0, Math.floor(minY - pad));
  return {
    x,
    y,
    width: Math.min(width, Math.ceil(maxX + pad)) - x,
    height: Math.min(height, Math.ceil(maxY + pad)) - y,
  };
}
